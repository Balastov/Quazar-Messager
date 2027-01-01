package ru.quazarmsg.core.ios

import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import ru.quazarmsg.core.call.CallLine
import ru.quazarmsg.core.call.CallLines
import ru.quazarmsg.core.call.IceCandidate
import ru.quazarmsg.core.call.IceServer
import ru.quazarmsg.core.call.LineEvents
import ru.quazarmsg.core.call.Link
import ru.quazarmsg.core.call.Voices
import ru.quazarmsg.core.room.Picture
import ru.quazarmsg.core.room.RoomEnd
import ru.quazarmsg.core.room.RoomEvents
import ru.quazarmsg.core.room.RoomLine
import ru.quazarmsg.core.room.RoomLines
import ru.quazarmsg.core.room.RoomTicket

/** Звук и видео разговоров: делает Swift, LiveKit для Комнат и WebRTC для личных звонков. Зовут с любого потока, по очереди. */
interface SoundMaker {
    fun room(signals: RoomSignals): RoomSound
    fun call(servers: List<IceServer>, signals: CallSignals): CallSound
}

/** Голос и видео одной Комнаты. done(null) — получилось, иначе почему нет. */
interface RoomSound {
    fun connect(url: String, token: String, done: (String?) -> Unit)
    fun microphone(on: Boolean, done: (String?) -> Unit)
    fun camera(on: Boolean, done: (String?) -> Unit)
    fun flip()
    fun deaf(on: Boolean)
    /** Кого слышно не как обычно: 0 — совсем не слышно, 2 — вдвое громче. Остальные — 1. */
    fun gains(levels: Map<String, Float>)
    fun close()
}

/** Что Swift сообщает о Комнате. */
class RoomSignals internal constructor(private val events: RoomEvents) {
    internal val voices = MutableStateFlow(emptyMap<String, Float>())
    internal val open = MutableStateFlow(emptySet<String>())
    internal val people = MutableStateFlow(emptyMap<String, String>())
    internal val pictures = MutableStateFlow(emptySet<Picture>())
    internal val mayFilm = MutableStateFlow(false)
    private var maySpeak: Boolean? = null

    fun heard(levels: Map<String, Float>) { voices.value = levels }
    /** people — имена остальных, open — у кого включён микрофон. */
    fun inside(people: Map<String, String>, open: Set<String>, pictures: List<Picture>) { this.people.value = people; this.open.value = open; this.pictures.value = pictures.toSet() }
    fun allowed(speak: Boolean, film: Boolean, filming: Boolean) {
        if (maySpeak != speak) { maySpeak = speak; events.allowed(speak) }
        val before = mayFilm.value
        mayFilm.value = film
        if (before && !film && filming) events.dark(null)
    }
    fun lost() = events.lost()
    fun back() = events.back()
    fun ended(why: RoomEnd) = events.ended(why)
    fun voiceless() = events.voiceless()
    fun dark(why: String) = events.dark(why)
}

interface CallSound {
    /** done(описание, null) или done(null, почему нет). */
    fun offer(restart: Boolean, done: (String?, String?) -> Unit)
    fun answer(offer: String, done: (String?, String?) -> Unit)
    fun accept(answer: String, done: (String?) -> Unit)
    fun candidate(candidate: IceCandidate)
    fun mute(on: Boolean)
    fun camera(on: Boolean)
    fun flip()
    fun close()
}

class CallSignals internal constructor(private val events: LineEvents) {
    internal val voices = MutableStateFlow(Voices())
    fun heard(peer: Float, mine: Float) { voices.value = Voices(peer, mine) }
    fun candidate(candidate: String, mid: String?, line: Int) = events.candidate(IceCandidate(candidate, mid, line))
    fun connected() = events.link(Link.Connected)
    fun lost() = events.link(Link.Lost)
    fun failed() = events.link(Link.Failed)
    fun broken(message: String) = events.broken(message)
    fun blind(message: String) = events.blind(message)
}

private class SoundFailure(message: String) : Exception(message)

private suspend fun settle(ask: ((String?) -> Unit) -> Unit) = suspendCancellableCoroutine { waiting ->
    ask { why -> if (waiting.isActive) { if (why == null) waiting.resume(Unit) else waiting.resumeWithException(SoundFailure(why)) } }
}
private suspend fun describe(ask: ((String?, String?) -> Unit) -> Unit): String = suspendCancellableCoroutine { waiting ->
    ask { text, why -> if (waiting.isActive) { if (text != null) waiting.resume(text) else waiting.resumeWithException(SoundFailure(why.orEmpty())) } }
}

internal class AppleRooms(private val maker: SoundMaker) : RoomLines {
    override fun open(events: RoomEvents): RoomLine { val signals = RoomSignals(events); return AppleRoom(maker.room(signals), signals) }
}

private class AppleRoom(private val sound: RoomSound, private val signals: RoomSignals) : RoomLine {
    override val voices get() = signals.voices
    override val open get() = signals.open
    override val people get() = signals.people
    override val pictures get() = signals.pictures
    private var hushed = emptySet<String>()
    private var levels = emptyMap<String, Float>()

    override suspend fun connect(ticket: RoomTicket) = settle { sound.connect(ticket.url, ticket.token, it) }
    override suspend fun microphone(on: Boolean) = settle { sound.microphone(on, it) }
    override suspend fun camera(on: Boolean, seat: suspend () -> Unit) {
        if (!on) {
            settle { sound.camera(false, it) }
            seat()
            // Иначе прежнее право примем за новое, а его как раз забирают.
            withTimeoutOrNull(PATIENCE_MS) { signals.mayFilm.first { !it } }
            return
        }
        seat()
        // Право приходит от LiveKit чуть позже ответа сервера.
        withTimeoutOrNull(PATIENCE_MS) { signals.mayFilm.first { it } } ?: throw SoundFailure("Нет права на камеру")
        settle { sound.camera(true, it) }
    }
    override fun flip() = sound.flip()
    override fun deaf(on: Boolean) = sound.deaf(on)
    override fun volumes(levels: Map<String, Float>) { this.levels = levels; tune() }
    override fun hush(people: Set<String>) { hushed = people; tune() }
    private fun tune() = sound.gains(levels + hushed.associateWith { 0f })
    override fun close() = sound.close()

    private companion object { const val PATIENCE_MS = 5_000L }
}

internal class AppleCalls(private val maker: SoundMaker) : CallLines {
    override fun open(servers: List<IceServer>, events: LineEvents): CallLine { val signals = CallSignals(events); return AppleCall(maker.call(servers, signals), signals) }
}

private class AppleCall(private val sound: CallSound, private val signals: CallSignals) : CallLine {
    override val voices get() = signals.voices
    override suspend fun offer(restart: Boolean) = describe { sound.offer(restart, it) }
    override suspend fun answer(offer: String) = describe { sound.answer(offer, it) }
    override suspend fun accept(answer: String) = settle { sound.accept(answer, it) }
    override fun candidate(candidate: IceCandidate) = sound.candidate(candidate)
    override fun mute(on: Boolean) = sound.mute(on)
    override fun camera(on: Boolean) = sound.camera(on)
    override fun flip() = sound.flip()
    override fun close() = sound.close()
}
