package ru.quazarmsg.core.room

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.QuazarApi
import ru.quazarmsg.core.api.QuazarJson
import ru.quazarmsg.core.api.string
import ru.quazarmsg.core.call.Call
import ru.quazarmsg.core.call.CallPhase
import ru.quazarmsg.core.guide.BoardItem
import ru.quazarmsg.core.guide.MemberBoard
import ru.quazarmsg.core.guide.RoomBoard
import ru.quazarmsg.core.star.Channel as Planet
import ru.quazarmsg.core.star.Occupant
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.Stars
import kotlin.time.Clock
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant
import kotlin.time.TimeMark
import kotlin.time.TimeSource

enum class StayPhase { Entering, Inside, Lost }

/** Комната, в которой мы сейчас. */
data class Stay(
    val starId: String, val channelId: String, val name: String,
    /** Комната рабочей Звезды; иначе — Планета. */
    val work: Boolean = true,
    val phase: StayPhase = StayPhase.Entering,
    val muted: Boolean = false,
    /** Здесь говорят не все, и мы только слушаем. */
    val listenOnly: Boolean = false,
    /** Модератор выключил нам микрофон. */
    val silenced: Boolean = false,
    /** Звук выключен: мы никого не слышим, и нас тоже не слышно. */
    val deaf: Boolean = false,
    /** Почему нет микрофона, словами для человека. */
    val trouble: String? = null,
    /** Своя камера включена. Остальные её не видят, пока экран Комнаты скрыт. */
    val camera: Boolean = false,
    /** Мы подняли руку. Опускается сама, когда заговорили и говорим LONG_TALK_MS. */
    val hand: Boolean = false,
    /** Мы здесь по ссылке учителя, а не участник Звезды. */
    val guest: RoomGuest? = null,
) {
    val speaks: Boolean get() = !muted && !listenOnly && !silenced && !deaf && trouble == null
}

/** Чем закрытая дверь открылась для нас. */
enum class DoorKind { Invited, Admitted, Lobby, Free }

/** Нас зовут или впускают. */
data class OpenDoor(val starId: String, val channelId: String, val room: String, val star: String, val kind: DoorKind, val from: String? = null, val until: Instant)

/** Мы стучимся. waiting — попросили подождать. */
data class MyKnock(val id: String, val starId: String, val channelId: String, val room: String, val waiting: Boolean = false)

/** К нам стучатся. */
data class Visitor(val knockId: String, val starId: String, val channelId: String, val userId: String, val name: String, val room: String, val waiting: Boolean, val until: Instant)

enum class KnockReply(internal val word: String) { Admit("admit"), Wait("wait"), Deny("deny") }

@Serializable internal data class Knock(val id: String, @SerialName("channel_id") val channelId: String, @SerialName("user_id") val userId: String, val status: String = "pending")

/**
 * Голос в Комнатах и их двери. Правила общие с сайтом (web/src/store/voice.ts, doors.ts): Комната одна,
 * а с личным звонком её не совместить. Всё состояние меняет один поток.
 */
