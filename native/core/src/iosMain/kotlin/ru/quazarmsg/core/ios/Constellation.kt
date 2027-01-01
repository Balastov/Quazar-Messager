package ru.quazarmsg.core.ios

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.transform
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import platform.Foundation.NSData
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.ChatMember
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.Presence
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.chat.ChatLine
import ru.quazarmsg.core.chat.Feed
import ru.quazarmsg.core.chat.KeyStatus
import ru.quazarmsg.core.chat.OutboxItem
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.chat.Search
import ru.quazarmsg.core.chat.StarPart
import ru.quazarmsg.core.chat.StarParts
import ru.quazarmsg.core.chat.VideoMeta
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.Occupant
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.StarFeed
import ru.quazarmsg.core.star.StarInfo
import ru.quazarmsg.core.star.StarMessage
import ru.quazarmsg.core.star.StarPlace
import ru.quazarmsg.core.star.StarUnread
import ru.quazarmsg.core.star.Stars

/** Звезда в списке: fresh — сколько в ней нового. */
data class StarLine(val info: StarInfo, val fresh: Int)

data class SatelliteLine(val channel: Channel, val unread: Int, val mentioned: Boolean)

/** Человек в Комнате; name = null — кто это, скрыто. */
data class Inmate(val id: String, val name: String?, val face: String?, val guest: Boolean, val mute: Boolean, val silenced: Boolean, val deaf: Boolean, val hand: Boolean)

data class OfficeRoom(val channel: Channel, val people: List<Inmate>, val unread: Int)

/** id = null — Комнаты без этажа. */
data class FloorLine(val id: String?, val name: String, val rooms: List<OfficeRoom>) { val people get() = rooms.sumOf { it.people.size } }

data class MemberLine(val user: User, val role: String, val online: Boolean)

/** Звезда на экране. rooms — все Комнаты, floors — они же по этажам; этажей нет — пусто. */
data class StarView(
    val id: String, val name: String, val avatarUrl: String?, val isWork: Boolean, val isGuide: Boolean,
    val satellites: List<SatelliteLine>, val rooms: List<OfficeRoom>, val floors: List<FloorLine>, val members: List<MemberLine>,
)

/** list — null, пока не знаем. folded — свёрнутые этажи и разделы. */
data class StarsView(val list: List<StarLine>?, val star: StarView?, val connected: Boolean, val error: String?, val folded: Set<String>) {
    val fresh get() = list.orEmpty().sumOf { it.fresh }
}

enum class SatelliteKind { Talk, News, Room, Thread }

/** Чем Спутник отличается от чата. */
data class SatelliteView(
    val star: String, val kind: SatelliteKind,
    /** Почему здесь нельзя писать; null — можно. */
    val closed: String?,
    /** Правила Звезды, которые ещё не приняты. */
    val rules: String?,
    /** Может удалять чужие сообщения. */
    val moderator: Boolean,
    /** Слежу ли за веткой; null — это не ветка или пока не знаем. */
    val followed: Boolean?,
)

/** «Созвездие» глазами Swift. О неудачах говорит Talks.watchProblems. */
class Constellation internal constructor(private val talks: Talks) {
    private val account get() = talks.account
    private val stars get() = account.stars

    private class Known(val list: List<StarInfo>?, val all: Map<String, Star>, val place: StarPlace, val unread: Map<String, StarUnread>)

    fun watch(onEach: (StarsView) -> Unit): Watch {
        val now = combine(combine(stars.list, stars.stars, stars.place, stars.unread, ::Known), account.connected, stars.error, account.presence) { now, connected, error, presence ->
            val id = now.list?.let { all -> all.firstOrNull { it.id == now.place.star } ?: all.firstOrNull() }?.id
            StarsView(now.list?.map { info -> StarLine(info, now.unread.values.sumOf { if (it.starId == info.id) it.count else 0 }) }, now.all[id]?.let { view(it, now.unread, presence) }, connected, error, now.place.folded)
        }
        return with(talks) { now.watch(onEach) }
    }

    private fun view(star: Star, unread: Map<String, StarUnread>, presence: Map<String, Presence>): StarView {
        fun line(room: Channel) = OfficeRoom(room, star.people(room).map { it.seen(star) }, unread[room.id]?.count ?: 0)
        return StarView(
            star.id, star.name, star.avatarUrl, star.isWork, star.isGuide,
            star.satellites.map { c -> SatelliteLine(c, unread[c.id]?.count ?: 0, (unread[c.id]?.mentions ?: 0) > 0) }, star.rooms.map(::line),
            if (star.isWork) star.byFloor().map { (floor, rooms) -> FloorLine(floor?.id, floor?.name ?: "Без этажа", rooms.map(::line)) } else emptyList(),
            star.members.map { MemberLine(it.user, it.role, presence[it.user.id]?.online == true) },
        )
    }

    private fun Occupant.seen(star: Star) = Inmate(userId, star.nameOf(this), star.faceOf(this), isGuest, mute, silenced, soundOff, hand == true)

