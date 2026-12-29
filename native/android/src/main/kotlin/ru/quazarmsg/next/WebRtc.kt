package ru.quazarmsg.next

import android.content.Context
import android.os.SystemClock
import android.util.Log
import io.livekit.android.room.track.Track
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.suspendCancellableCoroutine
import livekit.org.webrtc.AudioTrack
import livekit.org.webrtc.AudioTrackSink
import livekit.org.webrtc.DataChannel
import livekit.org.webrtc.DefaultVideoDecoderFactory
import livekit.org.webrtc.DefaultVideoEncoderFactory
import livekit.org.webrtc.EglBase
import livekit.org.webrtc.IceCandidate as RtcCandidate
import livekit.org.webrtc.MediaConstraints
import livekit.org.webrtc.MediaStream
import livekit.org.webrtc.MediaStreamTrack
import livekit.org.webrtc.PeerConnection
import livekit.org.webrtc.PeerConnectionFactory
import livekit.org.webrtc.RtpSender
import livekit.org.webrtc.RtpTransceiver
import livekit.org.webrtc.SdpObserver
import livekit.org.webrtc.SessionDescription
import livekit.org.webrtc.VideoFrame
import livekit.org.webrtc.VideoSink
import livekit.org.webrtc.VideoTrack
import livekit.org.webrtc.audio.JavaAudioDeviceModule
import ru.quazarmsg.core.call.CallLine
import ru.quazarmsg.core.call.CallLines
import ru.quazarmsg.core.call.IceCandidate
import ru.quazarmsg.core.call.IceServer
import ru.quazarmsg.core.call.LineEvents
import ru.quazarmsg.core.call.Link
import ru.quazarmsg.core.call.Voices
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.sqrt

/** Первое LiveKit включает сам (RTCModule), второе — наше: зачем, сказано в LiveKitLine.connect. */
private const val TRIALS = "WebRTC-IceHandshakeDtls/Enabled/WebRTC-Video-DiscardPacketsWithUnknownSsrc/Enabled/"

/**
 * Настройки WebRTC общие на приложение, и каждая закрытая Комната или звонок их стирает — в том числе когда мы уже в следующей.
 * Поэтому зовём и перед входом, и сразу после каждого закрытия.
 */
@Suppress("DEPRECATION") internal fun tuneWebRtc() = PeerConnectionFactory.initializeFieldTrials(TRIALS)

/** Звук и видео звонков через WebRTC. microphone = false — только слушать: так вторая сторона в проверках не спорит за микрофон. */
class WebRtc(private val context: Context, private val microphone: Boolean = true) : CallLines {
    override fun open(servers: List<IceServer>, events: LineEvents): WebRtcLine {
        if (ready.compareAndSet(false, true)) PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context.applicationContext).setNativeLibraryName("lkjingle_peerconnection_so").createInitializationOptions())
        return WebRtcLine(context.applicationContext, servers, events, microphone).also { last = it; _shown.value = it }
    }

    /** Последний открытый звонок: на него смотрят проверки. */
    @Volatile internal var last: WebRtcLine? = null

    private val _shown = MutableStateFlow<WebRtcLine?>(null)
    /** Чьё видео рисовать. */
    val shown: StateFlow<WebRtcLine?> = _shown

    private companion object { val ready = AtomicBoolean() }
}

/** Что показать в FilmView. */
interface Reel {
    fun add(sink: VideoSink, sight: Sight)
    fun remove(sink: VideoSink)
}

/** Насколько видно видео на экране: чего не видно, то и по сети не везём. */
class Sight(private val detailed: Boolean) {
    /** Кому сказать, что видно стало иначе. */
    @Volatile internal var watcher: (() -> Unit)? = null
    @Volatile private var size = Track.Dimensions(0, 0)
    @Volatile private var shown = false
    val visible get() = shown && size.width > 0
    // Показанный экран увеличивают пальцами: берём его крупнее, чем он виден.
    fun size() = if (detailed) Track.Dimensions(maxOf(size.width, 1920), maxOf(size.height, 1080)) else size
    fun change(width: Int, height: Int) { size = Track.Dimensions(width, height); watcher?.invoke() }
    fun change(shown: Boolean) { if (this.shown != shown) { this.shown = shown; watcher?.invoke() } }
}

/** Видеопоток, который смотрят сразу несколько экранов или ни одного; переживает замену дорожки. */
class Film : VideoSink, Reel {
    private val sinks = CopyOnWriteArrayList<VideoSink>()
    override fun add(sink: VideoSink, sight: Sight) { sinks += sink }
    override fun remove(sink: VideoSink) { sinks -= sink }
    override fun onFrame(frame: VideoFrame) = sinks.forEach { it.onFrame(frame) }
}

/**
 * Порядок дорожек общий с сайтом (web/src/calls/peer.ts): голос, видео — камера или экран, — и звук экрана.
 * Все три есть с самого начала, поэтому камера включается без нового договора. Показ своего экрана пока не умеем.
 */
