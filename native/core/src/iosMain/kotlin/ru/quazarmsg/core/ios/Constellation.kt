package ru.quazarmsg.core.ios

import kotlin.time.Duration.Companion.hours
import kotlin.time.Clock
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.onStart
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
import ru.quazarmsg.core.chat.GatheringPart
import ru.quazarmsg.core.chat.StarParts
import ru.quazarmsg.core.chat.VideoMeta
import ru.quazarmsg.core.star.Booking
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.GatheringStep
import ru.quazarmsg.core.star.Occupant
import ru.quazarmsg.core.star.InvitePreview
import ru.quazarmsg.core.star.RoomKind
import ru.quazarmsg.core.star.RoomDays
import ru.quazarmsg.core.star.SeriesScope
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.StarFeed
import ru.quazarmsg.core.star.StarInfo
import ru.quazarmsg.core.star.StarInvite
import ru.quazarmsg.core.star.StarKind
import ru.quazarmsg.core.star.StarLimits
import ru.quazarmsg.core.star.StarMessage
import ru.quazarmsg.core.star.StarPlace
import ru.quazarmsg.core.star.StarTask
import ru.quazarmsg.core.star.StarTasks
import ru.quazarmsg.core.star.StarUnread
import ru.quazarmsg.core.star.Stars
import ru.quazarmsg.core.star.TaskClock
import ru.quazarmsg.core.star.TaskDraft
import ru.quazarmsg.core.star.TaskTime

/** Звезда в списке: fresh — сколько в ней нового. */
data class StarLine(val info: StarInfo, val fresh: Int)

data class SatelliteLine(val channel: Channel, val unread: Int, val mentioned: Boolean)

/** Человек в Комнате; name = null — кто это, скрыто. */
data class Inmate(val id: String, val name: String?, val face: String?, val guest: Boolean, val mute: Boolean, val silenced: Boolean, val deaf: Boolean, val hand: Boolean)

data class OfficeRoom(val channel: Channel, val people: List<Inmate>, val unread: Int, val bookable: Boolean, val way: Way)

/** id = null — Комнаты без этажа. */
data class FloorLine(val id: String?, val name: String, val rooms: List<OfficeRoom>) { val people get() = rooms.sumOf { it.people.size } }

data class MemberLine(val user: User, val role: String, val online: Boolean)

/** Звезда на экране. rooms — все Комнаты, floors — они же по этажам; этажей нет — пусто. */
data class StarView(
    val id: String, val name: String, val avatarUrl: String?, val isWork: Boolean, val isGuide: Boolean,
    val satellites: List<SatelliteLine>, val rooms: List<OfficeRoom>, val floors: List<FloorLine>, val members: List<MemberLine>,
    val isAdmin: Boolean, val canInvite: Boolean, val canBuild: Boolean,
    /** Правила приняты, можно писать и заводить задачи. */
    val settled: Boolean,
    /** Спутники, к которым можно привязать задачу. */
    val taskSatellites: List<Channel>,
    /** Этаж, на котором строим. */
    val floor: String?,
    val stargazer: Boolean,
) {
    fun nameOf(userId: String?): String = members.firstOrNull { it.user.id == userId }?.user?.title ?: "Бывший участник"
}

/** list — null, пока не знаем. folded — свёрнутые этажи и разделы. */
data class StarsView(val list: List<StarLine>?, val star: StarView?, val connected: Boolean, val error: String?, val folded: Set<String>) {
    val fresh get() = list.orEmpty().sumOf { it.fresh }
}

data class TaskView(val task: StarTask, val time: List<TaskTime>) { val people: List<Share> = TaskClock.byPerson(time).map { Share(it.first, it.second) } }
/** Сколько минут списал человек. */
data class Share(val userId: String?, val minutes: Int)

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
    /** Можно спросить всех. */
    val pollable: Boolean,
    /** Чат ученика «Путеводной»: писать и прикреплять, остальное — у участников. */
    val visit: Boolean = false,
)

/** Моя встреча в одной из Звёзд. */
data class Agenda(val star: StarInfo, val booking: Booking)

/** «Созвездие» глазами Swift. О неудачах говорит Talks.watchProblems. */
class Constellation internal constructor(private val talks: Talks) {
    private val account get() = talks.account
    private val stars get() = account.stars

    private class Known(val list: List<StarInfo>?, val all: Map<String, Star>, val place: StarPlace, val unread: Map<String, StarUnread>, val near: Pair<String?, String?>)

    fun watch(onEach: (StarsView) -> Unit): Watch {
        /** В какой Комнате мы и в какую стучимся. */
        val near = combine(account.rooms.now, account.rooms.knock) { stay, knock -> stay?.channelId to knock?.channelId }
        val now = combine(combine(stars.list, stars.stars, stars.place, stars.unread, near, ::Known), account.connected, stars.error, account.presence) { now, connected, error, presence ->
            val id = now.list?.let { all -> all.firstOrNull { it.id == now.place.star } ?: all.firstOrNull() }?.id
            StarsView(now.list?.map { info -> StarLine(info, now.unread.values.sumOf { if (it.starId == info.id) it.count else 0 }) }, now.all[id]?.let { view(it, now.unread, presence, now.place, now.near) }, connected, error, now.place.folded)
        }
        return with(talks) { now.watch(onEach) }
    }