    fun choose(starId: String) = stars.choose(starId)
    fun fold(what: String) = stars.fold(what)
    fun refresh(done: () -> Unit) = talks.ask(done = { _: Unit?, _ -> done() }) { stars.refresh() }

    /** root — корень ветки; null — вся лента Спутника или чата Комнаты. */
    fun talk(starId: String, channelId: String, root: String?): StarTalk = StarTalk(talks, starId, channelId, root)
}

class StarTalk internal constructor(private val talks: Talks, private val starId: String, private val channelId: String, private val root: String?) : Talk {
    private val account get() = talks.account
    private val stars get() = account.stars
    private val feed = if (root == null) stars.feed(channelId) else stars.thread(root)
    private val asked = MutableAsk()

    private class Live(val stars: Map<String, Star>, val list: List<StarInfo>?)

    override val album = 1

    override fun watch(onEach: (ChatView?) -> Unit): Watch {
        val rows = Feed(account.myId, talks::day)
        val now: Flow<ChatView?> = combine(combine(stars.stars, stars.list, ::Live), feed, stars.pending, account.connected, account.keys) { live, feed, pending, connected, keys ->
            val star = live.stars[starId]
            val channel = star?.channels?.firstOrNull { it.id == channelId }
            when {
                // Спутник удалили, этаж закрыли, из Звезды убрали или у ветки больше нет корня.
                star == null && live.list?.none { it.id == starId } == true || star != null && channel == null || root != null && feed.messages.isEmpty() && !feed.loading && feed.error == null -> Gone
                star == null || channel == null -> null
                else -> view(rows, star, channel, feed, pending.filter { it.chatId == (root ?: channelId) }, connected, keys)
            }
        }.transform { if (it === Gone) emit(null) else if (it != null) emit(it as ChatView) }
        return with(talks) { now.watch(onEach) }
    }

    private object Gone

    private fun view(rows: Feed, star: Star, channel: Channel, feed: StarFeed, pending: List<OutboxItem>, connected: Boolean, keys: KeyStatus): ChatView {
        // Кто ушёл из Звезды или пишет из другой, в списке участников нет: имя берём из самих сообщений.
        val people = LinkedHashMap<String, User>()
        for (m in feed.messages) { m.replyTo?.sender?.let { people[it.id] = it }; m.botName?.let { people["bot:$it"] = User("bot:$it", it) }; m.sender?.let { people[it.id] = it } }
        for (m in star.members) people[m.user.id] = m.user
        val parts = feed.messages.mapNotNull { m ->
            val poll = m.poll
            val replies = if (root == null) m.threadCount else 0
            if (poll == null && replies == 0) null else m.id to StarPart(
                poll, poll?.options.orEmpty().map { o -> o.voters.map { people[it]?.title ?: "Бывший участник" } },
                poll != null && !poll.closed && (poll.createdBy == account.myId || star.isStaff), replies, if (root == null) m.threadUnread else 0,
            )
        }.toMap()
        val answers = feed.messages.size - 1
        val underRoot = if (root == null) null else if (answers > 0) replies(answers) else if (feed.loading) "Загружаем ответы…" else "Ответов пока нет. Начните обсуждение"
        return ChatView(
            ChatLine(root ?: channelId, SATELLITE, channel.name, null, online = false, typing = false, preview = "", time = null, mark = null, unread = 0),
            encrypted = false, members = star.members.size, typing = null, presence = null, trust = null, keys = keys, connected = connected,
            rows = rows.rows(
                Chat(channelId, "group", channel.name, "", members = people.values.map { ChatMember(it) }), feed.messages.map { it.asMessage() },
                pending.map { it.copy(text = Payloads.encodeText(it.text)) }, StarParts(parts, feed.messages.filter { it.kind == "system" }.mapTo(HashSet()) { it.id }, underRoot),
            ),
            loading = feed.loading, complete = feed.complete, error = feed.error,
            satellite = SatelliteView(
                star.name, when { root != null -> SatelliteKind.Thread; channel.isRoom -> SatelliteKind.Room; channel.announcement -> SatelliteKind.News; else -> SatelliteKind.Talk },
                if (channel.announcement && root == null && !(star.isAdmin && channel.sharedFrom == null)) "Здесь пишут только владелец и админы" else null,
                star.rules?.takeIf { !star.rulesAccepted }, "delete_messages" in star.permissions && channel.sharedFrom == null, if (root == null) null else feed.followed,
            ),
        )
    }

    private var opening: Job? = null
    override fun enter() {
        opening?.cancel()
        opening = talks.scope.launch { if (root == null) stars.setActive(starId, channelId) else stars.openThread(starId, channelId, root) }
    }
    override fun leave() {
        opening?.cancel()
        if (root == null) stars.leave(channelId) else stars.leaveThread(root)
    }
    override fun loadOlder() { if (root == null) talks.attempt { stars.loadOlder(starId, channelId) } }

