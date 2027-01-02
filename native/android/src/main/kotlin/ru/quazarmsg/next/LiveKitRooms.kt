package ru.quazarmsg.next

import android.content.Context
import io.livekit.android.AudioOptions
import io.livekit.android.ConnectOptions
import io.livekit.android.LiveKit
import io.livekit.android.LiveKitOverrides
import io.livekit.android.RoomOptions
import io.livekit.android.audio.NoAudioHandler
import io.livekit.android.events.DisconnectReason
import io.livekit.android.events.RoomEvent
import io.livekit.android.room.participant.Participant
import io.livekit.android.room.participant.VideoTrackPublishOptions
import io.livekit.android.room.track.LocalAudioTrack
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.LocalVideoTrackOptions
import io.livekit.android.room.track.RemoteAudioTrack
import io.livekit.android.room.track.RemoteTrackPublication
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.RemoteVideoTrack
import io.livekit.android.room.track.TrackPublication
import io.livekit.android.room.track.VideoCaptureParameter
import io.livekit.android.room.track.VideoPreset169
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import livekit.org.webrtc.AudioTrackSink
import livekit.org.webrtc.CameraVideoCapturer
import livekit.org.webrtc.EglBase
import livekit.org.webrtc.VideoSink
import livekit.org.webrtc.audio.JavaAudioDeviceModule
import ru.quazarmsg.core.room.Picture
import ru.quazarmsg.core.room.RoomEnd
import ru.quazarmsg.core.room.RoomEvents
import ru.quazarmsg.core.room.RoomLine
import ru.quazarmsg.core.room.RoomLines
import ru.quazarmsg.core.room.RoomTicket
import java.io.IOException
import java.nio.ByteOrder
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeSource

/** Голос в Комнатах через LiveKit. */
class LiveKitRooms(private val context: Context) : RoomLines {
    /** Последняя открытая Комната: на неё смотрят проверки. */
    @Volatile internal var last: LiveKitLine? = null
    private val _shown = MutableStateFlow<LiveKitLine?>(null)
    /** Чьё видео рисовать. */
    val shown: StateFlow<LiveKitLine?> = _shown
    override fun open(events: RoomEvents): LiveKitLine = LiveKitLine(context.applicationContext, events).also { last = it; _shown.value = it }
}

/**
 * Видео одного человека. Качество выбирает сервер по размеру на экране, а чего на экране нет, того не присылает.
 * Считаем это сами, без adaptiveStream: LiveKit (2.32) сообщает «скрыли» и «показали» независимыми заданиями, и если одно сразу за другим,
 * они порой меняются местами. Тогда видео на экране есть, а сервер его больше не шлёт.
 */
class RoomReel internal constructor(internal val track: VideoTrack, private val from: RemoteTrackPublication?) : Reel {
    private val sights = HashMap<VideoSink, Sight>()

    init { tell() }

    override fun add(sink: VideoSink, sight: Sight) {
        track.addRenderer(sink)
        synchronized(this) { sights[sink] = sight }
        sight.watcher = ::tell
        tell()
    }

    override fun remove(sink: VideoSink) {
        track.removeRenderer(sink)
        synchronized(this) { sights.remove(sink) }?.watcher = null
        tell()
    }

    /** Сколько ни меняй подряд, LiveKit отправит последнее, выждав 0,1 с. */
    @Synchronized private fun tell() {
        val seen = sights.values.filter { it.visible }.map { it.size() }
        if (seen.isNotEmpty()) from?.setVideoDimensions(Track.Dimensions(seen.maxOf { it.width }, seen.maxOf { it.height }))
        from?.setEnabled(seen.isNotEmpty())
    }

    /** Для проверок: что мы просим у сервера. */
    @Synchronized internal fun wish(): String = if (from == null) "своя" else "видна ${sights.values.any { it.visible }}, поток ${(track as? RemoteVideoTrack)?.streamState}"
}

