package ru.quazarmsg.core.star

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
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
import ru.quazarmsg.core.chat.splice
import kotlin.random.Random
import kotlin.time.Clock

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
    /** Ещё не отправленное; chatId — Спутник. */
    val pending: StateFlow<List<OutboxItem>> = _pending
    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error

    private val feeds = MutableStateFlow<Map<String, MutableStateFlow<StarFeed>>>(emptyMap())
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

    internal fun watch(starId: String?) {
        watched.value = starId
        if (starId != null && starId !in _stars.value) scope.launch { refreshStar(starId) }
    }

    fun choose(starId: String) {
        _place.update { it.copy(star = starId) }
        remember()
        scope.launch { refreshStar(starId) }
    }

    fun chooseFloor(starId: String, floorId: String) { _place.update { it.copy(floors = it.floors + (starId to floorId)) }; remember() }

    suspend fun refresh(): Unit = refreshing.withLock {
        try {
            _list.value = settled { api.stars() }
            _unread.value = settled { api.starUnread() }.associateBy { it.channelId }
            val mine = _list.value.orEmpty().mapTo(HashSet()) { it.id }
            _stars.update { all -> all.filterKeys { it in mine } }
            _error.value = null
            // Остальные открытые прежде Звёзды обновит выбор: сейчас они не на экране.
            for (id in setOfNotNull(current, active.value?.first, watched.value)) fetch(id)
            active.value?.let { (star, channel) -> refreshFeed(star, channel) }
            remember()
        } catch (e: ApiException) { _error.value = e.message }
    }

    private suspend fun refreshStar(id: String): Unit = refreshing.withLock {
        try { fetch(id); _error.value = null; remember() }
        catch (e: ApiException) { if (e.status == 404 || e.status == 403) forget(id) else _error.value = e.message }
    }

    private suspend fun fetch(id: String) { val star = settled { api.star(id) }.sorted(); _stars.update { it + (id to star) } }

    /** Пока шёл запрос, могло прийти событие: тогда спрашиваем снова. */
    private suspend fun <T> settled(ask: suspend () -> T): T {
        repeat(2) { val before = revision.value; val got = ask(); if (revision.value == before) return got }
        return ask()
    }

    suspend fun acceptRules(starId: String) { api.acceptStarRules(starId); change(starId) { it.copy(rulesAccepted = true) } }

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

    /** Прочитано здесь — прочитано на всех устройствах. Не дошло — повторит refresh. */
    private suspend fun acknowledge(starId: String, channelId: String) {
        if (active.value?.second != channelId) return
        if (channelId in _unread.value) try { api.readStarChannel(starId, channelId); _unread.update { it - channelId } } catch (_: ApiException) {}
    }

    // --- отправка ---

    /**
     * Метки против повторов у сообщений Звёзд на сервере нет, поэтому сами после обрыва не повторяем:
     * сообщение могло дойти. Повторить или убрать решает человек.
     */
    suspend fun send(starId: String, channelId: String, text: String, replyTo: Message? = null) {
        val body = text.trim()
        if (body.isEmpty()) return
        val item = OutboxItem(Random.nextLong().toString(16), channelId, body, Clock.System.now().toString(), replyTo?.let { Reply(it.id, it.senderId, it.payload) })
        _pending.update { it + item }
        deliver(starId, item)
    }

    suspend fun retry(starId: String, clientId: String) {
        val item = _pending.value.firstOrNull { it.clientId == clientId && it.error != null } ?: return
        _pending.update { list -> list.map { if (it.clientId == clientId) it.copy(error = null) else it } }
        deliver(starId, item)
    }

    fun discard(clientId: String) = _pending.update { list -> list.filterNot { it.clientId == clientId } }

    private suspend fun deliver(starId: String, item: OutboxItem) {
        try {
            insert(api.sendStarMessage(starId, item.chatId, item.text, item.replyTo?.id))
            discard(item.clientId)
        } catch (e: ApiException) {
            _pending.update { list -> list.map { if (it.clientId == item.clientId) it.copy(error = e.message) else it } }
        }
    }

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
            "star_channel_upsert" -> {
                val fresh = QuazarJson.decodeFromJsonElement<Channel>(e.getValue("channel"))
                change(starId) { s ->
                    val old = s.channels.firstOrNull { it.id == fresh.id }
                    val merged = if (old?.sharedFrom != null) fresh.copy(sharedFrom = old.sharedFrom, position = old.position) else fresh
                    s.copy(channels = s.channels.filterNot { it.id == fresh.id } + merged).sorted()
                }
            }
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
            "star_channel_read" -> if (channelId != null) _unread.update { it - channelId }
            "star_message" -> arrived(QuazarJson.decodeFromJsonElement<StarMessage>(e.getValue("message")).copy(starId = starId))
            "star_message_edited" -> edited(channelId ?: return, e.string("message_id") ?: return, e.string("text") ?: return, e.string("edited_at"))
            "star_message_deleted" -> removed(channelId ?: return, e.string("message_id") ?: return)
            "star_message_reaction" -> reacted(channelId ?: return, e.string("message_id") ?: return, e.string("user_id") ?: return, e.string("emoji"))
            "star_poll" -> { val poll = QuazarJson.decodeFromJsonElement<Poll>(e.getValue("poll")); message(channelId ?: return, e.string("message_id")) { it.copy(poll = poll) } }
        }
    }

    private fun arrived(m: StarMessage) {
        // Ответы в ветках в ленте не показываем: их считает сервер под корнем.
        if (m.threadId != null) return
        insert(m)
        if (m.sender?.id == myId) return
        val forMe = m.mentionAll || myId in m.mentions || m.replyTo?.sender?.id == myId
        _unread.update { all ->
            val was = all[m.channelId] ?: StarUnread(m.starId, m.channelId)
            all + (m.channelId to was.copy(count = was.count + 1, mentions = was.mentions + if (forMe) 1 else 0))
        }
        if (active.value?.second == m.channelId) scope.launch { acknowledge(m.starId, m.channelId) }
    }

    private fun insert(m: StarMessage) {
        feeds.value[m.channelId]?.update { f ->
            // Лента ещё не загружена: одно сообщение не выдаём за всю историю.
            if (f.messages.any { it.id == m.id } || f.messages.isEmpty() && f.loading) f else f.copy(messages = f.messages + m)
        }
    }

    private fun message(channelId: String, id: String?, edit: (StarMessage) -> StarMessage) {
        feeds.value[channelId]?.update { f -> f.copy(messages = f.messages.map { if (it.id == id) edit(it) else it }) }
    }

    private fun edited(channelId: String, id: String, text: String, at: String?) {
        feeds.value[channelId]?.update { f ->
            f.copy(messages = f.messages.map {
                when (id) { it.id -> it.copy(text = text, editedAt = at ?: it.editedAt, link = null); it.replyTo?.id -> it.copy(replyTo = it.replyTo?.copy(text = text)); else -> it }
            })
        }
    }

    private fun removed(channelId: String, id: String) {
        feeds.value[channelId]?.update { f -> f.copy(messages = f.messages.filterNot { it.id == id }.map { if (it.replyTo?.id == id) it.copy(replyTo = null) else it }) }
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

    private companion object {
        const val PAGE = 50
        const val NAME = "stars"
        val RANKS = listOf("owner", "admin", "moderator", "member")
    }
}
