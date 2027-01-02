package ru.quazarmsg.core.star

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.QuazarApi
import ru.quazarmsg.core.api.QuazarJson
import ru.quazarmsg.core.api.Reply
import ru.quazarmsg.core.api.string
import ru.quazarmsg.core.api.strings
import ru.quazarmsg.core.chat.OutboxItem
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.chat.PhotoFile
import ru.quazarmsg.core.chat.VideoMeta
import ru.quazarmsg.core.chat.splice
import kotlin.random.Random
import kotlin.time.Clock
import kotlin.time.Instant

/**
 * «Созвездие»: Звёзды, их этажи, Комнаты с людьми и переписка в Спутниках.
 * Подробности грузим только у Звезды, которую открыли; дальше их держат свежими события сервера.
 */
class Stars internal constructor(
    private val myId: String, private val api: QuazarApi, private val scope: CoroutineScope,
    private val save: (name: String, value: () -> String) -> Unit, private val load: suspend (name: String) -> String?,
) {
    private val _list = MutableStateFlow<List<StarInfo>?>(null)
    /** null — ещё не знаем. */
    val list: StateFlow<List<StarInfo>?> = _list
    private val _stars = MutableStateFlow<Map<String, Star>>(emptyMap())
    val stars: StateFlow<Map<String, Star>> = _stars
    private val _place = MutableStateFlow(StarPlace())
    val place: StateFlow<StarPlace> = _place
    private val _unread = MutableStateFlow<Map<String, StarUnread>>(emptyMap())
    /** Спутник или Комната → непрочитанное. */
    val unread: StateFlow<Map<String, StarUnread>> = _unread
    private val _pending = MutableStateFlow<List<OutboxItem>>(emptyList())
    /** Ещё не отправленное; chatId — Спутник или корень ветки. */
    val pending: StateFlow<List<OutboxItem>> = _pending
    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error

    private val _read = MutableSharedFlow<StarRead>(extraBufferCapacity = 64, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    /** Прочитали здесь или на другом устройстве. */
    val read: SharedFlow<StarRead> = _read

    private val _tasks = MutableSharedFlow<String>(extraBufferCapacity = 16, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    /** Звезда, в которой что-то изменилось в задачах или списанном времени. */
    val tasksChanged: SharedFlow<String> = _tasks

    private val _stargazer = MutableSharedFlow<String>(extraBufferCapacity = 16, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    /** Звезда, в которой изменилась моя история разговора со Звездочётом: здесь или на другом устройстве. */
    val stargazerChanged: SharedFlow<String> = _stargazer

    private val _bookings = MutableSharedFlow<String>(extraBufferCapacity = 16, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    /** Звезда, в которой забронировали, изменили или отменили бронь. */
    val bookingsChanged: SharedFlow<String> = _bookings

    private val feeds = MutableStateFlow<Map<String, MutableStateFlow<StarFeed>>>(emptyMap())
    /** Открытые ветки: корень → он сам и ответы. */
    private val threads = MutableStateFlow<Map<String, MutableStateFlow<StarFeed>>>(emptyMap())
    /** Ветка перед глазами. */
    private val activeThread = MutableStateFlow<String?>(null)
    /** Спутник перед глазами. */
    private val active = MutableStateFlow<Pair<String, String>?>(null)
    /** Звезда, в чьей Комнате мы сейчас: держим свежей, даже если смотрим другую. */
    private val watched = MutableStateFlow<String?>(null)
    private val refreshing = Mutex()
    /** Растёт с каждым событием Звёзд: ответ, который собирали до события, уже устарел. */
    private val revision = MutableStateFlow(0)

    @Serializable private data class Saved(val list: List<StarInfo>, val stars: Map<String, Star>, val place: StarPlace)

    internal suspend fun start() {
        val saved = load(NAME)?.let { runCatching { QuazarJson.decodeFromString<Saved>(it) }.getOrNull() } ?: return
        _list.compareAndSet(null, saved.list)
        // Кто сидел в Комнатах вчера, сегодня неправда.
        _stars.update { now -> saved.stars.mapValues { it.value.copy(voice = emptyMap()) } + now }
        _place.compareAndSet(StarPlace(), saved.place)
    }

    /** Звезда на экране: выбранная, а если её больше нет — первая. */
    val current: String? get() = _list.value?.let { all -> all.firstOrNull { it.id == _place.value.star } ?: all.firstOrNull() }?.id

    fun isWork(starId: String) = (_stars.value[starId]?.kind ?: _list.value?.firstOrNull { it.id == starId }?.kind) != "gaming"

    fun isGuide(starId: String) = (_stars.value[starId]?.kind ?: _list.value?.firstOrNull { it.id == starId }?.kind) == GUIDE

    internal fun watch(starId: String?) {
        watched.value = starId
        if (starId != null && starId !in _stars.value) scope.launch { refreshStar(starId) }
    }

    fun choose(starId: String) {
        _place.update { it.copy(star = starId) }
        remember()
        scope.launch { refreshStar(starId) }
    }

    fun chooseFloor(starId: String, floorId: String) { _place.update { it.copy(floors = it.floors + (starId to floorId), folded = it.folded - floorId) }; remember() }

    /** Свернуть или развернуть этаж (его id) или раздел Звезды. */
    fun fold(what: String) { _place.update { it.copy(folded = if (what in it.folded) it.folded - what else it.folded + what) }; remember() }

    suspend fun refresh(): Unit = refreshing.withLock {
        try {
            _list.value = settled { api.stars() }
            _unread.value = settled { api.starUnread() }.associateBy { it.channelId }
            _read.tryEmit(StarRead(_unread.value.keys, others = true))
            val mine = _list.value.orEmpty().mapTo(HashSet()) { it.id }
            _stars.update { all -> all.filterKeys { it in mine } }
            _error.value = null
            // Остальные открытые прежде Звёзды обновит выбор: сейчас они не на экране.
            for (id in setOfNotNull(current, active.value?.first, watched.value)) fetch(id)
            active.value?.let { (star, channel) -> refreshFeed(star, channel) }
            // Пока связи не было, ответы в открытую ветку могли пройти мимо.
            activeThread.value?.let { root -> threads.value[root]?.value?.messages?.firstOrNull()?.let { refreshThread(it.starId, it.channelId, root) } }
            remember()
        } catch (e: ApiException) { _error.value = e.message }
    }

    private suspend fun refreshStar(id: String): Unit = refreshing.withLock {
        try { fetch(id); _error.value = null; remember() }
        catch (e: ApiException) { if (e.status == 404 || e.status == 403) forget(id) else _error.value = e.message }
    }

    internal suspend fun reload(id: String) = refreshStar(id)

    private suspend fun fetch(id: String) { val star = settled { api.star(id) }.sorted(); _stars.update { it + (id to star) } }

    /** Пока шёл запрос, могло прийти событие: тогда спрашиваем снова. */
    private suspend fun <T> settled(ask: suspend () -> T): T {
        repeat(2) { val before = revision.value; val got = ask(); if (revision.value == before) return got }
        return ask()
    }

    suspend fun acceptRules(starId: String) { api.acceptStarRules(starId); change(starId) { it.copy(rulesAccepted = true) } }

    // --- создать, позвать, вступить ---

    suspend fun limits() = api.starLimits()

    /** kind — «Работа» с Комнатами на этажах, «Игры» с Планетами или «Путеводная». */
    suspend fun create(name: String, kind: StarKind): Star = adopt(api.createStar(name.trim(), kind.wire))

    suspend fun invites(starId: String) = api.starInvites(starId)
    /** hours и uses — null, если без срока и без счёта. */
    suspend fun invite(starId: String, hours: Int?, uses: Int?) = api.createStarInvite(starId, hours, uses)
    suspend fun revoke(starId: String, invite: StarInvite) = api.revokeStarInvite(starId, invite.code)
    fun link(invite: StarInvite) = link(invite.code)
    internal fun link(code: String) = "${api.server}/invite/$code"

    suspend fun preview(code: String) = api.invitePreview(code)
    suspend fun join(code: String): Star = adopt(api.joinStar(code))

    suspend fun rename(starId: String, channelId: String, name: String) = placed(starId, api.renameChannel(starId, channelId, name.trim()))
    /** Вместе с перепиской и файлами. */
    suspend fun delete(starId: String, channelId: String) {
        api.deleteChannel(starId, channelId)
        change(starId) { s -> s.copy(channels = s.channels.filterNot { it.id == channelId }) }
    }

    suspend fun createSatellite(starId: String, name: String, announcement: Boolean): Channel =
        api.createSatellite(starId, name.trim(), announcement).also { placed(starId, it) }

    /** kind и этаж бывают только в рабочей Звезде. */
    suspend fun createRoom(starId: String, name: String, kind: RoomKind?, byInvite: Boolean, floorId: String?): Channel =
        api.createRoom(starId, name.trim(), kind, byInvite, floorId).also { placed(starId, it) }

    /** Новая для нас Звезда: сразу в списке и на экране. */
    private fun adopt(fresh: Star): Star {
        val star = fresh.sorted()
        // Список, который собирали до этого, её ещё не знает.
        revision.update { it + 1 }
        _stars.update { it + (star.id to star) }
        _list.update { all -> all.orEmpty().let { if (it.any { s -> s.id == star.id }) it else it + StarInfo(star.id, star.name, star.kind, star.avatarUrl, star.members.size, star.myRole) } }
        _place.update { it.copy(star = star.id) }
        remember()
        return star
    }

    /** Канал создали или изменили; событие и ответ на свой же запрос приходят в любом порядке. */
    private fun placed(starId: String, fresh: Channel) = change(starId) { s ->
        val old = s.channels.firstOrNull { it.id == fresh.id }
        val merged = if (old?.sharedFrom != null) fresh.copy(sharedFrom = old.sharedFrom, position = old.position) else fresh
        s.copy(channels = s.channels.filterNot { it.id == fresh.id } + merged).sorted()
    }

    // --- задачи ---

    suspend fun stargazerHistory(starId: String) = api.stargazerHistory(starId)
    suspend fun askStargazer(starId: String, question: String, tz: String) = api.askStargazer(starId, question.trim(), tz)
    suspend fun rewriteStargazer(starId: String, id: String, how: Rewrite, tz: String) = api.rewriteStargazer(starId, id, how, tz)
    suspend fun clearStargazer(starId: String) = api.clearStargazer(starId)

    suspend fun tasks(starId: String, mine: Boolean, after: StarTask? = null) = api.tasks(starId, mine, after)
    suspend fun task(starId: String, id: String) = api.task(starId, id)
    suspend fun createTask(starId: String, requestId: String, draft: TaskDraft) = api.createTask(starId, requestId, draft.copy(title = draft.title.trim()))
    suspend fun editTask(before: StarTask, draft: TaskDraft) = api.editTask(before, draft.copy(title = draft.title.trim()))
    suspend fun setTaskStatus(task: StarTask, status: String) = api.setTaskStatus(task.starId, task.id, status)
    suspend fun setTaskEstimate(task: StarTask, hours: Int?) = api.setTaskEstimate(task.starId, task.id, hours)
    suspend fun taskTime(starId: String, id: String) = api.taskTime(starId, id)
    suspend fun logTime(task: StarTask, requestId: String, minutes: Int, comment: String) = api.logTaskTime(task.starId, task.id, requestId, minutes, comment.trim())
    suspend fun deleteTime(task: StarTask, entry: TaskTime) = api.deleteTaskTime(task.starId, task.id, entry.id)

    // --- лента ---

    fun feed(channelId: String): StateFlow<StarFeed> = feedFlow(channelId)

    private fun feedFlow(channelId: String): MutableStateFlow<StarFeed> {
        feeds.value[channelId]?.let { return it }
        val created = MutableStateFlow(StarFeed(loading = true))
        feeds.update { if (channelId in it) it else it + (channelId to created) }
        return feeds.value.getValue(channelId)
    }

    /** Спутник открыт на экране: догрузить свежее и отметить прочитанным. */
    suspend fun setActive(starId: String, channelId: String) {
        active.value = starId to channelId
        _read.tryEmit(StarRead(setOf(channelId)))
        if (starId !in _stars.value) refreshStar(starId)
        refreshFeed(starId, channelId)
    }

    fun leave(channelId: String) { active.update { if (it?.second == channelId) null else it } }

    private suspend fun refreshFeed(starId: String, channelId: String) {
        val feed = feedFlow(channelId)
        feed.update { it.copy(loading = true, error = null) }
        try {
            val fresh = settled { api.starMessages(starId, channelId) }
            feed.update { f ->
                val (messages, complete) = splice(f.messages, f.complete, fresh, PAGE, { it.id }, { it.createdAt })
                StarFeed(messages, complete)
            }
            acknowledge(starId, channelId)
        } catch (e: ApiException) { feed.update { it.copy(loading = false, error = e.message) } }
    }

    suspend fun loadOlder(starId: String, channelId: String) {
        val feed = feedFlow(channelId)
        val before = feed.value
        if (before.complete || before.loading || before.messages.isEmpty()) return
        feed.update { it.copy(loading = true) }
        try {
            val page = api.starMessages(starId, channelId, before.messages.first().id)
            feed.update { f ->
                val known = f.messages.mapTo(HashSet()) { it.id }
                f.copy(messages = page.filter { it.id !in known } + f.messages, complete = page.size < PAGE, loading = false, error = null)
            }
        } catch (e: ApiException) { feed.update { it.copy(loading = false, error = e.message) } }
    }

    /** Долистать ленту до сообщения. false — оно слишком далеко в прошлом или его больше нет. */
    suspend fun reach(starId: String, channelId: String, id: String): Boolean {
        val feed = feedFlow(channelId)
        repeat(REACH) {
            val now = feed.first { !it.loading }
            if (now.messages.any { it.id == id }) return true
            if (now.complete) return false
            loadOlder(starId, channelId)
            feed.value.error?.let { throw ApiException(0, it) }
        }
        return feed.value.messages.any { it.id == id }
    }

    /** Ищет сервер: эту переписку он видит. Свежие первыми, по SEARCH за раз; after — последнее из уже найденных. */
    suspend fun search(starId: String, query: String, channelId: String? = null, after: StarMessage? = null): List<StarMessage> =
        api.searchStar(starId, query.trim().take(100), channelId, after?.createdAt, SEARCH)

    /** Спутник (или ветка в нём) сейчас перед глазами. */
    fun isOpen(channelId: String, rootId: String?) = if (rootId != null) activeThread.value == rootId else active.value?.second == channelId

    /** Прочитано из уведомления: по сообщение, пришедшее в это время. */
    suspend fun markRead(starId: String, channelId: String, rootId: String?, at: String?) {
        if (rootId != null) api.readStarThread(starId, channelId, rootId) else api.readStarChannel(starId, channelId, at)
    }

    /** Прочитано здесь — прочитано на всех устройствах. Не дошло — повторит refresh. */
    private suspend fun acknowledge(starId: String, channelId: String) {
        if (active.value?.second != channelId) return
        if (channelId in _unread.value) try { api.readStarChannel(starId, channelId); _unread.update { it - channelId } } catch (_: ApiException) {}
    }

    // --- ветки ---

    fun thread(rootId: String): StateFlow<StarFeed> = threadFlow(rootId)

    private fun threadFlow(rootId: String): MutableStateFlow<StarFeed> {
        threads.value[rootId]?.let { return it }
        // Корень обычно уже перед глазами: показываем его сразу, ответы догрузятся.
        val root = feeds.value.values.firstNotNullOfOrNull { f -> f.value.messages.firstOrNull { it.id == rootId } }
        val created = MutableStateFlow(StarFeed(listOfNotNull(root), complete = true, loading = true))
        threads.update { if (rootId in it) it else it + (rootId to created) }
        return threads.value.getValue(rootId)
    }

    /** Ветка открыта на экране: загрузить её; сервер при этом отмечает ответы прочитанными. */
    suspend fun openThread(starId: String, channelId: String, rootId: String) {
        activeThread.value = rootId
        _read.tryEmit(StarRead(setOf(rootId)))
        if (starId !in _stars.value) refreshStar(starId)
        refreshThread(starId, channelId, rootId)
    }

    fun leaveThread(rootId: String) { activeThread.compareAndSet(rootId, null) }

    private suspend fun refreshThread(starId: String, channelId: String, rootId: String) {
        val thread = threadFlow(rootId)
        thread.update { it.copy(loading = true, error = null) }
        try {
            val fresh = settled { api.starThread(starId, channelId, rootId) }
            thread.value = StarFeed(fresh, complete = true, followed = fresh.firstOrNull()?.threadFollowed)
            message(channelId, rootId) { it.copy(threadUnread = 0) }
        } catch (e: ApiException) { thread.update { it.copy(loading = false, error = e.message) } }
    }

    suspend fun follow(starId: String, channelId: String, rootId: String, on: Boolean) {
        api.followStarThread(starId, channelId, rootId, on)
        threads.value[rootId]?.update { it.copy(followed = on) }
    }

    // --- опросы ---

    suspend fun createPoll(starId: String, channelId: String, question: String, options: List<String>, multiple: Boolean, anonymous: Boolean, minutes: Int?) =
        api.createPoll(starId, channelId, question.trim(), options.map { it.trim() }.filter { it.isNotEmpty() }, multiple, anonymous, minutes)

    /** Пустой список — снять свой голос. */
    suspend fun vote(message: StarMessage, options: List<Int>) {
        val before = message.poll ?: return
        val poll = api.vote(message.starId, before.id, options)
        // Событие с новым счётом обычно обгоняет ответ, а за ним мог проголосовать и кто-то ещё: тогда из ответа берём только свой голос.
        message(message.channelId, message.id) { it.copy(poll = if (it.poll == before) poll else it.poll?.copy(myVotes = poll.myVotes)) }
    }

    suspend fun closePoll(message: StarMessage) { api.closePoll(message.starId, message.poll?.id ?: return) }

    // --- сборы и брони ---

    suspend fun gathering(message: StarMessage, step: GatheringStep) { gathered(message, api.gathering(message.starId, message.lfg?.id ?: return, step)) }
    /** remind — минуты до начала; null — как обычно. */
    suspend fun remind(message: StarMessage, remind: List<Int>?) { gathered(message, api.remindGathering(message.starId, message.lfg?.id ?: return, remind)) }
    private fun gathered(message: StarMessage, fresh: Gathering) = message(message.channelId, message.id) { it.copy(lfg = fresh) }

    suspend fun bookings(starId: String, from: Instant? = null, to: Instant? = null): List<Booking> = api.bookings(starId, from, to)
    suspend fun book(starId: String, channelId: String, title: String, from: Instant, to: Instant, attendees: List<String>, record: Boolean) =
        api.book(starId, channelId, title.trim(), from, to, attendees, record)
    /** scope — каким встречам серии; день меняется только у одной. */
    suspend fun rebook(starId: String, booking: Booking, title: String, from: Instant, to: Instant, attendees: List<String>, record: Boolean, scope: SeriesScope) =
        api.rebook(starId, booking.id, title.trim(), from, to, attendees, record, scope)
    suspend fun cancel(starId: String, booking: Booking, scope: SeriesScope) = api.cancelBooking(starId, booking.id, scope)
    suspend fun remind(starId: String, booking: Booking, remind: List<Int>?, scope: SeriesScope) = api.remindBooking(starId, booking, remind, scope)

    // --- отправка ---

    /**
     * Метки против повторов у сообщений Звёзд на сервере нет, поэтому сами после обрыва не повторяем:
     * сообщение могло дойти. Повторить или убрать решает человек.
     */
    suspend fun send(starId: String, channelId: String, text: String, replyTo: Message? = null, threadId: String? = null) {
        val body = text.trim()
        if (body.isEmpty()) return
        val item = OutboxItem(Random.nextLong().toString(16), threadId ?: channelId, body, Clock.System.now().toString(), replyTo?.let { Reply(it.id, it.senderId, it.payload) })
        _pending.update { it + item }
        deliver(starId, channelId, item)
    }

    /** Ответ из уведомления; null — ушёл, иначе — почему нет. Неушедшее ждёт в Спутнике, как и при обычной отправке. */
    suspend fun answer(starId: String, channelId: String, text: String, rootId: String?): String? {
        val before = _pending.value.mapTo(HashSet()) { it.clientId }
        send(starId, channelId, text, threadId = rootId)
        return _pending.value.firstOrNull { it.clientId !in before && it.chatId == (rootId ?: channelId) && it.text == text.trim() }?.error
    }

    suspend fun retry(starId: String, channelId: String, clientId: String) {
        val item = _pending.value.firstOrNull { it.clientId == clientId && it.error != null } ?: return
        _pending.update { list -> list.map { if (it.clientId == clientId) it.copy(error = null) else it } }
        deliver(starId, channelId, item)
    }

    /** Файл уходит сразу, без очереди: байты на телефоне не храним. video — размеры и обложка, если это видео. */
    suspend fun sendFile(
        starId: String, channelId: String, bytes: ByteArray, name: String, mime: String, caption: String = "",
        video: VideoMeta? = null, cover: PhotoFile? = null, replyTo: Message? = null, threadId: String? = null,
    ) {
        val file = api.uploadStarFile(starId, channelId, Payloads.fileName(name), mime, bytes)
        // Без обложки видео всё равно откроется, поэтому из-за неё отправку не срываем.
        if (video != null) try {
            api.describeStarVideo(starId, file.id, video.w.toInt(), video.h.toInt(), video.dur, cover?.bytes ?: ByteArray(0))
        } catch (_: ApiException) {}
        insert(api.sendStarMessage(starId, channelId, caption.trim(), replyTo?.id, threadId, file.id))
    }

    fun discard(clientId: String) = _pending.update { list -> list.filterNot { it.clientId == clientId } }

    private suspend fun deliver(starId: String, channelId: String, item: OutboxItem) {
        try {
            insert(api.sendStarMessage(starId, channelId, item.text, item.replyTo?.id, item.chatId.takeIf { it != channelId }))
            discard(item.clientId)
        } catch (e: ApiException) { failed(item, e.message ?: "сервер не ответил") }
        // Время вышло посреди отправки (ответ из уведомления): дошло ли, не знаем.
        catch (e: CancellationException) { failed(item, "не дождались ответа сервера"); throw e }
    }

    private fun failed(item: OutboxItem, why: String) = _pending.update { list -> list.map { if (it.clientId == item.clientId) it.copy(error = why) else it } }

    suspend fun edit(message: StarMessage, text: String) {
        val out = api.editStarMessage(message.starId, message.channelId, message.id, text.trim())
        edited(message.channelId, message.id, out.text, out.editedAt)
    }

    suspend fun delete(message: StarMessage) { api.deleteStarMessage(message.starId, message.channelId, message.id); removed(message.channelId, message.id) }

    /** Поставить реакцию; повторно та же — снять. */
    suspend fun react(message: StarMessage, emoji: String) {
        val next = emoji.takeIf { message.reactions.none { it.userId == myId && it.emoji == emoji } }
        api.reactToStarMessage(message.starId, message.channelId, message.id, next)
        reacted(message.channelId, message.id, myId, next)
    }

    // --- события сервера ---

    internal fun onEvent(type: String, e: JsonObject) {
        val starId = e.string("star_id") ?: return
        val channelId = e.string("channel_id")
        revision.update { it + 1 }
        when (type) {
            "star_removed" -> forget(starId)
            "star_updated" -> {
                val name = e.string("name") ?: return
                val avatar = e.string("avatar_url")
                _list.update { all -> all?.map { if (it.id == starId) it.copy(name = name, avatarUrl = avatar) else it } }
                change(starId) { it.copy(name = name, avatarUrl = avatar) }
            }
            "star_member_upsert" -> {
                val member = QuazarJson.decodeFromJsonElement<StarMember>(e.getValue("member"))
                // Меня приняли в Звезду или сменили мне роль: права и закрытые этажи знает сервер.
                if (member.user.id == myId) { scope.launch { refresh() }; return }
                change(starId) { s -> s.copy(members = s.members.filterNot { it.user.id == member.user.id } + member).sorted() }
            }
            "star_member_removed" -> { val gone = e.string("user_id"); change(starId) { s -> s.copy(members = s.members.filterNot { it.user.id == gone }) } }
            // Закрытые этажи, их Комнаты и люди в них приходят только целиком.
            "star_permissions", "star_floor_access", "star_community" -> if (starId in _stars.value) scope.launch { refreshStar(starId) }
            // Другой вид Звезды: каналы, участники и права — все заново.
            "star_converted" -> scope.launch { refresh() }
            "star_channel_upsert" -> placed(starId, QuazarJson.decodeFromJsonElement<Channel>(e.getValue("channel")))
            "star_channel_deleted" -> {
                change(starId) { s -> s.copy(channels = s.channels.filterNot { it.id == channelId }) }
                if (channelId != null) { feeds.update { it - channelId }; _unread.update { it - channelId } }
            }
            "star_channels_order" -> {
                val order = e.strings("channel_ids").withIndex().associate { it.value to it.index }
                change(starId) { s -> s.copy(channels = s.channels.map { it.copy(position = order[it.id] ?: it.position) }).sorted() }
            }
            "star_floors" -> { val floors = QuazarJson.decodeFromJsonElement<List<Floor>>(e.getValue("floors")); change(starId) { it.copy(floors = floors).sorted() } }
            "star_voice" -> if (channelId != null) {
                val people = QuazarJson.decodeFromJsonElement<List<Occupant>>(e.getValue("participants"))
                change(starId) { it.copy(voice = if (people.isEmpty()) it.voice - channelId else it.voice + (channelId to people)) }
            }
            "star_tasks_changed" -> _tasks.tryEmit(starId)
            "stargazer_history" -> _stargazer.tryEmit(starId)
            "star_bookings" -> _bookings.tryEmit(starId)
            "star_channel_read" -> if (channelId != null) { _unread.update { it - channelId }; _read.tryEmit(StarRead(setOf(channelId))) }
            "star_message" -> arrived(QuazarJson.decodeFromJsonElement<StarMessage>(e.getValue("message")).copy(starId = starId))
            "star_message_edited" -> edited(channelId ?: return, e.string("message_id") ?: return, e.string("text") ?: return, e.string("edited_at"))
            "star_message_deleted" -> removed(channelId ?: return, e.string("message_id") ?: return)
            "star_message_reaction" -> reacted(channelId ?: return, e.string("message_id") ?: return, e.string("user_id") ?: return, e.string("emoji"))
            "star_poll" -> { val poll = QuazarJson.decodeFromJsonElement<Poll>(e.getValue("poll")); message(channelId ?: return, e.string("message_id")) { it.copy(poll = poll.copy(myVotes = mine(poll, it.poll))) } }
            "star_lfg" -> { val lfg = QuazarJson.decodeFromJsonElement<Gathering>(e.getValue("lfg")); message(channelId ?: return, e.string("message_id")) { it.copy(lfg = lfg) } }
            "star_thread" -> { val count = e.string("count")?.toIntOrNull() ?: return; message(channelId ?: return, e.string("root_id")) { it.copy(threadCount = count) } }
            "star_thread_followed" -> { val on = e.string("followed") == "true"; threads.value[e.string("root_id") ?: return]?.update { it.copy(followed = on) } }
        }
    }

    private fun arrived(m: StarMessage) {
        insert(m)
        // Ответы в ветках в ленте не показываем и в непрочитанное Спутника не считаем: они под корнем.
        if (m.threadId != null) {
            if (m.sender?.id == myId) return
            if (activeThread.value == m.threadId) scope.launch { try { api.readStarThread(m.starId, m.channelId, m.threadId) } catch (_: ApiException) {} }
            else message(m.channelId, m.threadId) { it.copy(threadUnread = it.threadUnread + 1) }
            return
        }
        if (m.sender?.id == myId) return
        val forMe = m.mentionAll || myId in m.mentions || m.replyTo?.sender?.id == myId
        _unread.update { all ->
            val was = all[m.channelId] ?: StarUnread(m.starId, m.channelId)
            all + (m.channelId to was.copy(count = was.count + 1, mentions = was.mentions + if (forMe) 1 else 0))
        }
        if (active.value?.second == m.channelId) scope.launch { acknowledge(m.starId, m.channelId) }
    }

    private fun insert(m: StarMessage) {
        val place = if (m.threadId != null) threads.value[m.threadId] else feeds.value[m.channelId]
        place?.update { f ->
            // Лента ещё не загружена: одно сообщение не выдаём за всю историю.
            if (f.messages.any { it.id == m.id } || f.messages.isEmpty() && f.loading) f else f.copy(messages = f.messages + m)
        }
    }

    /** В событии о голосах моего выбора нет. Открытый опрос называет всех, в анонимном помним сами. */
    private fun mine(poll: Poll, before: Poll?) =
        if (poll.anonymous) before?.myVotes.orEmpty() else poll.options.indices.filter { myId in poll.options[it].voters }

    /** Сообщение может быть и в ленте, и в открытой ветке. */
    private fun everywhere(channelId: String, edit: (StarFeed) -> StarFeed) {
        feeds.value[channelId]?.update(edit)
        threads.value.values.forEach { it.update(edit) }
    }

    private fun message(channelId: String, id: String?, edit: (StarMessage) -> StarMessage) =
        everywhere(channelId) { f -> if (f.messages.none { it.id == id }) f else f.copy(messages = f.messages.map { if (it.id == id) edit(it) else it }) }

    private fun edited(channelId: String, id: String, text: String, at: String?) {
        everywhere(channelId) { f ->
            f.copy(messages = f.messages.map {
                when (id) { it.id -> it.copy(text = text, editedAt = at ?: it.editedAt, link = null); it.replyTo?.id -> it.copy(replyTo = it.replyTo?.copy(text = text)); else -> it }
            })
        }
    }

    private fun removed(channelId: String, id: String) {
        // Вместе с корнем пропадает вся ветка.
        threads.value[id]?.value = StarFeed(complete = true)
        everywhere(channelId) { f -> f.copy(messages = f.messages.filterNot { it.id == id }.map { if (it.replyTo?.id == id) it.copy(replyTo = null) else it }) }
    }

    private fun reacted(channelId: String, id: String, userId: String, emoji: String?) =
        message(channelId, id) { m -> m.copy(reactions = m.reactions.filterNot { it.userId == userId } + listOfNotNull(emoji?.let { StarReaction(userId, it) })) }

    private fun forget(starId: String) {
        _list.update { all -> all?.filterNot { it.id == starId } }
        _unread.update { all -> all.filterValues { it.starId != starId } }
        _stars.value[starId]?.let { gone -> val ids = gone.channels.mapTo(HashSet()) { it.id }; feeds.update { all -> all.filterKeys { it !in ids } } }
        _stars.update { it - starId }
        remember()
        current?.takeIf { it !in _stars.value }?.let { next -> scope.launch { refreshStar(next) } }
    }

    private fun change(starId: String, edit: (Star) -> Star) {
        _stars.update { all -> all[starId]?.let { all + (starId to edit(it)) } ?: all }
        remember()
    }

    private fun Star.sorted() = copy(
        channels = channels.sortedBy { it.position }, floors = floors.sortedBy { it.position },
        members = members.sortedWith(compareBy({ RANKS.indexOf(it.role).let { r -> if (r < 0) RANKS.size else r } }, { it.user.title.lowercase() })),
    )

    private fun remember() = save(NAME) { QuazarJson.encodeToString(Saved(_list.value.orEmpty(), _stars.value, _place.value)) }

    companion object {
        /** Сколько находим за раз. */
        const val SEARCH = 30
        /** Сколько страниц листаем до найденного. */
        private const val REACH = 40
        private const val PAGE = 50
        private const val NAME = "stars"
        private val RANKS = listOf("owner", "admin", "moderator", "member")
    }
}
