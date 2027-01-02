package ru.quazarmsg.core.guide

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.QuazarApi
import ru.quazarmsg.core.api.QuazarJson
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.chat.OutboxItem
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.room.RoomEnd
import ru.quazarmsg.core.room.RoomGuest
import ru.quazarmsg.core.room.RoomPass
import ru.quazarmsg.core.room.Rooms
import ru.quazarmsg.core.star.StarFeed
import ru.quazarmsg.core.star.StarFile
import ru.quazarmsg.core.star.StarMessage
import ru.quazarmsg.core.star.StarReply
import kotlin.random.Random
import kotlin.time.Clock
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant
import kotlin.time.TimeSource

/** К кому ведёт ссылка. */
@Serializable
data class VisitInfo(
    @SerialName("star_name") val starName: String, @SerialName("teacher_name") val teacher: String, @SerialName("star_id") val starId: String,
    /** Сервер узнал нас по аккаунту: «Вы Соня?» */
    @SerialName("known_as") val knownAs: String? = null,
)

/** Кто приходит с этого телефона. secret — ключ устройства: по нему сервер узнаёт человека. */
@Serializable
data class VisitProfile(val identity: String, val secret: String, val name: String = "")

@Serializable
data class VisitRoom(
    @SerialName("channel_id") val channelId: String,
    /** С кем эта Комната, кроме учителя; пусто — только мы вдвоём. */
    val others: List<String> = emptyList(),
    @SerialName("starts_at") val startsAt: String? = null, @SerialName("ends_at") val endsAt: String? = null,
)

@Serializable
data class VisitState(
    @SerialName("star_name") val starName: String, @SerialName("teacher_name") val teacher: String,
    /** Учитель знает это устройство; нет — видно только ожидание. */
    val approved: Boolean = false,
    val name: String = "", val rooms: List<VisitRoom> = emptyList(),
    /** idle, waiting, admitted, inside, refused. */
    val status: String = "idle",
    @SerialName("channel_id") val channelId: String? = null,
    /** Учитель сейчас на другой встрече. */
    val busy: Boolean = false,
) {
    val waiting get() = status == "waiting"
    val refused get() = status == "refused"
}

/** Учитель, к которому ходим: помним, чтобы ссылку не искать. */
@Serializable
data class SavedVisit(
    val code: String, val starId: String, val starName: String, val teacher: String, val profiles: List<VisitProfile> = emptyList(),
    /** Комната → время последнего прочитанного сообщения. */
    val seen: Map<String, String> = emptyMap(),
)

/** Экран ученика: одна ссылка. */
data class Visit(
    val code: String,
    /** null — ссылку ещё не открыли. */
    val info: VisitInfo? = null,
    val profiles: List<VisitProfile> = emptyList(),
    /** Кто мы сейчас; null — ещё не сказали. */
    val me: VisitProfile? = null,
    val state: VisitState? = null,
    /** Выбранная Комната, если их несколько. */
    val picked: String? = null,
    /** Ссылка не открылась, словами для человека; dead — и не откроется. */
    val trouble: String? = null,
    val dead: Boolean = false,
    /** Непрочитанное в чате Комнаты. */
    val unread: Int = 0,
) {
    val room: VisitRoom? get() = state?.rooms?.let { all -> all.firstOrNull { state.status == "inside" && it.channelId == state.channelId } ?: all.firstOrNull { it.channelId == picked } ?: all.firstOrNull() }
    /** Кого можно узнать без имени: ключи этого телефона, а если их нет — кого вспомнил сервер. */
    val familiar: List<String> get() = (profiles.map { it.name } + listOfNotNull(info?.knownAs)).distinct()
}

@Serializable internal data class VisitQuote(val author: String = "", val text: String = "")

