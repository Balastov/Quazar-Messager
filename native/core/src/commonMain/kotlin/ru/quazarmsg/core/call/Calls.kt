package ru.quazarmsg.core.call

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.CallRecord
import ru.quazarmsg.core.api.QuazarApi
import ru.quazarmsg.core.api.QuazarJson
import ru.quazarmsg.core.api.Realtime
import ru.quazarmsg.core.api.string
import kotlin.time.Clock
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Instant
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

enum class CallPhase { Incoming, Outgoing, Connecting, Active, Ended }

/** У кого пропала связь; Unknown — звук прервался, а чья сеть виновата, неизвестно. */
enum class Lost { Me, Peer, Unknown }

data class Call(
    val id: String, val chatId: String, val peerId: String, val phase: CallPhase,
    /** Имя из уведомления: приложение могло ещё не загрузить чаты. */
    val name: String? = null,
    val video: Boolean = false,
    /** У собеседника уже звонит. */
    val ringing: Boolean = false,
    val muted: Boolean = false,
    /** Своя камера включена. Собеседник её не видит, пока экран звонка скрыт. */
    val camera: Boolean = false,
    /** Почему камера не работает, словами для человека. */
    val cameraTrouble: String? = null,
    val peerCamera: Boolean = false, val peerScreen: Boolean = false,
    val since: Instant? = null,
    val lost: Lost? = null, val lostUntil: Instant? = null,
    /** Чем кончилось, словами для человека; только в Ended. */
    val end: String? = null, val talked: Duration? = null,
) {
    /** Есть на что смотреть. */
    val seen: Boolean get() = phase == CallPhase.Active && (peerCamera || peerScreen)
    /** Идёт наш разговор или дозвон, а не чужой звонок и не итог. */
    val ours: Boolean get() = phase == CallPhase.Outgoing || phase == CallPhase.Connecting || phase == CallPhase.Active
}

/** Звонок из уведомления (backend/app/core/fcm.py). token позволяет отклонить его без живого соединения. */
data class CallPush(val id: String, val chatId: String, val callerId: String, val name: String?, val video: Boolean, val endsAt: Instant, val token: String?)

/**
 * Личные звонки: кто кому звонит и на каком устройстве. Правила общие с сайтом (web/src/store/call.ts)
 * и сервером (backend/app/ws/calls.py). Звонок на аккаунт один. Всё состояние меняет один поток.
 */