/** Подписываемся на всё, но видео идёт только то, которое сейчас на экране (RoomReel). */
class LiveKitLine(context: Context, private val events: RoomEvents) : RoomLine {
    override val voices = MutableStateFlow(emptyMap<String, Float>())
    override val open = MutableStateFlow(emptySet<String>())
    override val people = MutableStateFlow(emptyMap<String, String>())
    override val pictures = MutableStateFlow(emptySet<Picture>())
    @Volatile private var reels: Map<Picture, RoomReel> = emptyMap()
    /** По одному на дорожку: старый экран прощается с видео, когда новый его уже показывает. */
    private val films = HashMap<VideoTrack, RoomReel>()
    fun reel(picture: Picture): RoomReel? = reels[picture]
    /** Общая графика: кадры идут из камеры в кодек и на экран, не покидая видеопамяти. */
    private val egl = EglBase.create()
    val graphics: EglBase.Context get() = egl.eglBaseContext
    private val lens = Lens(context) { events.dark(it) }
    /** Передняя камера: себя показываем как в зеркале. */
    val mirror: StateFlow<Boolean> get() = lens.front
    private var camera: CameraVideoCapturer? = null
    @Volatile private var filmed: LocalVideoTrack? = null
    /** Когда убрали прежнюю камеру. */
    private var dropped: TimeSource.Monotonic.ValueTimeMark? = null
    private val mayFilm = MutableStateFlow(false)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    @Volatile private var hushed: Set<String> = emptySet()
    @Volatile private var volumes: Map<String, Float> = emptyMap()
    @Volatile private var speaking = false
    private val heard = ConcurrentHashMap<RemoteAudioTrack, Pair<String, AudioTrackSink>>()
    private var mine: LocalAudioTrack? = null

    private val room = LiveKit.create(
        context, RoomOptions(dynacast = true),
        LiveKitOverrides(eglBase = egl, audioOptions = AudioOptions(
            // Динамиком, наушниками и правом на звук распоряжается CallAudio — одинаково для звонков и Комнат.
            audioHandler = NoAudioHandler(),
            // Иначе микрофон пишет ещё до того, как WebRTC к нему готов: попади запись в этот миг, приложение падает (webrtc-sdk/android#63).
            disableAudioPrewarming = true,
            javaAudioDeviceModuleCustomizer = { it.setAudioRecordErrorCallback(object : JavaAudioDeviceModule.AudioRecordErrorCallback {
                override fun onWebRtcAudioRecordInitError(message: String?) = events.voiceless()
                override fun onWebRtcAudioRecordStartError(code: JavaAudioDeviceModule.AudioRecordStartErrorCode?, message: String?) = events.voiceless()
                override fun onWebRtcAudioRecordError(message: String?) = events.voiceless()
            }) },
        )),
    )

    override suspend fun connect(ticket: RoomTicket) {
        // Видео ушло с экрана — LiveKit (2.32) пересоздаёт приёмник, а кадры ещё в пути. WebRTC принимает их за незнакомое видео и заводит
        // на то же место второй приёмник, без экрана: картинки потом нет до конца встречи. Просим незнакомое видео отбрасывать.
        tuneWebRtc()
        scope.launch(start = CoroutineStart.UNDISPATCHED) { room.events.events.collect(::on) }
        // Два соединения, а не одно: в одном телефон сам предлагает каждую смену состава, и библиотека (2.32) при двух сменах подряд
        // отменяет своё же неотправленное предложение. Ответа на него ждут вечно, и новых голосов уже не слышно.
        room.connect(ticket.url, ticket.token, ConnectOptions(autoSubscribe = false, singlePeerConnection = false))
        listen()
        meet()
        tellAllowed()
    }

    private fun meet() { people.value = room.remoteParticipants.values.mapNotNull { who -> who.identity?.value?.let { it to who.name.orEmpty().ifEmpty { "Участник" } } }.toMap() }