class WebRtcLine(context: Context, servers: List<IceServer>, private val events: LineEvents, microphone: Boolean) : CallLine {
    override val voices = MutableStateFlow(Voices())
    private val mine = Meter { level -> voices.update { it.copy(mine = level) } }
    private val theirs = Meter { level -> voices.update { it.copy(peer = level) } }
    @Volatile private var muted = false

    private val device = JavaAudioDeviceModule.builder(context)
        .setSamplesReadyCallback { samples -> mine.hear(ByteBuffer.wrap(samples.data).order(ByteOrder.LITTLE_ENDIAN), quiet = muted) }
        .setAudioRecordErrorCallback(object : JavaAudioDeviceModule.AudioRecordErrorCallback {
            override fun onWebRtcAudioRecordInitError(message: String?) = events.broken(NO_MICROPHONE)
            override fun onWebRtcAudioRecordStartError(code: JavaAudioDeviceModule.AudioRecordStartErrorCode?, message: String?) = events.broken(NO_MICROPHONE)
            override fun onWebRtcAudioRecordError(message: String?) = events.broken(NO_MICROPHONE)
        })
        .createAudioDeviceModule()
    /** Общая графика: кадры идут из камеры в кодек и на экран, не покидая видеопамяти. */
    private val egl = EglBase.create()
    val graphics: EglBase.Context get() = egl.eglBaseContext
    // Без единого видеокодека WebRTC роняет приложение на первом же предложении сайта.
    private val factory = PeerConnectionFactory.builder().setAudioDeviceModule(device)
        .setVideoDecoderFactory(DefaultVideoDecoderFactory(graphics)).setVideoEncoderFactory(DefaultVideoEncoderFactory(graphics, true, false)).createPeerConnectionFactory()
    val theirFilm = Film()
    private val filming = Filming(context, factory, graphics, events)
    val myFilm get() = filming.film
    /** Передняя камера: себя показываем как в зеркале. */
    val mirror: StateFlow<Boolean> get() = filming.front
    private var picture: RtpSender? = null
    private val source = if (microphone) factory.createAudioSource(MediaConstraints()) else null
    private val voice = source?.let { factory.createAudioTrack("voice", it) }
    private var heard: AudioTrack? = null
    private val sink = AudioTrackSink { data, bits, _, _, _, _ -> if (bits == 16) theirs.hear(data.order(ByteOrder.LITTLE_ENDIAN)) }

