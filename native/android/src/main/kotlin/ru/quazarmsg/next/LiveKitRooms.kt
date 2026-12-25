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
import io.livekit.android.room.track.LocalAudioTrack
import io.livekit.android.room.track.RemoteAudioTrack
import io.livekit.android.room.track.RemoteTrackPublication
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.TrackPublication
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import livekit.org.webrtc.AudioTrackSink
import livekit.org.webrtc.audio.JavaAudioDeviceModule
import ru.quazarmsg.core.room.RoomEnd
import ru.quazarmsg.core.room.RoomEvents
import ru.quazarmsg.core.room.RoomLine
import ru.quazarmsg.core.room.RoomLines
import ru.quazarmsg.core.room.RoomTicket
import java.io.IOException
import java.nio.ByteOrder
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

/** Голос в Комнатах через LiveKit. */
class LiveKitRooms(private val context: Context) : RoomLines {
    /** Последняя открытая Комната: на неё смотрят проверки. */
    @Volatile internal var last: LiveKitLine? = null
    override fun open(events: RoomEvents): LiveKitLine = LiveKitLine(context.applicationContext, events).also { last = it }
}

/** Берём только голоса и звук показанных экранов: видео здесь пока не показываем, незачем тратить на него сеть. */
class LiveKitLine(context: Context, private val events: RoomEvents) : RoomLine {
    override val voices = MutableStateFlow(emptyMap<String, Float>())
    override val open = MutableStateFlow(emptySet<String>())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    @Volatile private var hushed: Set<String> = emptySet()
    @Volatile private var speaking = false
    private val heard = ConcurrentHashMap<RemoteAudioTrack, Pair<String, AudioTrackSink>>()
    private var mine: LocalAudioTrack? = null

    private val room = LiveKit.create(
        context, RoomOptions(),
        LiveKitOverrides(audioOptions = AudioOptions(
            // Динамиком, наушниками и правом на звук распоряжается CallAudio — одинаково для звонков и Комнат.
            audioHandler = NoAudioHandler(),
            javaAudioDeviceModuleCustomizer = { it.setAudioRecordErrorCallback(object : JavaAudioDeviceModule.AudioRecordErrorCallback {
                override fun onWebRtcAudioRecordInitError(message: String?) = events.voiceless()
                override fun onWebRtcAudioRecordStartError(code: JavaAudioDeviceModule.AudioRecordStartErrorCode?, message: String?) = events.voiceless()
                override fun onWebRtcAudioRecordError(message: String?) = events.voiceless()
            }) },
        )),
    )

    override suspend fun connect(ticket: RoomTicket) {
        scope.launch(start = CoroutineStart.UNDISPATCHED) { room.events.events.collect(::on) }
        // Два соединения, а не одно: в одном телефон сам предлагает каждую смену состава, и библиотека (2.32) при двух сменах подряд
        // отменяет своё же неотправленное предложение. Ответа на него ждут вечно, и новых голосов уже не слышно.
        room.connect(ticket.url, ticket.token, ConnectOptions(autoSubscribe = false, singlePeerConnection = false))
        listen()
        tellAllowed()
    }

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
        open.value = room.remoteParticipants.values.filter { it.isMicrophoneEnabled }.mapNotNullTo(HashSet()) { it.identity?.value }
    }

    private fun tellAllowed() {
        val rights = room.localParticipant.permissions ?: return
        events.allowed(rights.canPublish && (rights.canPublishSources.isEmpty() || Track.Source.MICROPHONE in rights.canPublishSources))
    }

    private fun listen() = room.remoteParticipants.values.forEach { who -> who.trackPublications.values.forEach(::want) }
    private fun want(publication: TrackPublication) { if (publication is RemoteTrackPublication && publication.kind == Track.Kind.AUDIO) publication.setSubscribed(true) }

    private fun hear(track: RemoteAudioTrack, from: Participant) {
        val who = from.identity?.value ?: return
        val meter = Meter { level -> loud(who, level) }
        val sink = AudioTrackSink { data, bits, _, _, _, _ -> if (bits == 16) meter.hear(data.order(ByteOrder.LITTLE_ENDIAN), quiet = who in hushed) }
        heard[track] = who to sink
        track.addSink(sink)
        track.setVolume(if (who in hushed) 0.0 else 1.0)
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

    override fun deaf(on: Boolean) = room.setSpeakerMute(on)

    override fun hush(people: Set<String>) {
        hushed = people
        for ((track, from) in heard) track.setVolume(if (from.first in people) 0.0 else 1.0)
    }

    /** Сколько голосов сейчас слышим: проверки видят по нему, что звук дошёл. */
    internal val hearing get() = heard.size

    /** Прощание с сервером ждёт сети, а позвать могут с любого потока. */
    override fun close() { scope.cancel(); thread(name = "room-close") { room.release() } }
}