class Calls internal constructor(
    private val myId: String, private val api: QuazarApi, private val realtime: Realtime,
    private val lines: CallLines?, parent: CoroutineScope,
) {
    private val turn = Dispatchers.Default.limitedParallelism(1)
    private val scope = CoroutineScope(parent.coroutineContext + turn)
    private val _now = MutableStateFlow<Call?>(null)
    /** null — звонка нет. Итог висит несколько секунд и гаснет сам. */
    val now: StateFlow<Call?> = _now
    private val _voices = MutableStateFlow(Voices())
    val voices: StateFlow<Voices> = _voices
    private val _unanswered = MutableSharedFlow<String>(extraBufferCapacity = 8, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    /** Входящий перестал звонить сам: сбросили, не дождались или ответили на другом устройстве. */
    val unanswered: SharedFlow<String> = _unanswered
    private val _history = MutableStateFlow<List<CallRecord>?>(null)
    /** Свежие сверху; null — ещё не загружали. */
    val history: StateFlow<List<CallRecord>?> = _history

    /** По нему сервер узнаёт вернувшееся после обрыва устройство. */
    @OptIn(ExperimentalUuidApi::class) private val device = Uuid.random().toString()
    private var live: Live? = null

    /** То, что живёт, пока идёт звонок. */
    private inner class Live(val id: String, val caller: Boolean, var token: String? = null) : LineEvents {
        val scope = CoroutineScope(this@Calls.scope.coroutineContext + Job(this@Calls.scope.coroutineContext.job))
        /** Дела для связи: строго по очереди, как пришли от сервера. */
        val tasks = Channel<suspend (CallLine) -> Unit>(Channel.UNLIMITED)
        var line: CallLine? = null
        var link = Link.Connecting
        /** Пути, найденные раньше времени: свои ждут, пока уйдёт описание звонка, чужие — пока оно придёт. */
        var early: MutableList<IceCandidate>? = mutableListOf()
        var theirEarly: MutableList<IceCandidate>? = mutableListOf()
        /** Сервер знает, что звонок идёт на этом устройстве. */
        var known = false
        /** Сервер подтвердил по живому соединению, что звонок ещё звонит. */
        var confirmed = false
        /** Экран звонка не виден: камеру на это время выключаем. */
        var hidden = false
        var meLost = false; var peerLost = false; var soundLost = false
        var patience: Job? = null
        var restarts: Job? = null
        var restartedAt: Instant? = null

        fun mine(block: suspend () -> Unit) { this@Calls.scope.launch { if (live === this@Live) block() } }
        override fun candidate(candidate: IceCandidate) = mine { early?.add(candidate) ?: send(candidate) }
        private suspend fun send(candidate: IceCandidate) { realtime.send(event("call_ice") { put("candidate", QuazarJson.encodeToJsonElement(candidate)) }) }
        suspend fun describe(type: String, sdp: String) {
            realtime.send(event("call_$type") { putJsonObject("sdp") { put("type", type); put("sdp", sdp) } })
            early.orEmpty().also { early = null }.forEach { send(it) }
        }
        fun described(line: CallLine) { theirEarly.orEmpty().also { theirEarly = null }.forEach(line::candidate) }
        override fun link(link: Link) = mine { onLink(this, link) }
        override fun broken(message: String) = mine { fail(message) }
        override fun blind(message: String) = mine { _now.update { it?.copy(camera = false, cameraTrouble = message) }; show(this) }
        fun event(type: String, more: JsonObjectBuilder.() -> Unit = {}) = buildJsonObject { put("type", type); put("call_id", id); more() }
    }

    init { scope.launch { realtime.connected.collect { onConnection(it) } } }

    // --- что делает человек ---

    /** Микрофон уже разрешён. Если идёт другой звонок, ничего не происходит. */
    @OptIn(ExperimentalUuidApi::class)
    fun start(chatId: String, peerId: String) { scope.launch {
        if (live != null || lines == null) return@launch
        val call = Live(Uuid.random().toString(), caller = true)
        begin(call, Call(call.id, chatId, peerId, CallPhase.Outgoing))
        openLine(call)
        call.scope.launch {
            val sent = deliver(call.event("call_invite") {
                put("chat_id", chatId); put("callee_id", peerId); put("device_id", device)
                putJsonObject("media") { put("audio", true); put("video", false) }
            })
            if (sent) call.known = true else finish(NO_SERVER)
        }
        // Обычно «не отвечает» говорит сервер; это на случай, если пропала связь с ним.
        call.scope.launch { delay(RING_MS); if (_now.value?.phase == CallPhase.Outgoing) fail("Нет ответа") }
    } }

    /** Микрофон уже разрешён, а для camera — и камера. Соединения с сервером может ещё не быть: телефон только что проснулся. */
    fun accept(camera: Boolean = false) { scope.launch {
        val call = live ?: return@launch
        if (_now.value?.phase != CallPhase.Incoming) return@launch
        // Видеозвонок сайт начинает с включённой камерой; что она выключена, он скажет сам.
        _now.update { it?.copy(camera = camera, peerCamera = it.video) }
        connecting(call)
        openLine(call)
        call.scope.launch { if (deliver(call.event("call_accept") { put("device_id", device) })) call.known = true else finish(NO_SERVER) }
    } }

    /** Отклонить входящий, сбросить исходящий или закончить разговор. */
    fun hangUp() { scope.launch {
        val call = live ?: return@launch
        if (_now.value?.phase != CallPhase.Incoming) { tell(call.event("call_hangup") { put("reason", "hangup") }); return@launch finish(DONE) }
        close()
        decline(call.id, call.token)
    } }

    /** Отклонить по уведомлению; звонка приложение может уже не помнить. */
    suspend fun decline(id: String, token: String?): Unit = withContext(turn) {
        if (live?.id == id && _now.value?.phase == CallPhase.Incoming) close()
        val event = buildJsonObject { put("type", "call_reject"); put("call_id", id); put("reason", "rejected") }
        if (realtime.send(event)) return@withContext
        if (token == null) { deliver(event); return@withContext }
        repeat(3) { attempt ->
            try { api.declineCall(id, token); return@withContext } catch (e: ApiException) { if (!e.isTemporary) return@withContext }
            delay(1_000L shl attempt)
        }
    }

    fun mute(on: Boolean) { scope.launch {
        if (live == null) return@launch
        _now.update { it?.copy(muted = on) }
        live?.line?.mute(on)
    } }

    /** Камера уже разрешена. */
    fun camera(on: Boolean) { scope.launch {
        val call = live ?: return@launch
        if (_now.value?.ours != true) return@launch
        _now.update { it?.copy(camera = on, cameraTrouble = null) }
        show(call)
    } }

    fun flip() { scope.launch { if (_now.value?.camera == true) live?.line?.flip() } }

    /** Экран звонка скрыли или показали снова. */
    fun hidden(on: Boolean) { scope.launch {
        val call = live ?: return@launch
        if (call.hidden == on) return@launch
        call.hidden = on
        if (_now.value?.camera == true) show(call)
    } }

    /** Закрыть итог звонка. */
    fun dismiss() { scope.launch { if (live == null) _now.value = null } }

    suspend fun refreshHistory() { _history.value = api.callHistory() }

    /** Пропущенный звонок, если он и правда пропущен, а не принят или отклонён на другом устройстве. */
    suspend fun missed(id: String): CallRecord? {
        refreshHistory()
        return _history.value?.firstOrNull { it.id == id && it.missed(myId) }
    }

    // --- уведомления: приложение закрыто, живого соединения может не быть ---

    /**
     * true — звоним. confirm — об отмене сервер уведомлением не скажет (iPhone), поэтому, соединившись, ждём
     * подтверждения: звонки, которые ещё звонят, он присылает заново сам.
     */
    suspend fun ring(push: CallPush, confirm: Boolean = false): Boolean = withContext(turn) {
        if (live?.id == push.id) { live?.token = push.token; return@withContext true }
        val left = push.endsAt - Clock.System.now()
        if (left <= Duration.ZERO || live != null) return@withContext false
        incoming(Call(push.id, push.chatId, push.callerId, CallPhase.Incoming, push.name, push.video), left, push.token)
        if (confirm) live?.let { call ->
            call.scope.launch {
                realtime.connected.first { it }
                delay(CONFIRM_MS)
                if (!call.confirmed && _now.value?.phase == CallPhase.Incoming) lapsed()
            }
        }
        true
    }

    /** Сервер сообщил уведомлением, что звонок больше не звонит. */
    suspend fun silenced(id: String): Unit = withContext(turn) {
        if (live?.id == id && _now.value?.phase == CallPhase.Incoming) close()
    }

    internal suspend fun quit(): Unit = withContext(turn) {
        val call = live ?: return@withContext
        if (_now.value?.ours == true) realtime.send(call.event("call_hangup") { put("reason", "hangup") })
        close()
    }

    // --- ход звонка ---

    private fun begin(call: Live, state: Call) {
        live = call
        _voices.value = Voices()
        _now.value = state
        realtime.urgent = true
    }

    private fun incoming(state: Call, left: Duration, token: String?) {
        val call = Live(state.id, caller = false, token)
        begin(call, state)
        call.scope.launch { delay(left); if (_now.value?.phase == CallPhase.Incoming) lapsed() }
    }

    private fun connecting(call: Live) {
        _now.update { it?.copy(phase = CallPhase.Connecting) }
        call.scope.launch { delay(CONNECT_MS); if (_now.value?.phase == CallPhase.Connecting) fail(FAILED) }
    }

    private fun openLine(call: Live) { call.scope.launch {
        val servers = try { api.iceServers() } catch (e: ApiException) { return@launch fail(if (e.isNetwork) NO_SERVER else e.message ?: FAILED) }
        val line = try { lines!!.open(servers, call) } catch (e: CancellationException) { throw e } catch (e: Exception) { return@launch fail(e.message ?: FAILED) }
        try {
            call.line = line
            line.mute(_now.value?.muted == true)
            line.camera(call.films)
            launch { line.voices.collect { _voices.value = it } }
            for (task in call.tasks) {
                try { task(line) } catch (e: CancellationException) { throw e } catch (_: Exception) {
                    // Посреди разговора это встречный ответ на устаревший запрос: звонивший попробует снова.
                    if (_now.value?.phase != CallPhase.Active) fail(FAILED)
                }
            }
        } finally { line.close() }
    } }

    private fun offer(call: Live, restart: Boolean) {
        call.tasks.trySend { line -> call.describe("offer", line.offer(restart)) }
    }

    private fun onLink(call: Live, link: Link) {
        call.link = link
        val phase = _now.value?.phase
        when {
            link == Link.Connected && (phase == CallPhase.Connecting || phase == CallPhase.Active) -> {
                call.soundLost = false
                call.restarts?.cancel()
                _now.update { it?.copy(phase = CallPhase.Active, since = it.since ?: Clock.System.now()) }
                call.scope.launch { tellVideo(call) }
                weigh(call)
            }
            (link == Link.Lost || link == Link.Failed) && phase == CallPhase.Active -> {
                call.soundLost = true
                weigh(call)
                if (call.caller && call.restarts?.isActive != true) call.restarts = call.scope.launch { while (true) { restart(call); delay(RESTART_MS) } }
            }
            link == Link.Failed -> fail(FAILED)
        }
    }

    /** Путь ищет заново только звонивший, иначе запросы пошли бы навстречу друг другу. */
    private fun restart(call: Live, now: Boolean = false) {
        if (!call.caller || call.link == Link.Connected || !realtime.connected.value || _now.value?.phase == CallPhase.Outgoing) return
        val last = call.restartedAt
        if (!now && last != null && Clock.System.now() - last < RESTART_MS.milliseconds) return
        call.restartedAt = Clock.System.now()
        offer(call, restart = true)
    }

    /** Чья связь пропала; ждём её возвращения столько же, сколько сервер. */
    private fun weigh(call: Live) {
        val state = _now.value ?: return
        val lost = when {
            state.phase != CallPhase.Active -> null
            call.meLost -> Lost.Me
            call.peerLost -> Lost.Peer
            call.soundLost -> Lost.Unknown
            else -> null
        }
        if (lost == null) { call.patience?.cancel(); call.patience = null }
        else if (call.patience == null) {
            _now.update { it?.copy(lostUntil = Clock.System.now() + PATIENCE_MS.milliseconds) }
            call.patience = call.scope.launch {
                delay(PATIENCE_MS)
                tell(call.event("call_hangup") { put("reason", "disconnect") })
                finish(if (_now.value?.lost == Lost.Me) "Нет связи, звонок завершён" else BROKE)
            }
        }
        _now.update { it?.copy(lost = lost, lostUntil = if (lost == null) null else it.lostUntil) }
    }

    private suspend fun onConnection(open: Boolean) {
        val call = live ?: return
        if (_now.value?.ours != true) return
        call.meLost = !open
        if (open && call.known) {
            realtime.send(call.event("call_resume") { put("device_id", device) })
            restart(call, now = true)
        }
        weigh(call)
    }

    private val Live.films get() = _now.value?.camera == true && !hidden

    /** Включить или выключить камеру по-настоящему и предупредить собеседника. */
    private suspend fun show(call: Live) {
        call.line?.camera(call.films)
        if (_now.value?.phase == CallPhase.Active) tellVideo(call)
    }

    /** Собеседник по этому сообщению решает, показать картинку или аватарку. */
    private suspend fun tellVideo(call: Live) { realtime.send(call.event("call_media") { put("video", call.films); put("screen", false) }) }

    /** Дальше нельзя: сказать собеседнику и показать почему. */
    private fun fail(why: String) {
        val call = live ?: return
        tell(call.event("call_hangup") { put("reason", "error") })
        finish(why)
    }

    /** Последнее слово о звонке: уходит, даже если связь вернётся не сразу. */
    private fun tell(event: JsonObject) { scope.launch { deliver(event) } }

    private suspend fun deliver(event: JsonObject): Boolean = withTimeoutOrNull(DELIVER_MS) {
        while (!realtime.send(event)) { realtime.connected.first { it }; delay(50) }
        true
    } ?: false

    private fun finish(why: String) {
        val ended = _now.value?.run { copy(phase = CallPhase.Ended, end = why, talked = since?.let { Clock.System.now() - it }, lost = null, lostUntil = null) }
        close(ended)
        scope.launch { delay(SUMMARY_MS); _now.compareAndSet(ended, null) }
    }

    private fun close(summary: Call? = null) {
        live?.scope?.cancel()
        live = null
        realtime.urgent = false
        _voices.value = Voices()
        _now.value = summary
        scope.launch { try { refreshHistory() } catch (_: ApiException) {} }
    }

    private fun lapsed() { val id = live?.id; close(); if (id != null) _unanswered.tryEmit(id) }

    // --- события сервера ---

    internal fun onEvent(type: String, e: JsonObject) { scope.launch { handle(type, e) } }

    private suspend fun handle(type: String, e: JsonObject) {
        val id = e.string("call_id")
        if (type == "call_invite") return invited(id ?: return, e)
        val call = live ?: return
        if (id != null && id != call.id) return
        val phase = _now.value?.phase
        when (type) {
            "call_ringing" -> _now.update { it?.copy(ringing = true) }
            "call_accept" -> when {
                e.string("accepted_by") == myId -> if (phase == CallPhase.Incoming) close()
                phase == CallPhase.Outgoing -> { connecting(call); offer(call, restart = false) }
            }
            // Звонок приняли на другом устройстве: этому отвечать нельзя.
            "call_offer" -> if (phase != CallPhase.Incoming) sdp(e)?.let { theirs ->
                call.tasks.trySend { line -> val answer = line.answer(theirs); call.described(line); call.describe("answer", answer) }
            }
            "call_answer" -> sdp(e)?.let { theirs -> call.tasks.trySend { it.accept(theirs); call.described(it) } }
            "call_ice" -> (e["candidate"] as? JsonObject)?.let { found ->
                val candidate = QuazarJson.decodeFromJsonElement<IceCandidate>(found)
                if (candidate.candidate.isNotEmpty()) call.tasks.trySend { line -> call.theirEarly?.add(candidate) ?: line.candidate(candidate) }
            }
            "call_media" -> _now.update { it?.copy(peerCamera = e.flag("video"), peerScreen = e.flag("screen")) }
            "call_reject" -> if (phase == CallPhase.Incoming) close() else finish("Звонок отклонён")
            "call_hangup" -> when {
                phase == CallPhase.Incoming -> lapsed()
                e.string("reason") == "answered_elsewhere" -> close()
                e.string("reason") == "timeout" -> finish("Нет ответа")
                e.string("reason") == "disconnect" -> finish(BROKE)
                else -> finish(DONE)
            }
            "call_reconnecting" -> if (e.string("user_id") != myId) { call.peerLost = true; weigh(call) }
            "call_reconnected" -> if (e.string("user_id") != myId) { call.peerLost = false; weigh(call); tellVideo(call); restart(call, now = true) }
            // Сервер звонка уже не помнит. Если и звука нет, продолжать нечего.
            "call_resume_failed" -> if (call.link != Link.Connected) finish(BROKE)
            "call_busy" -> finish("Собеседник сейчас говорит с кем-то ещё")
            "call_unavailable" -> finish("Собеседник не в сети")
            "call_error" -> finish(when (e.string("error")) {
                "already_in_call" -> "Вы уже говорите на другом устройстве"
                "blocked" -> "Вы заблокировали звонки с этим человеком"
                "not_allowed" -> "Позвонить этому человеку нельзя"
                "invalid_accept" -> "Звонок уже закончился"
                else -> FAILED
            })
        }
    }

    private suspend fun invited(id: String, e: JsonObject) {
        if (e.string("callee_id") != myId) return
        if (live?.id == id) { live?.confirmed = true; return }
        if (live != null) { realtime.send(buildJsonObject { put("type", "call_reject"); put("call_id", id); put("reason", "busy") }); return }
        val video = (e["media"] as? JsonObject)?.flag("video") == true
        incoming(Call(id, e.string("chat_id") ?: return, e.string("caller_id") ?: return, CallPhase.Incoming, video = video), RING_MS.milliseconds, null)
    }

    private fun sdp(e: JsonObject): String? = (e["sdp"] as? JsonObject)?.string("sdp")

    private companion object {
        const val PATIENCE_MS = 10_000L
        const val RESTART_MS = 3_000L
        const val CONNECT_MS = 30_000L
        const val DELIVER_MS = 15_000L
        /** Сервер звонит 45 секунд; это запас, если его слово не дошло. */
        const val RING_MS = 60_000L
        const val CONFIRM_MS = 4_000L
        const val SUMMARY_MS = 6_000L
        const val DONE = "Звонок завершён"
        const val BROKE = "Связь прервалась"
        const val FAILED = "Не удалось установить соединение"
        const val NO_SERVER = "Нет связи с сервером Quazar"
    }
}

private fun JsonObject.flag(name: String) = (get(name) as? JsonPrimitive)?.booleanOrNull == true