    // --- поиск: эту переписку сервер видит и ищет сам ---

    private class MutableAsk { var query = ""; var found = emptyList<StarMessage>(); var complete = false; var show: ((Findings) -> Unit)? = null }

    override fun watchSearch(query: String, onEach: (Findings) -> Unit): Watch {
        asked.query = query; asked.found = emptyList(); asked.complete = false; asked.show = onEach
        return Watch(talks.screens.launch {
            onEach(Findings(null, complete = false, served = true))
            if (!Search.ready(Search.words(query))) return@launch
            delay(300)
            val answer = try { withContext(Dispatchers.Default) { stars.search(starId, query, channelId) } } catch (e: CancellationException) { throw e } catch (e: Exception) { onEach(Findings(null, complete = false, served = true, error = e.message)); return@launch }
            took(query, answer)
        })
    }

    override fun deeper(done: (String?) -> Unit) {
        val query = asked.query
        val last = asked.found.lastOrNull()
        talks.ask(done = { more: List<StarMessage>?, error -> if (more != null) took(query, more); done(if (more != null) null else error ?: "Не получилось найти ещё") }) { stars.search(starId, query, channelId, last) }
    }

    private fun took(query: String, more: List<StarMessage>) {
        if (query != asked.query) return
        val known = asked.found.mapTo(HashSet()) { it.id }
        asked.found += more.filter { it.id !in known }
        asked.complete = more.size < Stars.SEARCH
        val words = Search.words(query)
        asked.show?.invoke(Findings(asked.found.map { m ->
            val said = Payloads.open(m.asMessage().payload).content.preview()
            // Нашли по названию файла, а в тексте его не видно.
            val name = m.file?.name?.takeIf { it !in said && !Search.matches(said, words) }
            Found(m.id, if (m.sender?.id == account.myId) "Вы" else m.sender?.title ?: m.botName ?: "Бывший участник", m.createdAt, Search.snippet(listOfNotNull(said, name).joinToString(" "), words), m.threadId)
        }, asked.complete, served = true))
    }

    override fun reach(id: String, done: (String?) -> Unit) = talks.ask(done = { there: Boolean?, error -> done(if (there == true) null else error ?: "Это сообщение удалили, или оно слишком далеко в истории") }) {
        if (root == null) stars.reach(starId, channelId, id) else feed.first { !it.loading }.messages.any { it.id == id }
    }

    // --- сообщения ---

    private fun original(message: Message): StarMessage? = feed.value.messages.firstOrNull { it.id == message.id }
    private fun on(message: Message, work: suspend (StarMessage) -> Unit) { original(message)?.let { m -> talks.attempt { work(m) } } }

    override fun send(text: String, replyTo: Message?) = talks.attempt { stars.send(starId, channelId, text, replyTo, root) }
    /** Стикеров, голосовых и «печатает…» в Звёздах нет: экран их не предлагает. */
    override fun sendSticker(pack: String, id: String, replyTo: Message?) = Unit
    override fun typing() = Unit
    override fun sendVoice(data: NSData, seconds: Double, levels: List<Int>, replyTo: Message?, done: (String?) -> Unit) = done("В Звёздах голосовых нет")
    override fun edit(message: Message, text: String) = on(message) { stars.edit(it, text) }
    override fun delete(message: Message) = on(message) { stars.delete(it) }
    override fun hide(message: Message) = Unit
    override fun react(message: Message, emoji: String) = on(message) { stars.react(it, emoji) }
    override fun retry(key: String) = talks.attempt { stars.retry(starId, channelId, key) }
    override fun discard(key: String) = stars.discard(key)

    override fun sendPhotos(shots: List<Shot>, caption: String, replyTo: Message?, done: (String?) -> Unit) = talks.ship(done) {
        val photo = shots.single().file()
        stars.sendFile(starId, channelId, photo.bytes, "Фото.jpg", photo.mime, caption, replyTo = replyTo, threadId = root)
    }
    override fun sendFile(data: NSData, name: String, mime: String, video: VideoMeta?, cover: Shot?, replyTo: Message?, done: (String?) -> Unit) =
        talks.ship(done) { stars.sendFile(starId, channelId, data.toBytes(), name, mime, video = video, cover = cover?.file(), replyTo = replyTo, threadId = root) }

    fun acceptRules() = talks.attempt { stars.acceptRules(starId) }
    /** Пустой список — снять свой голос. */
    fun vote(message: Message, options: List<Int>) = on(message) { stars.vote(it, options) }
    fun closePoll(message: Message) = on(message) { stars.closePoll(it) }
    fun follow(on: Boolean) { root?.let { talks.attempt { stars.follow(starId, channelId, it, on) } } }

    private fun replies(n: Int) = "$n " + when { n % 100 in 11..14 -> "ответов"; n % 10 == 1 -> "ответ"; n % 10 in 2..4 -> "ответа"; else -> "ответов" }
}

const val SATELLITE = "satellite"