    private fun on(event: RoomEvent) {
        when (event) {
            is RoomEvent.Reconnecting -> events.lost()
            is RoomEvent.Reconnected -> { listen(); events.back() }
            is RoomEvent.TrackPublished -> want(event.publication)
            is RoomEvent.TrackSubscribed -> (event.track as? RemoteAudioTrack)?.let { hear(it, event.participant) }
            is RoomEvent.TrackUnsubscribed -> (event.track as? RemoteAudioTrack)?.let(::forget)
            is RoomEvent.TrackMuted -> event.participant.identity?.value?.let(::quiet)
            is RoomEvent.ParticipantDisconnected -> event.participant.identity?.value?.let(::quiet)
            is RoomEvent.ParticipantPermissionsChanged -> if (event.participant === room.localParticipant) tellAllowed()
            is RoomEvent.Disconnected -> events.ended(when (event.reason) {
                DisconnectReason.PARTICIPANT_REMOVED -> RoomEnd.Removed
                DisconnectReason.ROOM_DELETED -> RoomEnd.Closed
                DisconnectReason.DUPLICATE_IDENTITY -> RoomEnd.OtherDevice
                else -> RoomEnd.Broken
            })
            else -> {}
        }
        look()
        meet()
        open.value = room.remoteParticipants.values.filter { it.isMicrophoneEnabled }.mapNotNullTo(HashSet()) { it.identity?.value }
    }

    private fun tellAllowed() {
        val rights = room.localParticipant.permissions ?: return
        fun may(what: Track.Source) = rights.canPublish && (rights.canPublishSources.isEmpty() || what in rights.canPublishSources)
        events.allowed(may(Track.Source.MICROPHONE))
        val before = mayFilm.value
        mayFilm.value = may(Track.Source.CAMERA)
        if (before && !mayFilm.value && filmed != null) events.dark(null)
    }

    private fun listen() = room.remoteParticipants.values.forEach { who -> who.trackPublications.values.forEach(::want) }
    private fun want(publication: TrackPublication) { if (publication is RemoteTrackPublication) publication.setSubscribed(true) }

    @Synchronized private fun look() {
        val now = LinkedHashMap<Picture, RoomReel>()
        val alive = HashSet<VideoTrack>()
        fun add(who: Participant) = who.trackPublications.values.forEach { one ->
            val track = one.track as? VideoTrack
            val id = who.identity?.value
            if (track != null && id != null) {
                alive += track
                val film = films.getOrPut(track) { RoomReel(track, one as? RemoteTrackPublication) }
                if (!one.muted) now[Picture(id, screen = one.source == Track.Source.SCREEN_SHARE)] = film
            }
        }
        room.remoteParticipants.values.forEach(::add)
        if (filmed != null) add(room.localParticipant)
        films.keys.retainAll(alive)
        reels = now
        pictures.value = now.keys
    }

    private fun hear(track: RemoteAudioTrack, from: Participant) {
        val who = from.identity?.value ?: return
        val meter = Meter { level -> loud(who, level) }
        val sink = AudioTrackSink { data, bits, _, _, _, _ -> if (bits == 16) meter.hear(data.order(ByteOrder.LITTLE_ENDIAN), quiet = who in hushed) }
        heard[track] = who to sink
        track.addSink(sink)
        track.setVolume(gain(who))
    }

    private fun forget(track: RemoteAudioTrack) { heard.remove(track)?.let { (who, sink) -> runCatching { track.removeSink(sink) }; quiet(who) } }
    private fun loud(who: String, level: Float) = voices.update { if (it[who] == level) it else it + (who to level) }
    private fun quiet(who: String) = voices.update { it - who }

    private val own = Meter { level -> room.localParticipant.identity?.value?.let { loud(it, level) } }
    private val ownSink = AudioTrackSink { data, bits, _, _, _, _ -> if (bits == 16) own.hear(data.order(ByteOrder.LITTLE_ENDIAN), quiet = !speaking) }

    override suspend fun microphone(on: Boolean) {
        speaking = on
        if (!room.localParticipant.setMicrophoneEnabled(on) && on) throw IOException("Микрофон не включился")
        val track = room.localParticipant.getTrackPublication(Track.Source.MICROPHONE)?.track as? LocalAudioTrack
        if (track !== mine) { mine?.removeSink(ownSink); mine = track; track?.addSink(ownSink) }
        if (!on) room.localParticipant.identity?.value?.let(::quiet)
    }