    private fun view(star: Star, unread: Map<String, StarUnread>, presence: Map<String, Presence>, place: StarPlace, near: Pair<String?, String?>): StarView {
        fun line(room: Channel) = OfficeRoom(room, star.people(room).map { it.seen(star) }, unread[room.id]?.count ?: 0, RoomDays.bookable(star, room), star.way(room, account.myId, near.first, near.second))
        return StarView(
            star.id, star.name, star.avatarUrl, star.isWork, star.isGuide,
            star.satellites.map { c -> SatelliteLine(c, unread[c.id]?.count ?: 0, (unread[c.id]?.mentions ?: 0) > 0) }, star.rooms.map(::line),
            if (star.isWork) star.byFloor().map { (floor, rooms) -> FloorLine(floor?.id, floor?.name ?: "Без этажа", rooms.map(::line)) } else emptyList(),
            star.members.map { MemberLine(it.user, it.role, presence[it.user.id]?.online == true) },
            star.isAdmin, star.canInvite, star.canBuild, star.rulesAccepted, star.taskSatellites, (star.floors.firstOrNull { it.id == place.floors[star.id] } ?: star.floors.firstOrNull())?.id, star.stargazer,
        )
    }

    private fun Occupant.seen(star: Star) = Inmate(userId, star.nameOf(this), star.faceOf(this), isGuest, mute, silenced, soundOff, hand == true)

    fun choose(starId: String) = stars.choose(starId)
    fun fold(what: String) = stars.fold(what)
    /** Мои встречи на ближайшие сутки с половиной, по времени; null — не загрузились. */
    fun agenda(done: (List<Agenda>?) -> Unit) = talks.ask(done = { found: List<Agenda>?, _ -> done(found) }) {
        val now = Clock.System.now()
        checkNotNull(stars.list.value).flatMap { star -> stars.bookings(star.id, now, now + 36.hours).filter { it.of(account.myId) }.map { Agenda(star, it) } }.sortedBy { it.booking.starts }
    }
    fun refresh(done: () -> Unit) = talks.ask(done = { _: Unit?, _ -> done() }) { stars.refresh() }

    // --- создать, позвать, вступить; done(ответ, null) или done(null, почему не вышло) ---

    fun limits(done: (StarLimits?, String?) -> Unit) = talks.ask(done) { stars.limits() }
    fun create(name: String, kind: StarKind, done: (Star?, String?) -> Unit) = talks.ask(done) { stars.create(name, kind) }
    fun invites(starId: String, done: (List<StarInvite>?, String?) -> Unit) = talks.ask(done) { stars.invites(starId) }
    /** hours и uses — null, если без срока и без счёта. */
    fun invite(starId: String, hours: Int?, uses: Int?, done: (StarInvite?, String?) -> Unit) = talks.ask(done) { stars.invite(starId, hours, uses) }
    fun revoke(starId: String, invite: StarInvite, done: (Unit?, String?) -> Unit) = talks.ask(done) { stars.revoke(starId, invite) }
    fun link(invite: StarInvite) = stars.link(invite)
    /** Код из ссылки-приглашения; null — это не она. */
    fun code(text: String): String? = StarInvite.code(text)
    /** То же для ссылки, которую нажали: только нашего сайта. */
    fun own(link: String): String? = if (link.startsWith(stars.link(""))) StarInvite.code(link) else null
    fun preview(code: String, done: (InvitePreview?, String?) -> Unit) = talks.ask(done) { stars.preview(code) }
    fun join(code: String, done: (Star?, String?) -> Unit) = talks.ask(done) { stars.join(code) }
    fun createSatellite(starId: String, name: String, announcement: Boolean, done: (Channel?, String?) -> Unit) = talks.ask(done) { stars.createSatellite(starId, name, announcement) }
    /** kind и этаж бывают только в рабочей Звезде. */
    fun createRoom(starId: String, name: String, kind: RoomKind?, byInvite: Boolean, floorId: String?, done: (Channel?, String?) -> Unit) = talks.ask(done) {
        stars.createRoom(starId, name, kind, byInvite, floorId).also { made -> made.floorId?.let { stars.chooseFloor(starId, it) } }
    }

    // --- задачи ---