class Rooms internal constructor(
    private val myId: String, private val api: QuazarApi, private val stars: Stars,
    private val call: StateFlow<Call?>, private val lines: RoomLines?, parent: CoroutineScope,
    private val save: (name: String, value: () -> String) -> Unit, private val load: suspend (name: String) -> String?,
) {
    private val turn = Dispatchers.Default.limitedParallelism(1)
    private val scope = CoroutineScope(parent.coroutineContext + turn)
    private val _now = MutableStateFlow<Stay?>(null)
    val now: StateFlow<Stay?> = _now
    private val _voices = MutableStateFlow<Map<String, Float>>(emptyMap())
    /** Кто как громко говорит, 0…1. */
    val voices: StateFlow<Map<String, Float>> = _voices
    private val _open = MutableStateFlow<Set<String>?>(null)
    /** У кого из остальных включён микрофон; null — ещё не знаем. */
    val open: StateFlow<Set<String>?> = _open
    private val _people = MutableStateFlow<Map<String, String>>(emptyMap())
    /** Остальные в Комнате и их имена — для тех, кто вошёл по ссылке учителя: участникам состав присылает сервер. */
    val people: StateFlow<Map<String, String>> = _people
    private val _pictures = MutableStateFlow<Set<Picture>>(emptySet())
    /** Чьи камеры и экраны сейчас можно смотреть. */
    val pictures: StateFlow<Set<Picture>> = _pictures
    private val _volumes = MutableStateFlow<Map<String, Float>>(emptyMap())
    /** Кого мы слышим тише или громче обычного, 0…LOUDEST. Помнит этот телефон, для всех Комнат сразу. */
    val volumes: StateFlow<Map<String, Float>> = _volumes
    private val _called = MutableStateFlow<Set<String>>(emptySet())
    /** Кого позвали сюда, а приглашение ещё живо. */
    val called: StateFlow<Set<String>> = _called
    private val _notice = MutableStateFlow<String?>(null)
    /** Что случилось, словами для человека; показали — noted(). */
    val notice: StateFlow<String?> = _notice
    private val _raised = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    /** Кто-то в нашей Комнате (или мы) только что поднял руку: пора дать сигнал. */
    val raised: SharedFlow<Unit> = _raised
    private val _doors = MutableStateFlow<List<OpenDoor>>(emptyList())
    val doors: StateFlow<List<OpenDoor>> = _doors
    private val _knock = MutableStateFlow<MyKnock?>(null)
    val knock: StateFlow<MyKnock?> = _knock
    private val _visitors = MutableStateFlow<List<Visitor>>(emptyList())
    val visitors: StateFlow<List<Visitor>> = _visitors

    /** «Совместный просмотр» этой Комнаты. */
    val watch = WatchTogether(api)
    private val _board = MutableStateFlow<RoomBoard?>(null)
    /** Доска Комнаты, в которой мы сейчас; у ученика «Путеводной» она своя — Visits.board. */
    val board: StateFlow<RoomBoard?> = _board

    private var live: Live? = null
    private var patience: Job? = null

    private inner class Live(val pass: RoomPass? = null) : RoomEvents {
        val scope = CoroutineScope(this@Rooms.scope.coroutineContext + Job(this@Rooms.scope.coroutineContext.job))
        /** Дела для связи: строго по очереди. */
        val tasks = Channel<suspend (RoomLine) -> Unit>(Channel.UNLIMITED)
        /** Включение камеры ждёт сервера: микрофон из-за него задерживать нельзя, поэтому очередь своя. */
        val filming = Channel<suspend (RoomLine) -> Unit>(Channel.UNLIMITED)
        /** Экран Комнаты не виден: камеру на это время выключаем. */
        var hidden = false
        /** Камера и правда снимает. */
        var films = false
        private fun mine(block: () -> Unit) { this@Rooms.scope.launch { if (live === this@Live) block() } }
        override fun lost() = mine { _now.update { it?.copy(phase = StayPhase.Lost) } }
        override fun back() = mine { _now.update { it?.copy(phase = StayPhase.Inside) } }
        override fun ended(why: RoomEnd) = mine { val stay = _now.value; out(why); if (stay != null) _notice.value = if (stay.guest != null) guestWords(why) else words(why, stay.work) }
        // Микрофон вернули — включает его сам человек.
        override fun allowed(speak: Boolean) = mine { _now.update { it?.copy(silenced = !speak && !it.listenOnly, muted = it.muted || !speak && !it.listenOnly) }; voice(this) }
        override fun dark(why: String?) = mine {
            val stay = _now.value ?: return@mine
            if (stay.camera && (why != null || !stay.listenOnly)) _notice.value = why ?: "Модератор выключил вашу камеру"
            _now.value = stay.copy(camera = false)
            film(this)
        }
        override fun voiceless() = mine { _now.update { it?.copy(trouble = NO_MICROPHONE, muted = true) } }
    }

    init {
        // Начали или приняли личный звонок — из Комнаты выходим.
        scope.launch { call.map { it?.ours == true }.distinctUntilChanged().collect { if (it) out() } }
    }

    internal suspend fun start() {
        val saved = load(VOLUMES)?.let { runCatching { QuazarJson.decodeFromString<Map<String, Float>>(it) }.getOrNull() } ?: return
        _volumes.compareAndSet(emptyMap(), saved)
    }

    /** Идёт или начинается личный звонок: с Комнатой его не совместить. */
    val calling get() = call.value?.let { it.ours || it.phase == CallPhase.Incoming } == true

    // --- что делает человек ---

    /** speak — микрофон разрешён; без него входим слушать. */
    fun enter(starId: String, channelId: String, speak: Boolean = true) { scope.launch { begin(starId, channelId, speak, null) } }

    /** Ученик «Путеводной»: Комнату ему открыл учитель, а о Звезде он ничего не знает. */
    internal fun visit(pass: RoomPass, starId: String, channelId: String, speak: Boolean) { scope.launch { begin(starId, channelId, speak, pass) } }

    private fun begin(starId: String, channelId: String, speak: Boolean, pass: RoomPass?) {
        if (lines == null) return
        if (_now.value?.channelId == channelId) return
        if (calling) { _notice.value = "Сначала завершите звонок"; pass?.failed(); return }
        // Учитель позвал ученика из одной Комнаты в другую — это та же встреча, прощаться не нужно.
        if (live?.pass != null && live?.pass?.guest?.code == pass?.guest?.code) close() else out()
        _doors.update { all -> all.filterNot { it.channelId == channelId } }
        if (_knock.value?.channelId == channelId) settle()
        val ours = Live(pass)
        live = ours
        if (pass != null) {
            _now.value = Stay(starId, channelId, "Ваша Комната", guest = pass.guest, muted = !speak, trouble = if (speak) null else NOT_ALLOWED)
            ours.scope.launch { settle(ours, starId, channelId) }
            return
        }
        val room = stars.stars.value[starId]?.rooms?.firstOrNull { it.id == channelId }
        _now.value = Stay(starId, channelId, room?.name.orEmpty(), stars.isWork(starId), listenOnly = room?.listenOnly == true, muted = !speak || room?.listenOnly == true, trouble = if (speak) null else NOT_ALLOWED)
        _board.value = RoomBoard(MemberBoard(api, myId, starId, channelId), scope, turn)
        stars.watch(starId)
        ours.scope.launch { settle(ours, starId, channelId) }
    }

    private suspend fun settle(ours: Live, starId: String, channelId: String) {
        val line: RoomLine
        try {
            val ticket = ours.pass?.ticket() ?: api.joinRoom(starId, channelId)
            line = lines!!.open(ours)
            // Вышли, пока соединялись: оставлять связь открытой нельзя.
            ours.scope.coroutineContext.job.invokeOnCompletion { line.close() }
            line.connect(ticket)
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            if (live !== ours) return
            val work = _now.value?.work != false
            close()
            ours.pass?.failed()
            _notice.value = (e as? ApiException)?.message ?: if (work) "Не удалось войти в Комнату. Попробуйте ещё раз" else "Не удалось отправиться на Планету. Попробуйте ещё раз"
            return
        }
        _now.update { it?.copy(phase = StayPhase.Inside) }
        ours.scope.launch { line.voices.collect { _voices.value = it } }
        ours.scope.launch { line.open.collect { _open.value = it } }
        ours.scope.launch { line.people.collect { _people.value = it } }
        ours.scope.launch { line.pictures.collect { _pictures.value = it } }
        ours.scope.launch { _volumes.collect { levels -> ours.tasks.trySend { it.volumes(levels) } } }
        ours.scope.launch { for (task in ours.filming) task(line) }
        val pass = ours.pass
        if (pass != null) {
            ours.scope.launch { tell(pass) }
            ours.scope.launch { lowerHand(pass.guest.id) }
        } else {
            ours.scope.launch {
                stars.stars.collect { all ->
                    val room = all[starId]?.rooms?.firstOrNull { it.id == channelId } ?: return@collect
                    val before = _now.value?.listenOnly
                    _now.update { it?.copy(name = room.name, work = stars.isWork(starId), listenOnly = room.listenOnly, silenced = it.silenced && !room.listenOnly, muted = it.muted || room.listenOnly, camera = it.camera && !room.listenOnly) }
                    if (before != room.listenOnly) { voice(ours); film(ours) }
                }
            }
            ours.scope.launch { watch.follow(starId, channelId) }
            ours.scope.launch { tell(starId, channelId) }
            ours.scope.launch { tellHand(starId, channelId) }
            ours.scope.launch { hands(starId, channelId) }
            ours.scope.launch { lowerHand(myId) }
        }
        voice(ours)
        hush(ours)
        for (task in ours.tasks) try { task(line) } catch (e: CancellationException) { throw e } catch (_: Exception) { ours.voiceless() }
    }

    /**
     * Выключенные микрофон и звук видят и те, кто не в Комнате, а сервер узнаёт о них только от нас.
     * Говорим, когда он показывает о нас не то, что есть: и после входа, и если он перезапускался.
     */
    private suspend fun tell(starId: String, channelId: String) = combine(_now, stars.stars) { stay, all ->
        val seen = all[starId]?.voice?.get(channelId)?.firstOrNull { it.userId == myId }
        if (stay?.phase != StayPhase.Inside || seen?.micOff == null) return@combine null
        Pair(!stay.listenOnly && !stay.speaks, stay.deaf).takeIf { it != (seen.micOff to seen.soundOff) }
    }.collectLatest { news ->
        val (micOff, soundOff) = news ?: return@collectLatest
        // Кнопкой щёлкают туда-сюда, а узнаёт вся Звезда: ждём, пока успокоится.
        delay(SETTLE_MS)
        try { api.shareQuiet(starId, channelId, micOff, soundOff) } catch (_: ApiException) {}
    }

    /** Ученику сервер о нём самом не сообщает: говорим о каждой перемене, а не дошло — ещё раз. */
    private suspend fun tell(pass: RoomPass) = _now.map { it?.takeIf { s -> s.phase == StayPhase.Inside }?.let { s -> Triple(!s.speaks, s.deaf, s.hand) } }.distinctUntilChanged().collectLatest { news ->
        val (micOff, soundOff, up) = news ?: return@collectLatest
        delay(SETTLE_MS)
        while (true) {
            try { pass.quiet(micOff, soundOff); pass.hand(up); break } catch (_: ApiException) {}
            delay(HAND_RETRY_MS)
        }
    }

    /** Поднята ли наша рука, решаем мы, а сервер рассылает остальным. Знает не то — говорим снова. */
    private suspend fun tellHand(starId: String, channelId: String) = combine(_now, stars.stars) { stay, all ->
        val seen = all[starId]?.voice?.get(channelId)?.firstOrNull { it.userId == myId }?.hand
        stay?.hand?.takeIf { stay.phase == StayPhase.Inside && seen != null && seen != it }
    }.distinctUntilChanged().collectLatest { up ->
        // Ответ придёт рассылкой, и ждать перестанем; не дошло — повторяем.
        while (up != null) { try { api.raiseHand(starId, channelId, up) } catch (_: ApiException) {}; delay(HAND_RETRY_MS) }
    }

    /** О руках, поднятых до нас, не сигналим. */
    private suspend fun hands(starId: String, channelId: String) {
        var before: Set<String>? = null
        stars.stars.collect { all ->
            val now = all[starId]?.voice?.get(channelId)?.filter { it.hand == true && it.userId != myId }?.mapTo(HashSet()) { it.userId } ?: return@collect
            if (before?.containsAll(now) == false && _now.value?.deaf == false) _raised.tryEmit(Unit)
            before = now
        }
    }

    /** Заговорили и говорим — слово уже дали. Короткие паузы речь не прерывают. */
    private suspend fun lowerHand(me: String) {
        var since: TimeMark? = null
        combine(_now, _voices) { stay, voices -> (stay?.hand == true) to (stay?.speaks == true && (voices[me] ?: 0f) > SPEAKS) }.distinctUntilChanged().collectLatest { (up, speaks) ->
            if (up && speaks) {
                val start = since ?: TimeSource.Monotonic.markNow().also { since = it }
                delay(LONG_TALK_MS.milliseconds - start.elapsedNow())
                _now.update { it?.copy(hand = false) }
            } else if (up) delay(TALK_GAP_MS)
            since = null
        }
    }

    fun hand(up: Boolean) { scope.launch {
        val stay = _now.value ?: return@launch
        if (stay.hand == up || up && stay.phase != StayPhase.Inside) return@launch
        _now.value = stay.copy(hand = up)
        if (up) _raised.tryEmit(Unit)
    } }

    fun leave() { scope.launch { out() } }

    /** Микрофон уже разрешён. */
    fun mute(on: Boolean) { scope.launch {
        val ours = live ?: return@launch
        val stay = _now.value ?: return@launch
        if (!on && (stay.silenced || stay.listenOnly)) return@launch
        // Включить микрофон — значит снова и слышать.
        _now.value = if (on) stay.copy(muted = true) else stay.copy(muted = false, deaf = false, trouble = null)
        voice(ours)
    } }

    fun deaf(on: Boolean) { scope.launch { _now.update { it?.copy(deaf = on) }; live?.let(::voice) } }

    /** Камера уже разрешена. */
    fun camera(on: Boolean) { scope.launch {
        val ours = live ?: return@launch
        if (on && _now.value?.listenOnly == true) return@launch
        _now.update { it?.copy(camera = on) }
        film(ours)
    } }

    fun flip() { scope.launch { live?.filming?.trySend { it.flip() } } }

    /**
     * Место для показа своего экрана раздаёт сервер: на Планете показывает один, в рабочей Комнате — двое.
     * Занято — исключение со словами для человека. Закончили показ — место отдаём.
     */
    suspend fun screen(on: Boolean): Unit = scope.async {
        val stay = _now.value ?: if (on) error("Экран показывают в Комнате. Сначала войдите в неё") else return@async
        val pass = live?.pass
        if (pass != null) pass.screen(on) else if (on) api.startScreen(stay.starId, stay.channelId) else api.stopScreen(stay.starId, stay.channelId)
    }.await()

    /** Экран Комнаты скрыли или показали снова. */
    fun hidden(on: Boolean) { scope.launch {
        val ours = live ?: return@launch
        if (ours.hidden == on) return@launch
        ours.hidden = on
        film(ours)
    } }

    /** Привести камеру к тому, чего хотят сейчас: пока очередь шла, могли передумать. */
    private suspend fun seat(ours: Live, stay: Stay, on: Boolean) {
        val pass = ours.pass
        if (pass != null) pass.camera(on) else if (on) api.startCamera(stay.starId, stay.channelId) else api.stopCamera(stay.starId, stay.channelId)
    }

    private fun film(ours: Live) { ours.filming.trySend { line ->
        val stay = _now.value ?: return@trySend
        val on = stay.camera && !ours.hidden
        if (on == ours.films) return@trySend
        try {
            line.camera(on) { seat(ours, stay, on) }
            ours.films = on
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            // Не выключилась у сервера — у нас она всё равно погасла.
            ours.films = false
            if (!on) return@trySend
            _now.update { it?.copy(camera = false) }
            _notice.value = (e as? ApiException)?.message ?: "Не удалось включить камеру. Попробуйте ещё раз"
            try { line.camera(false) { seat(ours, stay, false) } } catch (e: CancellationException) { throw e } catch (_: Exception) {}
        }
    } }

    private fun voice(ours: Live) { ours.tasks.trySend { line -> val stay = _now.value; line.deaf(stay?.deaf == true); if (stay != null) line.microphone(stay.speaks) } }

    private fun hush(ours: Live) { ours.scope.launch {
        val people = try { api.blocks().filter { it.full || it.rooms }.mapTo(HashSet()) { it.user.id } } catch (_: ApiException) { return@launch }
        ours.tasks.trySend { it.hush(people) }
    } }

    /** Слышно только нам. 1 — как есть. */
    fun volume(userId: String, level: Float) {
        _volumes.update { if (level == 1f) it - userId else it + (userId to level.coerceIn(0f, LOUDEST)) }
        save(VOLUMES) { QuazarJson.encodeToString(_volumes.value) }
    }

    // --- остальные в нашей Комнате; можно ли, решает сервер ---

    /** Позвать участника Звезды: ему придёт приглашение, и войдёт он без стука. */
    fun callIn(userId: String) = here { star, room ->
        _called.update { it + userId }
        try { api.callIn(star, room, userId) } catch (e: ApiException) { _called.update { it - userId }; throw e }
        live?.scope?.launch { delay(CALLED_MS); _called.update { it - userId } }
    }
    /** Выключить микрофон или вернуть право его включить. */
    fun silence(userId: String, on: Boolean) = here { star, room -> api.silence(star, room, userId, on) }
    fun unfilm(userId: String, on: Boolean) = here { star, room -> api.blockCamera(star, room, userId, on) }
    fun stopScreen(userId: String) = here { star, room -> api.stopScreenOf(star, room, userId) }
    fun expel(userId: String) = here { star, room -> api.removeFromRoom(star, room, userId) }
    /** Уступить звание главного. */
    fun crown(userId: String) = here { star, room -> api.makeHost(star, room, userId) }

    private fun here(act: suspend (starId: String, channelId: String) -> Unit) { scope.launch {
        val stay = _now.value ?: return@launch
        try { act(stay.starId, stay.channelId) } catch (e: ApiException) { _notice.value = e.message }
    } }

    fun noted() { _notice.value = null }

    /** Выйти; why — null, если сами. */
    private fun out(why: RoomEnd? = null) { val pass = live?.pass; close(); pass?.left(why) }

    private fun close() {
        live?.scope?.cancel()
        live = null
        _now.value = null
        _voices.value = emptyMap()
        _open.value = null
        _people.value = emptyMap()
        _pictures.value = emptySet()
        _called.value = emptySet()
        watch.clear()
        _board.value = null
        stars.watch(null)
    }

    internal suspend fun quit(): Unit = withContext(turn) { close() }

    // --- двери ---

    /** Постучаться в закрытую Комнату. Ответ придёт событием. */
    fun knock(starId: String, channelId: String) { scope.launch {
        if (_knock.value?.channelId == channelId) return@launch
        _knock.value?.let { old -> settle(); launch { runCatching { api.cancelKnock(old.starId, old.id) } } }
        val room = stars.stars.value[starId]?.rooms?.firstOrNull { it.id == channelId }?.name.orEmpty()
        try {
            val sent = api.knock(starId, channelId)
            val mine = MyKnock(sent.id, starId, channelId, room, sent.status == "waiting")
            _knock.value = mine
            patience?.cancel()
            if (!mine.waiting) patience = launch {
                delay(KNOCK_MS)
                if (_knock.value == mine) { _knock.value = null; _notice.value = "Никто не ответил на стук в «$room». Попробуйте позже" }
            }
        } catch (e: ApiException) { _notice.value = e.message }
    } }

    fun cancelKnock() { scope.launch { val mine = _knock.value ?: return@launch; settle(); try { api.cancelKnock(mine.starId, mine.id) } catch (_: ApiException) {} } }

    fun answer(visitor: Visitor, reply: KnockReply) { scope.launch {
        try {
            api.answerKnock(visitor.starId, visitor.knockId, reply.word)
            if (reply == KnockReply.Wait) _visitors.update { all -> all.map { if (it.knockId == visitor.knockId) it.copy(waiting = true, until = later(WAITING_S)) else it } }
            else gone(visitor.knockId)
        } catch (e: ApiException) { _notice.value = e.message; if (e.status == 404) gone(visitor.knockId) }
    } }

    fun dismiss(door: OpenDoor) { _doors.update { it - door } }

    private fun settle() { patience?.cancel(); patience = null; _knock.value = null }
    private fun gone(knockId: String) = _visitors.update { all -> all.filterNot { it.knockId == knockId } }
    private fun later(seconds: Long) = Clock.System.now() + seconds.seconds

    private fun open(door: OpenDoor) {
        _doors.update { all -> all.filterNot { it.channelId == door.channelId } + door }
        scope.launch { delay(door.until - Clock.System.now()); _doors.update { it - door } }
    }

    /** Соединение вернулось: стуки и ответы могли пройти мимо. */
    internal suspend fun refresh(): Unit = withContext(turn) {
        val wanted = setOfNotNull(stars.current, _now.value?.takeIf { it.guest == null }?.starId)
        try {
            val all = wanted.flatMap { api.knocks(it) }
            _visitors.value = all.mapNotNull(::visitor)
            val mine = _knock.value
            if (mine != null && mine.starId in wanted && all.none { knockOf(it)?.id == mine.id }) settle()
        } catch (_: ApiException) {}
        live?.let(::hush)
        watch.refresh()
    }

    private fun knockOf(e: JsonObject): Knock? = (e["knock"] as? JsonObject)?.let { runCatching { QuazarJson.decodeFromJsonElement<Knock>(it) }.getOrNull() }

    private fun visitor(e: JsonObject): Visitor? {
        val knock = knockOf(e)?.takeIf { it.userId != myId } ?: return null
        return Visitor(knock.id, e.string("star_id") ?: return null, knock.channelId, knock.userId, e.string("user_name") ?: "Участник", e.string("room_name").orEmpty(), knock.status == "waiting", later(e.seconds()))
    }

    // --- события сервера ---

    internal fun onEvent(type: String, e: JsonObject) { scope.launch { handle(type, e) } }

    private fun handle(type: String, e: JsonObject) {
        val starId = e.string("star_id")
        val channelId = e.string("channel_id")
        val room = e.string("room_name").orEmpty()
        val star = e.string("star_name").orEmpty()
        when (type) {
            "blocks_changed" -> live?.let(::hush)
            "room_activity_state" -> runCatching { QuazarJson.decodeFromJsonElement<Watching>(e) }.onSuccess { watch.take(it) }
            "room_board_item", "room_board_reset" -> {
                val board = _board.value?.takeIf { channelId == _now.value?.channelId } ?: return
                val revision = (e["revision"] as? JsonPrimitive)?.intOrNull ?: return
                if (type == "room_board_reset") return board.cleared(revision)
                val item = e["item"]?.takeIf { it !is JsonNull }?.let { runCatching { QuazarJson.decodeFromJsonElement<BoardItem>(it) }.getOrNull() ?: return }
                board.arrived(e.string("item_id") ?: return, item, revision)
            }
            "planet_invite" -> open(OpenDoor(starId ?: return, channelId ?: return, room, star, DoorKind.Invited, e.string("from_name"), later(e.seconds())))
            "planet_knock" -> visitor(e)?.let { new ->
                _visitors.update { all -> all.filterNot { it.knockId == new.knockId } + new }
                scope.launch { delay(new.until - Clock.System.now()); _visitors.update { it - new } }
            }
            "planet_knock_closed" -> gone(e.string("knock_id") ?: return)
            "planet_knock_answer" -> {
                val mine = _knock.value
                if (mine != null && mine.id != e.string("knock_id")) return
                val door = OpenDoor(starId ?: return, channelId ?: return, room, star, DoorKind.Admitted, until = later(ADMITTED_S))
                when (e.string("action")) {
                    "admit" -> { settle(); open(door) }
                    "free" -> { settle(); open(door.copy(kind = DoorKind.Free)) }
                    "wait" -> {
                        patience?.cancel()
                        _knock.update { it?.copy(waiting = true) }
                        e.string("lobby_channel_id")?.let { open(door.copy(channelId = it, kind = DoorKind.Lobby)) }
                    }
                    "deny" -> { settle(); _notice.value = if (stars.isWork(starId)) "Вам не разрешили войти в Комнату" else "Вам не разрешили отправиться на Планету" }
                }
            }
        }
    }

    private fun JsonObject.seconds() = (get("expires_in") as? JsonPrimitive)?.longOrNull ?: 120L

    private fun words(why: RoomEnd, work: Boolean) = when (why) {
        RoomEnd.Removed -> if (work) "Вас вывели из Комнаты" else "Вас вывели с Планеты"
        RoomEnd.Closed -> if (work) "Комнату закрыли" else "Планету закрыли"
        RoomEnd.OtherDevice -> if (work) "Вы вошли в Комнату с другого устройства" else "Вы отправились на Планету с другого устройства"
        RoomEnd.Broken -> if (work) "Связь с Комнатой прервалась" else "Связь с Планетой прервалась"
    }

    private fun guestWords(why: RoomEnd) = if (why == RoomEnd.Broken) "Связь прервалась, возвращаемся…" else "Встреча закончилась"

    companion object {
        /** Громче не делаем: голос захрипит. Как на сайте. */
        const val LOUDEST = 2f
        /** Громче этого — говорит, 0…1. */
        const val SPEAKS = 0.06f
        /** Как на сайте (web/src/voice/longTalk.ts). */
        const val LONG_TALK_MS = 5_000L
        private const val TALK_GAP_MS = 1_500L
        private const val HAND_RETRY_MS = 3_000L
        private const val VOLUMES = "room-volumes"
        private const val SETTLE_MS = 400L
        /** Приглашение живёт пять минут (backend/app/core/doors.py). */
        private const val CALLED_MS = 300_000L
        /** Стук живёт две минуты (backend/app/core/doors.py). */
        private const val KNOCK_MS = 120_000L
        private const val WAITING_S = 3_600L
        private const val ADMITTED_S = 120L
        private const val NO_MICROPHONE = "Микрофон не включился: возможно, он занят. Вас не слышно"
        private const val NOT_ALLOWED = "Микрофон не разрешён, вы только слушаете"
    }
}