    override suspend fun camera(on: Boolean, seat: suspend () -> Unit) {
        if (!on) {
            val old = filmed
            filmed = null; camera = null
            if (old != null) { look(); drop(old); dropped = TimeSource.Monotonic.markNow() }
            seat()
            // Иначе прежнее право примем за новое, а его как раз забирают.
            withTimeoutOrNull(PATIENCE_MS) { mayFilm.first { !it } }
            return
        }
        seat()
        // Право приходит от LiveKit чуть позже ответа сервера.
        withTimeoutOrNull(PATIENCE_MS) { mayFilm.first { it } } ?: throw IOException("Нет права на камеру")
        // Комнату свернули и сразу вернулись: LiveKit (2.32) ещё договаривается с сервером, что прежней камеры нет. Новая, добавленная
        // в этот миг, ломает его предложение («order of m-lines»), повторить его он не догадывается, и нас не видно до конца встречи.
        dropped?.let { delay(SETTLE - it.elapsedNow()) }
        val fresh = lens.open() ?: return events.dark(Lens.NONE)
        val track = room.localParticipant.createVideoTrack("camera", fresh, LocalVideoTrackOptions(captureParams = VideoCaptureParameter(Lens.WIDTH, Lens.HEIGHT, Lens.RATE)))
        camera = fresh; filmed = track
        try {
            track.startCapture()
            // Три размера, как у сайта: плитке — маленький, большому экрану — 720p.
            val how = VideoTrackPublishOptions(videoEncoding = VideoPreset169.H720.encoding, simulcastLayers = listOf(VideoPreset169.H180, VideoPreset169.H360), source = Track.Source.CAMERA)
            if (!room.localParticipant.publishVideoTrack(track, how)) throw IOException("Камера не показалась")
        } catch (e: Exception) { filmed = null; camera = null; drop(track); throw e }
        look()
    }

    /** Отпустить камеру: огонёк гаснет, другим приложениям она свободна. LiveKit мог успеть и сам: модератор или конец связи. */
    private fun drop(track: LocalVideoTrack) { runCatching { room.localParticipant.unpublishTrack(track) }; runCatching { track.stop() }; runCatching { track.dispose() } }

    override fun flip() { camera?.let(lens::flip) }

    override fun deaf(on: Boolean) = room.setSpeakerMute(on)

    override fun hush(people: Set<String>) {
        hushed = people
        retune()
    }

    override fun volumes(levels: Map<String, Float>) {
        volumes = levels
        retune()
    }

    private fun retune() { for ((track, from) in heard) track.setVolume(gain(from.first)) }
    internal fun gain(who: String): Double = if (who in hushed) 0.0 else (volumes[who] ?: 1f).toDouble()

    /** Сколько голосов сейчас слышим: проверки видят по нему, что звук дошёл. */
    internal val hearing get() = heard.size

    /** Чьи дорожки видим и приняли ли их: проверки пишут это в отчёт, когда голос не дошёл. */
    internal fun tracks(): String = "${room.state}, слышим $hearing" + (room.remoteParticipants.values + room.localParticipant).joinToString("") { who ->
        "\n  ${who.name}: " + who.trackPublications.values.joinToString { one -> "${one.source} есть ${one.track != null}, принята ${one.subscribed}, выключена ${one.muted}" }.ifEmpty { "дорожек нет" }
    }

    /** Что с видео в пути: проверки пишут это в журнал, когда кадры не дошли. */
    internal suspend fun report(picture: Picture): String {
        val reel = reel(picture) ?: return "дорожки нет"
        val stats = reel.track.getRTCStats()?.statsMap?.values.orEmpty().filter { it.type == "outbound-rtp" || it.type == "inbound-rtp" }
        return reel.wish() + stats.joinToString("") { one -> "\n  " + one.type + REPORTED.mapNotNull { key -> one.members[key]?.let { " $key=$it" } }.joinToString("") }
    }

    /** Прощание с сервером ждёт сети, а позвать могут с любого потока. WebRTC LiveKit закрывает уже после release, на своём потоке. */
    override fun close() { scope.cancel(); thread(name = "room-close") { filmed?.let(::drop); room.release(); RtcThread.then(::tuneWebRtc); egl.release() } }

    private companion object {
        const val PATIENCE_MS = 5_000L
        val SETTLE = 1.seconds
        val REPORTED = listOf(
            "rid", "active", "frameWidth", "frameHeight", "framesSent", "framesEncoded", "keyFramesEncoded", "packetsSent", "targetBitrate", "qualityLimitationReason", "encoderImplementation",
            "packetsReceived", "framesReceived", "framesDecoded", "keyFramesDecoded", "framesDropped", "decoderImplementation", "pliCount", "firCount", "nackCount",
        )
    }
}