@Serializable
internal data class VisitMessage(
    val id: String, val author: String = "", val mine: Boolean = false, val bot: Boolean = false, val text: String = "", val file: StarFile? = null,
    @SerialName("reply_to") val replyTo: VisitQuote? = null, @SerialName("created_at") val createdAt: String, @SerialName("edited_at") val editedAt: String? = null,
) {
    /** place — откуда брать файлы (Visits.place). Имена здесь вместо людей: кто есть кто, ученику сервер не говорит. */
    fun asStar(place: String, channelId: String, me: VisitProfile) = StarMessage(
        id, place, channelId, if (mine) User(me.identity, me.name) else person(author), text, if (file != null) "file" else if (bot) "bot" else "text",
        // Обложку видео ученику сервер не отдаёт.
        file?.copy(video = file.video?.copy(thumb = false)), createdAt = createdAt, editedAt = editedAt, replyTo = replyTo?.let { StarReply("", person(it.author), it.text) },
    )
    private fun person(name: String) = User("by:$name", name)
}

@Serializable internal data class VisitPage(val messages: List<VisitMessage> = emptyList(), val more: Boolean = false)
@Serializable internal data class VisitUpload(val file: StarFile, val key: String = "")

/**
 * «Путеводная» глазами ученика: ссылка одна на всех, участником Звезды он не становится и событий от сервера не получает,
 * поэтому, пока экран открыт или идёт встреча, спрашиваем сами. То же, что web/src/pages/PersonPage.tsx.
 */