    /** Зовёт сразу и потом каждый раз, когда в задачах Звезды что-то изменилось или вернулась связь. */
    fun watchTasks(starId: String, onEach: () -> Unit): Watch = Watch(talks.screens.launch { merge(stars.tasksChanged.filter { it == starId }.map { }, account.connected.filter { it }.map { }).onStart { emit(Unit) }.collect { onEach() } })
    fun tasks(starId: String, mine: Boolean, after: StarTask?, done: (StarTasks?, String?) -> Unit) = talks.ask(done) { stars.tasks(starId, mine, after) }
    fun task(starId: String, id: String, done: (TaskView?, String?) -> Unit) = talks.ask(done) { TaskView(stars.task(starId, id), stars.taskTime(starId, id)) }
    /** request — метка против повторов: после обрыва с той же меткой второй задачи не будет. */
    fun createTask(starId: String, request: String, draft: TaskDraft, done: (StarTask?, String?) -> Unit) = talks.ask(done) { stars.createTask(starId, request, draft) }
    fun editTask(before: StarTask, draft: TaskDraft, done: (StarTask?, String?) -> Unit) = talks.ask(done) { stars.editTask(before, draft) }
    fun setStatus(task: StarTask, status: String, done: (StarTask?, String?) -> Unit) = talks.ask(done) { stars.setTaskStatus(task, status) }
    fun setEstimate(task: StarTask, hours: Int?, done: (StarTask?, String?) -> Unit) = talks.ask(done) { stars.setTaskEstimate(task, hours) }
    fun logTime(task: StarTask, request: String, minutes: Int, comment: String, done: (Unit?, String?) -> Unit) = talks.ask(done) { stars.logTime(task, request, minutes, comment); Unit }
    fun deleteTime(task: StarTask, entry: TaskTime, done: (Unit?, String?) -> Unit) = talks.ask(done) { stars.deleteTime(task, entry); Unit }

    // --- брони Комнат ---

    fun watchBookings(starId: String, onEach: () -> Unit): Watch = Watch(talks.screens.launch { merge(stars.bookingsChanged.filter { it == starId }.map { }, account.connected.filter { it }.map { }).onStart { emit(Unit) }.collect { onEach() } })
    /** Брони всей Звезды за дни от from до to включительно. */
    fun bookings(starId: String, from: Long, to: Long, done: (List<Booking>?, String?) -> Unit) = talks.ask(done) { stars.bookings(starId, RoomDays.instant(from, 0), RoomDays.instant(to, RoomDays.DAY)) }
    fun book(starId: String, roomId: String, draft: BookingDraft, done: (Unit?, String?) -> Unit) = talks.ask(done) { stars.book(starId, roomId, draft.title, draft.starts, draft.ends, draft.attendees, draft.record); Unit }
    /** scope — каким встречам серии; день меняется только у одной. */
    fun rebook(starId: String, booking: Booking, draft: BookingDraft, scope: SeriesScope, done: (Unit?, String?) -> Unit) = talks.ask(done) { stars.rebook(starId, booking, draft.title, draft.starts, draft.ends, draft.attendees, draft.record, scope); Unit }
    fun cancelBooking(starId: String, booking: Booking, scope: SeriesScope, done: (Unit?, String?) -> Unit) = talks.ask(done) { stars.cancel(starId, booking, scope); Unit }
    /** remind — минуты до начала; null — как обычно. */
    fun remindBooking(starId: String, booking: Booking, remind: List<Int>?, scope: SeriesScope, done: (Unit?, String?) -> Unit) = talks.ask(done) { stars.remind(starId, booking, remind, scope); Unit }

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
            if (poll == null && m.lfg == null && replies == 0) null else m.id to StarPart(
                poll, poll?.options.orEmpty().map { o -> o.voters.map { people[it]?.title ?: "Бывший участник" } },
                poll != null && !poll.closed && (poll.createdBy == account.myId || star.isStaff), replies, if (root == null) m.threadUnread else 0,
                m.lfg?.let { lfg -> GatheringPart(lfg, lfg.members.map { people[it]?.title ?: "Бывший участник" }, account.myId in lfg.members, lfg.organizedBy(account.myId) || star.isStaff, star.myRole != "visitor", star.isWork) },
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
                star.rules?.takeIf { !star.rulesAccepted }, "delete_messages" in star.permissions && channel.sharedFrom == null, if (root == null) null else feed.followed, root == null && channel.sharedFrom == null,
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
    fun createPoll(question: String, options: List<String>, multiple: Boolean, anonymous: Boolean, minutes: Int?, done: (Unit?, String?) -> Unit) =
        talks.ask(done) { stars.createPoll(starId, channelId, question, options, multiple, anonymous, minutes); Unit }
    /** Пустой список — снять свой голос. */
    fun vote(message: Message, options: List<Int>) = on(message) { stars.vote(it, options) }
    fun closePoll(message: Message) = on(message) { stars.closePoll(it) }
    fun gathering(message: Message, step: GatheringStep) = on(message) { stars.gathering(it, step) }
    fun remindGathering(message: Message, remind: List<Int>?, done: (Unit?, String?) -> Unit) = talks.ask(done) { stars.remind(original(message) ?: throw IllegalStateException("Сбора больше нет"), remind) }
    fun follow(on: Boolean) { root?.let { talks.attempt { stars.follow(starId, channelId, it, on) } } }

    private fun replies(n: Int) = "$n " + when { n % 100 in 11..14 -> "ответов"; n % 10 == 1 -> "ответ"; n % 10 in 2..4 -> "ответа"; else -> "ответов" }
}

const val SATELLITE = "satellite"