    private val link: PeerConnection = factory.createPeerConnection(
        PeerConnection.RTCConfiguration(servers.map { s ->
            PeerConnection.IceServer.builder(s.urls).setUsername(s.username.orEmpty()).setPassword(s.credential.orEmpty()).createIceServer()
        }).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            // Телефон перешёл с Wi-Fi на мобильную сеть: новый путь ищем сразу, не дожидаясь обрыва.
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        },
        object : PeerConnection.Observer {
            override fun onIceCandidate(found: RtcCandidate) = events.candidate(IceCandidate(found.sdp, found.sdpMid, found.sdpMLineIndex))
            override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
                when (state) {
                    PeerConnection.PeerConnectionState.CONNECTED -> events.link(Link.Connected)
                    PeerConnection.PeerConnectionState.DISCONNECTED -> events.link(Link.Lost)
                    PeerConnection.PeerConnectionState.FAILED -> events.link(Link.Failed)
                    else -> {}
                }
            }
            override fun onSignalingChange(state: PeerConnection.SignalingState?) {}
            override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) {}
            override fun onIceConnectionReceivingChange(receiving: Boolean) {}
            override fun onIceGatheringChange(state: PeerConnection.IceGatheringState?) {}
            override fun onIceCandidatesRemoved(gone: Array<out RtcCandidate>?) {}
            override fun onAddStream(stream: MediaStream?) {}
            override fun onRemoveStream(stream: MediaStream?) {}
            override fun onDataChannel(channel: DataChannel?) {}
            override fun onRenegotiationNeeded() {}
        },
    ) ?: throw IOException("Звонок не начался. Перезапустите Quazar")

    private var started = false

    override suspend fun offer(restart: Boolean): String = noted("запрос") {
        if (!started) {
            link.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO, RtpTransceiver.RtpTransceiverInit(direction)).attach()
            link.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO, RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_RECV)).show()
            link.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO, RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.RECV_ONLY))
        }
        started = true
        describe { link.createOffer(it, MediaConstraints().apply { if (restart) mandatory += MediaConstraints.KeyValuePair("IceRestart", "true") }) }
    }

    override suspend fun answer(offer: String): String = noted("ответ") {
        set { link.setRemoteDescription(it, SessionDescription(SessionDescription.Type.OFFER, offer)) }
        // Каждое обращение к link.transceivers делает прежние объекты негодными вместе с их звуком: берём список один раз.
        heard?.removeSink(sink)
        heard = null
        picture = null
        val all = link.transceivers
        // Первая звуковая — голос, вторая — звук чужого экрана.
        val first = all.firstOrNull { it.mediaType == MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO }
        val video = all.firstOrNull { it.mediaType == MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO }
        for (one in all) one.setDirection(when (one) {
            first -> direction
            video -> RtpTransceiver.RtpTransceiverDirection.SEND_RECV
            else -> if (one.mediaType == MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO) RtpTransceiver.RtpTransceiverDirection.RECV_ONLY else RtpTransceiver.RtpTransceiverDirection.INACTIVE
        })
        first?.attach()
        video?.show()
        describe { link.createAnswer(it, MediaConstraints()) }
    }

    override suspend fun accept(answer: String) = noted("чужой ответ") { set { link.setRemoteDescription(it, SessionDescription(SessionDescription.Type.ANSWER, answer)) } }

    /** Человеку ядро скажет «не удалось соединиться», а причина останется в журнале телефона. */
    private inline fun <T> noted(what: String, block: () -> T): T =
        try { block() } catch (e: CancellationException) { throw e } catch (e: Exception) { Log.w("QuazarCall", "Звонок, $what: не вышло", e); throw e }

    override fun candidate(candidate: IceCandidate) { link.addIceCandidate(RtcCandidate(candidate.sdpMid, candidate.sdpMLineIndex ?: 0, candidate.candidate)) }

    override fun mute(on: Boolean) { muted = on; voice?.setEnabled(!on) }

    override fun camera(on: Boolean) {
        filming.run(on)
        picture?.setTrack(filming.track.takeIf { filming.on }, false)
    }

    override fun flip() = filming.flip()

    override fun close() {
        heard?.removeSink(sink)
        picture = null
        filming.stop()
        link.dispose()
        filming.close()
        voice?.dispose()
        source?.dispose()
        factory.dispose()
        tuneWebRtc()
        device.release()
        egl.release()
    }

    /** Сколько кадров отправлено и показано — для проверок. */
    internal suspend fun frames(): Pair<Long, Long> = count("video", "framesEncoded", "framesDecoded")

    /** Сколько звуковых пакетов отправлено и получено: по ним проверки видят, что голос и правда идёт. */
    internal suspend fun packets(): Pair<Long, Long> = count("audio", "packetsSent", "packetsReceived")

    private suspend fun count(kind: String, sent: String, received: String): Pair<Long, Long> = suspendCancellableCoroutine { waiting ->
        link.getStats { report ->
            fun sum(type: String, name: String) = report.statsMap.values.filter { it.type == type && it.members["kind"] == kind }.sumOf { (it.members[name] as? Number)?.toLong() ?: 0 }
            waiting.resume(sum("outbound-rtp", sent) to sum("inbound-rtp", received))
        }
    }

    private val direction = if (microphone) RtpTransceiver.RtpTransceiverDirection.SEND_RECV else RtpTransceiver.RtpTransceiverDirection.RECV_ONLY

    private fun RtpTransceiver.attach() {
        if (voice != null && sender.track() == null) sender.setTrack(voice, false)
        if (heard == null) heard = (receiver.track() as? AudioTrack)?.also { it.addSink(sink) }
    }

    private fun RtpTransceiver.show() {
        // sender живёт, пока список дорожек не запросят снова.
        picture = sender.also { if (filming.on) it.setTrack(filming.track, false) }
        (receiver.track() as? VideoTrack)?.addSink(theirFilm)
    }

    private suspend fun describe(make: (SdpObserver) -> Unit): String {
        val made = suspendCancellableCoroutine { waiting ->
            make(object : Quiet() {
                override fun onCreateSuccess(description: SessionDescription) = waiting.resume(description)
                override fun onCreateFailure(why: String?) = waiting.resumeWithException(IOException(why))
            })
        }
        set { link.setLocalDescription(it, made) }
        return made.description
    }

    private suspend fun set(apply: (SdpObserver) -> Unit): Unit = suspendCancellableCoroutine { waiting ->
        apply(object : Quiet() {
            override fun onSetSuccess() = waiting.resume(Unit)
            override fun onSetFailure(why: String?) = waiting.resumeWithException(IOException(why))
        })
    }

    private abstract class Quiet : SdpObserver {
        override fun onCreateSuccess(description: SessionDescription) {}
        override fun onSetSuccess() {}
        override fun onCreateFailure(why: String?) {}
        override fun onSetFailure(why: String?) {}
    }

    private companion object { const val NO_MICROPHONE = "Микрофон не включился. Возможно, он занят другим приложением" }
}

/** Громкость голоса: звук приходит сотню раз в секунду, экрану хватает десяти. */
internal class Meter(private val tell: (Float) -> Unit) {
    private var sum = 0.0
    private var count = 0
    private var toldAt = 0L

    fun hear(sound: ByteBuffer, quiet: Boolean = false) {
        val samples = sound.asShortBuffer()
        if (!quiet) for (i in 0 until samples.remaining() step 4) { val s = samples.get(i) / 32768.0; sum += s * s }
        count += (samples.remaining() + 3) / 4
        val now = SystemClock.elapsedRealtime()
        if (now - toldAt < 100 || count == 0) return
        // Обычная речь — около 0,1 от предела; растягиваем, чтобы её было видно.
        tell((sqrt(sum / count) * 5).toFloat().coerceIn(0f, 1f))
        toldAt = now; sum = 0.0; count = 0
    }
}