class Visits internal constructor(
    private val api: QuazarApi, private val rooms: Rooms, parent: CoroutineScope,
    private val save: (name: String, value: () -> String) -> Unit, private val load: suspend (name: String) -> String?,
) {
    private val turn = Dispatchers.Default.limitedParallelism(1)
    private val scope = CoroutineScope(parent.coroutineContext + turn)
    private val _saved = MutableStateFlow<List<SavedVisit>>(emptyList())
    /** К каким учителям ходим; последний — первым. */
    val saved: StateFlow<List<SavedVisit>> = _saved
    private val _all = MutableStateFlow<Map<String, Visit>>(emptyMap())
    /** Код ссылки → что на экране. */
    val all: StateFlow<Map<String, Visit>> = _all
    private val _admitted = MutableStateFlow<String?>(null)
    /** Учитель впустил нас по этой ссылке: пора спросить микрофон и позвать join. */
    val admitted: StateFlow<String?> = _admitted
    private val _pending = MutableStateFlow<List<OutboxItem>>(emptyList())
    val pending: StateFlow<List<OutboxItem>> = _pending
    private val feeds = MutableStateFlow<Map<String, MutableStateFlow<StarFeed>>>(emptyMap())

    /** Просились войти и сами не вышли: пропало место в Очереди или связь — просимся снова без вопросов. */
    private val wants = HashSet<String>()
    /** Экранов, которые смотрят на ссылку. */
    private val watched = HashMap<String, Int>()
    private var joining: String? = null
    /** Встречу закончил учитель. Если он тут же впустил в другую Комнату — идём следом. */
    private var ended: Pair<String, TimeSource.Monotonic.ValueTimeMark>? = null
    /** Встреча только что прервалась: ещё немного спрашиваем, даже если экрана ссылки не видно. */
    private val after = MutableStateFlow<String?>(null)
    private var calming: Job? = null
    private var reading: String? = null

    internal suspend fun start() {
        val old = load(NAME)?.let { runCatching { QuazarJson.decodeFromString<List<SavedVisit>>(it) }.getOrNull() }
        if (old != null) _saved.compareAndSet(emptyList(), old)
        scope.launch {
            combine(rooms.now, after) { stay, later -> stay?.guest?.code ?: later }.distinctUntilChanged().collectLatest { code ->
                while (code != null) { delay(POLL_MS); if ((watched[code] ?: 0) == 0) tick(code) }
            }
        }
    }

    fun visit(code: String): Visit = _all.value[code] ?: Visit(code)
    private fun change(code: String, edit: (Visit) -> Visit) = _all.update { it + (code to edit(it[code] ?: Visit(code))) }

    // --- пока экран виден ---

    /** Экран ссылки или её чат перед глазами. */
    suspend fun follow(code: String): Unit = withContext(turn) {
        watched[code] = (watched[code] ?: 0) + 1
        try { while (true) { tick(code); delay(POLL_MS) } } finally { watched[code] = (watched[code] ?: 1) - 1 }
    }

    private var ticks = 0
    private suspend fun tick(code: String) {
        if (visit(code).info == null) try { meet(code) } catch (e: ApiException) {
            change(code) { it.copy(trouble = e.message, dead = e.status == 404) }
            return
        }
        poll(code)
        val now = visit(code)
        val room = now.room?.channelId ?: return
        val place = place(code, reading?.takeIf { it.startsWith("$code/") }?.substringAfter('/') ?: room)
        if (now.state?.approved == true && (reading != null || ticks++ % 2 == 0)) refreshChat(code, place.substringAfterLast('/'))
    }

    private suspend fun meet(code: String) {
        val info = api.visitInfo(code)
        // По Звезде, а не по коду: ссылку могут заменить.
        val known = _saved.value.firstOrNull { it.starId == info.starId }?.profiles.orEmpty()
        // Приходит кто-то один — не переспрашиваем: телефон свой, а «Я не Соня» — на экране.
        change(code) { it.copy(info = info, profiles = known, me = it.me ?: known.singleOrNull(), trouble = null, dead = false) }
    }

    private suspend fun poll(code: String) {
        val me = visit(code).me ?: return
        val asked = TimeSource.Monotonic.markNow()
        try {
            var next = api.visitState(code, me)
            if (visit(code).me != me) return
            if (next.status == "idle" && code in wants && joining == null) next = api.visitKnock(code, me, visit(code).picked)
            if (next.refused) wants -= code
            // Пока ответ шёл, встреча кончилась: он уже о прошлом.
            if (visit(code).me != me || ended?.let { it.first == code && it.second > asked } == true) return
            accept(code, me, next)
        } catch (e: ApiException) { if (e.status == 410 && visit(code).me == me) unknown(code, me) }
    }

    /** Устройство отвязали или человека убрали: ключ больше ничего не значит. */
    private suspend fun unknown(code: String, me: VisitProfile) {
        wants -= code
        remember(code) { list -> list.filterNot { it.identity == me.identity } }
        change(code) { it.copy(me = null, state = null, unread = 0) }
        forgetChats(code)
        if (rooms.now.value?.guest?.code == code) rooms.leave()
        try { meet(code) } catch (e: ApiException) { change(code) { it.copy(trouble = e.message, dead = e.status == 404) } }
    }

    private fun accept(code: String, me: VisitProfile, next: VisitState) {
        change(code) { it.copy(state = next, trouble = null) }
        // Учитель мог записать иначе, чем человек представился.
        if (next.name != me.name && next.name.isNotEmpty()) me.copy(name = next.name).let { mine -> change(code) { it.copy(me = mine) }; keep(code, mine) }
        val room = next.channelId?.takeIf { next.status == "admitted" }
        // Приглашение не дождалось нас: встреча уже кончилась.
        if (room == null) { _admitted.compareAndSet(code, null); return }
        val stay = rooms.now.value
        val here = stay?.guest?.code == code
        when {
            joining != null || here && stay.channelId == room -> {}
            // Уже говорим, а учитель позвал в другую Комнату: о микрофоне спрашивали.
            here -> join(code, stay.trouble == null)
            code in wants || ended?.let { it.first == code && it.second.elapsedNow() < FOLLOW } == true -> _admitted.value = code
        }
    }

    // --- кто пришёл ---

    private fun keep(code: String, mine: VisitProfile) = remember(code) { list -> (listOf(mine) + list.filterNot { it.identity == mine.identity }).take(MAX_PROFILES) }

    private fun remember(code: String, edit: (List<VisitProfile>) -> List<VisitProfile>) {
        val info = visit(code).info ?: return
        val old = _saved.value.firstOrNull { it.starId == info.starId }
        val profiles = edit(old?.profiles.orEmpty())
        change(code) { it.copy(profiles = profiles) }
        store(listOf(SavedVisit(code, info.starId, info.starName, info.teacher, profiles, old?.seen.orEmpty())) + _saved.value.filterNot { it.starId == info.starId })
    }

    private fun store(list: List<SavedVisit>) { _saved.value = list; save(NAME) { QuazarJson.encodeToString(_saved.value) } }

    /** Больше не показывать этого учителя. */
    fun forget(code: String) { scope.launch { store(_saved.value.filterNot { it.code == code }); _all.update { it - code } } }

    /** «Да, это я». */
    suspend fun choose(code: String, name: String) = withContext(turn) {
        val mine = visit(code).profiles.firstOrNull { it.name == name }
        // Ключа нет, но сервер узнал аккаунт: имя не спрашиваем.
        if (mine != null) use(code, mine) else use(code, api.visitOpen(code, "", false).copy(name = name))
    }

    /** Незнакомый представился и просится к учителю. other — «Это не я»: по аккаунту не узнавать. */
    suspend fun introduce(code: String, name: String, other: Boolean) = withContext(turn) {
        val clean = name.trim()
        val mine = api.visitOpen(code, clean, other).copy(name = clean)
        // Новое устройство само по себе ждать не умеет: сразу просимся к учителю.
        wants += code
        use(code, mine)
    }

    private suspend fun use(code: String, mine: VisitProfile) {
        keep(code, mine)
        change(code) { it.copy(me = mine, state = null) }
        poll(code)
    }

    /** «Я не Соня». */
    fun notMe(code: String) { scope.launch {
        val now = visit(code)
        wants -= code
        change(code) { it.copy(me = null, state = null, picked = null, unread = 0) }
        forgetChats(code)
        val me = now.me
        if (me != null && now.state?.waiting == true) try { api.visitLeave(code, me) } catch (_: ApiException) {}
    } }

    // --- вход ---

    fun pick(code: String, channelId: String) { scope.launch { change(code) { it.copy(picked = channelId) } } }

    /** «Войти»: сразу, если учитель нас ждёт, иначе — в Очередь. */
    suspend fun enter(code: String) = withContext(turn) {
        val now = visit(code)
        val me = now.me ?: return@withContext
        if (rooms.calling) throw ApiException(409, "Сначала завершите звонок")
        wants += code
        try { accept(code, me, api.visitKnock(code, me, now.room?.channelId)) } catch (e: Exception) { wants -= code; throw e }
    }

    /** «Не ждать». */
    suspend fun giveUp(code: String) = withContext(turn) {
        wants -= code
        api.visitLeave(code, visit(code).me ?: return@withContext)
        poll(code)
    }

    /** Ушли с экрана: из Очереди выходим сразу, а не когда сервер заметит. */
    fun away(code: String) { scope.launch {
        val now = visit(code)
        if (!wants.remove(code) && now.state?.waiting != true || rooms.now.value?.guest?.code == code || joining == code) return@launch
        try { api.visitLeave(code, now.me ?: return@launch) } catch (_: ApiException) {}
    } }

    /** Приглашение увидели и спрашиваем микрофон: дальше — join. */
    fun taken() { scope.launch { joining = _admitted.value; _admitted.value = null } }

    /** speak — микрофон разрешён. */
    fun join(code: String, speak: Boolean) { scope.launch {
        joining = null
        val now = visit(code)
        val me = now.me ?: return@launch
        val room = now.state?.channelId ?: return@launch
        ended = null
        wants += code
        after.value = null
        rooms.visit(Pass(code, me), now.info?.starId.orEmpty(), room, speak)
    } }

    private inner class Pass(private val code: String, private val me: VisitProfile) : RoomPass {
        override val guest = RoomGuest(code, me.identity, me.name)
        override suspend fun ticket() = api.visitJoin(code, me)
        override suspend fun camera(on: Boolean) = api.visitCamera(code, me, on)
        override suspend fun screen(on: Boolean) = api.visitScreen(code, me, on)
        override suspend fun quiet(micOff: Boolean, soundOff: Boolean) = api.visitQuiet(code, me, micOff, soundOff)
        override suspend fun hand(up: Boolean) = api.visitHand(code, me, up)
        override fun failed() { scope.launch { wants -= code } }
        override fun left(why: RoomEnd?) { scope.launch {
            wants -= code
            when (why) {
                RoomEnd.Removed, RoomEnd.Closed -> { ended = code to TimeSource.Monotonic.markNow(); calm(code, FOLLOW.inWholeMilliseconds) }
                RoomEnd.Broken -> { wants += code; calm(code, RETURN_MS) }
                // Вышли сами: «Войти» нажмём снова.
                null, RoomEnd.OtherDevice -> try { api.visitLeave(code, me) } catch (_: ApiException) {}
            }
            poll(code)
        } }
    }

    private fun calm(code: String, ms: Long) { calming?.cancel(); after.value = code; calming = scope.launch { delay(ms); if (after.value == code) after.value = null } }

    // --- чат и файлы: в любое время, не только на встрече ---

    fun feed(code: String, channelId: String): StateFlow<StarFeed> = flow(place(code, channelId))
    private fun flow(place: String): MutableStateFlow<StarFeed> {
        feeds.update { if (place in it) it else it + (place to MutableStateFlow(StarFeed(loading = true))) }
        return feeds.value.getValue(place)
    }

    /** Телефон взял другой человек: прежнюю переписку он видеть не должен и на миг. */
    private fun forgetChats(code: String) = feeds.value.forEach { (place, feed) -> if (place.startsWith("$PLACE$code/")) feed.value = StarFeed(loading = true) }

    /** Чат открыт: новое в нём сразу прочитано. */
    fun reads(code: String, channelId: String, on: Boolean) { scope.launch {
        val key = "$code/$channelId"
        if (on) { reading = key; refreshChat(code, channelId) } else if (reading == key) reading = null
    } }

    private suspend fun refreshChat(code: String, channelId: String) {
        val me = visit(code).me ?: return
        val feed = flow(place(code, channelId))
        val before = sent
        try {
            val page = api.visitChat(code, me, channelId, null)
            // Пока лента шла, мы отправляли: своё сообщение в ней или уже есть, и на экране их было бы два, или ещё нет, и оно бы пропало.
            if (visit(code).me != me || sending > 0 || sent != before) return
            val fresh = page.messages.map { it.asStar(place(code, channelId), channelId, me) }
            feed.update { shown ->
                val older = if (page.more && fresh.isNotEmpty()) shown.messages.filter { time(it.createdAt) < time(fresh.first().createdAt) } else emptyList()
                StarFeed(older + fresh, if (older.isEmpty()) !page.more else shown.complete)
            }
            see(code, channelId, feed.value.messages)
        } catch (e: ApiException) { feed.update { it.copy(loading = false, error = e.message) } }
    }

    private fun see(code: String, channelId: String, messages: List<StarMessage>) {
        val now = visit(code)
        val entry = _saved.value.firstOrNull { it.code == code } ?: return
        val last = messages.lastOrNull()?.createdAt
        if (reading == "$code/$channelId" && last != null && entry.seen[channelId] != last) store(_saved.value.map { if (it.code == code) it.copy(seen = it.seen + (channelId to last)) else it })
        val seen = _saved.value.first { it.code == code }.seen[channelId]?.let(::time) ?: Instant.DISTANT_PAST
        if (now.room?.channelId == channelId) change(code) { it.copy(unread = messages.count { m -> m.sender?.id != it.me?.identity && time(m.createdAt) > seen }) }
    }

    suspend fun loadOlder(code: String, channelId: String) = withContext(turn) {
        val me = visit(code).me ?: return@withContext
        val feed = flow(place(code, channelId))
        val first = feed.value.takeIf { !it.complete && !it.loading }?.messages?.firstOrNull() ?: return@withContext
        feed.update { it.copy(loading = true, error = null) }
        try {
            val page = api.visitChat(code, me, channelId, first.createdAt)
            feed.update { shown -> shown.copy(messages = page.messages.filter { m -> shown.messages.none { it.id == m.id } }.map { it.asStar(place(code, channelId), channelId, me) } + shown.messages, complete = !page.more, loading = false) }
        } catch (e: ApiException) { feed.update { it.copy(loading = false, error = e.message) } }
    }

    /** Неушедшее остаётся с причиной: сообщение могло дойти, повторить решает человек. */
    suspend fun send(code: String, channelId: String, text: String) = withContext(turn) {
        val body = text.trim()
        if (body.isEmpty()) return@withContext
        val item = OutboxItem(Random.nextLong().toString(16), channelId, body, Clock.System.now().toString())
        _pending.update { it + item }
        deliver(code, channelId, item)
    }

    suspend fun retry(code: String, channelId: String, clientId: String) = withContext(turn) {
        val item = _pending.value.firstOrNull { it.clientId == clientId && it.error != null }?.copy(error = null) ?: return@withContext
        _pending.update { list -> list.map { if (it.clientId == clientId) item else it } }
        deliver(code, channelId, item)
    }

    fun discard(clientId: String) = _pending.update { list -> list.filterNot { it.clientId == clientId } }

    private suspend fun deliver(code: String, channelId: String, item: OutboxItem) {
        fun failed(why: String) = _pending.update { list -> list.map { if (it.clientId == item.clientId) it.copy(error = why) else it } }
        try { add(code, channelId, item.text, null); discard(item.clientId) }
        catch (e: ApiException) { failed(e.message ?: "сервер не ответил") }
        catch (e: CancellationException) { failed("не дождались ответа сервера"); throw e }
    }

    /** Сообщений, на которые сервер ещё не ответил, и сколько ответов было всего. */
    private var sending = 0
    private var sent = 0

    private suspend fun add(code: String, channelId: String, text: String, file: VisitUpload?) {
        val me = visit(code).me ?: throw ApiException(410, "Откройте свою ссылку ещё раз")
        sending++
        val made = try { api.visitSend(code, me, channelId, text, file).asStar(place(code, channelId), channelId, me) } finally { sending--; sent++ }
        flow(place(code, channelId)).update { f -> if (f.messages.any { it.id == made.id }) f else f.copy(messages = f.messages + made) }
    }

    suspend fun sendFile(code: String, channelId: String, bytes: ByteArray, name: String, mime: String, caption: String = "") = withContext(turn) {
        val me = visit(code).me ?: throw ApiException(410, "Откройте свою ссылку ещё раз")
        add(code, channelId, caption.trim(), api.visitUpload(code, me, channelId, Payloads.fileName(name), mime, bytes))
    }

    /** place — visit/<код>/<Комната>, как у сообщений этой ленты. */
    internal suspend fun file(place: String, id: String): ByteArray {
        val (_, code, channelId) = place.split('/')
        return api.visitFile(code, visit(code).me ?: throw ApiException(410, "Откройте свою ссылку ещё раз"), channelId, id)
    }

    // --- доска ---

    private val boards = MutableStateFlow<Map<String, RoomBoard>>(emptyMap())
    /** Доска Комнаты; null — ещё не сказали, кто мы. У каждого человека этого телефона своя: чужую показать нельзя. */
    fun board(code: String, channelId: String): RoomBoard? {
        val me = visit(code).me ?: return null
        val key = "${me.identity}/${place(code, channelId)}"
        boards.update { if (key in it) it else it + (key to RoomBoard(PupilBoard(api, code, me, channelId), scope, turn)) }
        return boards.value.getValue(key)
    }

    /** Код, если это ссылка учителя на нашем сайте. */
    fun own(link: String): String? = if (link.startsWith("${api.server}/visit/")) code(link) else null

    private fun time(text: String): Instant = runCatching { Instant.parse(text) }.getOrDefault(Instant.DISTANT_PAST)

    companion object {
        private const val POLL_MS = 3_000L
        /** Сколько после конца встречи ждём, не позовёт ли учитель в другую Комнату. */
        private val FOLLOW = 20.seconds
        private const val RETURN_MS = 90_000L
        private const val MAX_PROFILES = 6
        private const val NAME = "visits"
        private val LINK = Regex("/visit/([A-Za-z0-9_-]+)")
        internal const val PLACE = "visit/"
        internal fun place(code: String, channelId: String) = "$PLACE$code/$channelId"
        /** Код из ссылки учителя. */
        fun code(text: String): String? = LINK.find(text)?.groupValues?.get(1)
    }
}