/** Войдём ли мы без стука (backend/app/api/doors.py, enters_freely). Решает всё равно сервер. */
fun Star.opens(room: Planet, myId: String): Boolean {
    if (room.isLobby || room.id in passes || people(room).any { it.userId == myId }) return true
    val admits = "admit" in permissions
    return when (room.access) {
        "personal" -> room.cabinetOwnerId == myId
        "gathering" -> admits || myId in room.gatheringMembers.orEmpty() || myId in room.gatheringAdmins.orEmpty()
        "invite" -> admits || people(room).isEmpty()
        else -> true
    }
}

/** Впускаем ли мы сюда и можно ли звать (backend/app/api/doors.py, can_answer); в открытую зовёт кто угодно. */
fun Star.callsInto(room: Planet, myId: String): Boolean = when {
    // В «Путеводной» учитель один, а учеников зовёт Очередь.
    myRole == "visitor" || isGuide -> false
    room.isLobby -> true
    room.access == "personal" -> room.cabinetOwnerId == myId || isAdmin
    room.access == "gathering" -> "admit" in permissions || myId in room.gatheringAdmins.orEmpty()
    room.access == "invite" -> "admit" in permissions || hosts(room, myId)
    else -> true
}

/** Главный: первый, кто вошёл в Комнату «По приглашениям». */
fun Star.hosts(room: Planet, userId: String) = room.access == "invite" && people(room).any { it.host && it.userId == userId }

/** Выключать микрофон и камеру, выводить (backend/app/api/voice.py, _moderation_target): тех, кто ниже нас, а гостей по ссылке — ещё и главный. */
fun Star.moderates(room: Planet, who: Occupant, myId: String): Boolean {
    val may = "voice_moderate" in permissions
    val role = members.firstOrNull { it.user.id == who.userId }?.role
    return who.userId != myId && !who.hidden && if (who.isGuest) may || hosts(room, myId) else may && role != null && rank(myRole) > rank(role)
}

/** Остановить чужой показ экрана может модератор и старше, а у гостя по ссылке — тот же, кто выключает ему микрофон. */
fun Star.stopsScreen(room: Planet, who: Occupant, myId: String): Boolean {
    if (who.isGuest) return moderates(room, who, myId)
    val role = members.firstOrNull { it.user.id == who.userId }?.role ?: return false
    return isStaff && rank(myRole) > rank(role)
}

private fun rank(role: String) = listOf("visitor", "member", "moderator", "admin", "owner").indexOf(role)

fun Star.isFull(room: Planet, myId: String): Boolean = people(room).let { inside -> room.capacity != null && inside.size >= room.capacity && inside.none { it.userId == myId } }
