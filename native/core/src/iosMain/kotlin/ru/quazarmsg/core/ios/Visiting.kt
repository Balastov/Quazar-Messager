package ru.quazarmsg.core.ios

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.transform
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import platform.Foundation.NSData
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.ChatMember
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.chat.ChatLine
import ru.quazarmsg.core.chat.Feed
import ru.quazarmsg.core.chat.KeyStatus
import ru.quazarmsg.core.chat.OutboxItem
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.chat.StarParts
import ru.quazarmsg.core.chat.VideoMeta
import ru.quazarmsg.core.guide.Board
import ru.quazarmsg.core.guide.BoardItem
import ru.quazarmsg.core.guide.RoomBoard
import ru.quazarmsg.core.guide.SavedVisit
import ru.quazarmsg.core.guide.Visit
import ru.quazarmsg.core.guide.Visits
import ru.quazarmsg.core.star.StarFeed

/** Комнату закрыли или это уже другой человек. */
private fun Visit.lost(channelId: String) = info != null && me == null || state?.let { s -> s.rooms.none { it.channelId == channelId } } == true

/** «Путеводная» глазами ученика для Swift. Событий сервер ему не шлёт: пока смотрят (watch), спрашиваем сами. */
class VisitDesk internal constructor(private val talks: Talks) {
    private val account get() = talks.account
    private val visits get() = account.visits

    /** К каким учителям ходим; последний — первым. */
    fun watchSaved(onEach: (List<SavedVisit>) -> Unit): Watch = visits.saved.let { with(talks) { it.watch(onEach) } }

    /** Экран ссылки, её чат или доска открыты. */
    fun watch(code: String, onEach: (Visit) -> Unit): Watch {
        val now: Flow<Visit> = visits.all.map { it[code] ?: Visit(code) }
        val shown = with(talks) { now.watch(onEach) }
        return Watch(talks.screens.launch { try { withContext(Dispatchers.Default) { visits.follow(code) } } finally { shown.stop() } })
    }

    /** Учитель впустил по этой ссылке: спросить микрофон и позвать join. */
    fun watchAdmitted(onEach: (String) -> Unit): Watch = Watch(talks.screens.launch { visits.admitted.filterNotNull().collect { visits.taken(); onEach(it) } })
    fun join(code: String, speak: Boolean) = visits.join(code, speak)

    /** Код из ссылки учителя, вставленной человеком. */
    fun code(text: String): String? = Visits.code(text)
    /** То же для ссылки, которую нажали: только нашего сайта. */
    fun own(link: String): String? = visits.own(link)

    fun choose(code: String, name: String, done: (Unit?, String?) -> Unit) = talks.ask(done) { visits.choose(code, name) }
    fun introduce(code: String, name: String, other: Boolean, done: (Unit?, String?) -> Unit) = talks.ask(done) { visits.introduce(code, name, other) }
    fun enter(code: String, done: (Unit?, String?) -> Unit) = talks.ask(done) { visits.enter(code) }
    fun giveUp(code: String, done: (Unit?, String?) -> Unit) = talks.ask(done) { visits.giveUp(code) }
    fun notMe(code: String) = visits.notMe(code)
    fun pick(code: String, channelId: String) = visits.pick(code, channelId)
    fun away(code: String) = visits.away(code)
    fun forget(code: String) = visits.forget(code)
    fun lost(visit: Visit, channelId: String): Boolean = visit.lost(channelId)

    fun talk(code: String, channelId: String): Talk = VisitTalk(talks, code, channelId)
    fun board(code: String, channelId: String): Slate? = visits.board(code, channelId)?.let { Slate(talks, it) }
}

/** Чат Комнаты ученика: писать и прикреплять, остальное — у участников Звезды. */
internal class VisitTalk(private val talks: Talks, private val code: String, private val channelId: String) : Talk {
    private val account get() = talks.account
    private val visits get() = account.visits
    override val album = 1

    private object Gone

    override fun watch(onEach: (ChatView?) -> Unit): Watch {
        var rows: Pair<String, Feed>? = null
        val now: Flow<ChatView?> = combine(visits.all, visits.feed(code, channelId), visits.pending, account.connected, account.keys) { all, feed, pending, connected, keys ->
            val visit = all[code] ?: Visit(code)
            val me = visit.me
            when {
                visit.lost(channelId) -> Gone
                me == null -> null
                else -> {
                    val mine = rows?.takeIf { it.first == me.identity } ?: (me.identity to Feed(me.identity, talks::day)).also { rows = it }
                    view(mine.second, visit, feed, pending.filter { it.chatId == channelId }, connected, keys)
                }
            }
        }.transform { if (it === Gone) emit(null) else if (it != null) emit(it as ChatView) }
        return with(talks) { now.watch(onEach) }
    }

    private fun view(rows: Feed, visit: Visit, feed: StarFeed, pending: List<OutboxItem>, connected: Boolean, keys: KeyStatus): ChatView {
        val people = LinkedHashMap<String, User>()
        for (m in feed.messages) { m.replyTo?.sender?.let { people[it.id] = it }; m.sender?.let { people[it.id] = it } }
        return ChatView(
            ChatLine(channelId, SATELLITE, "Ваша Комната", null, online = false, typing = false, preview = "", time = null, mark = null, unread = 0),
            encrypted = false, members = 0, typing = null, presence = null, trust = null, keys = keys, connected = connected,
            rows = rows.rows(
                Chat(channelId, "group", "Ваша Комната", "", members = people.values.map { ChatMember(it) }), feed.messages.map { it.asMessage() },
                pending.map { it.copy(text = Payloads.encodeText(it.text)) }, StarParts(),
            ),
            loading = feed.loading, complete = feed.complete, error = feed.error,
            satellite = SatelliteView(visit.state?.teacher ?: visit.info?.teacher.orEmpty(), SatelliteKind.Room, closed = null, rules = null, moderator = false, followed = null, pollable = false, visit = true),
        )
    }

    override fun enter() = visits.reads(code, channelId, true)
    override fun leave() = visits.reads(code, channelId, false)
    override fun loadOlder() = talks.attempt { visits.loadOlder(code, channelId) }

    override fun send(text: String, replyTo: Message?) = talks.attempt { visits.send(code, channelId, text) }
    override fun retry(key: String) = talks.attempt { visits.retry(code, channelId, key) }
    override fun discard(key: String) = visits.discard(key)
    override fun sendPhotos(shots: List<Shot>, caption: String, replyTo: Message?, done: (String?) -> Unit) = talks.ship(done) {
        val photo = shots.single().file()
        visits.sendFile(code, channelId, photo.bytes, "Фото.jpg", photo.mime, caption)
    }
    override fun sendFile(data: NSData, name: String, mime: String, video: VideoMeta?, cover: Shot?, replyTo: Message?, done: (String?) -> Unit) =
        talks.ship(done) { visits.sendFile(code, channelId, data.toBytes(), name, mime) }

    // Этого ученику сервер не даёт, и экран не предлагает.
    override fun watchSearch(query: String, onEach: (Findings) -> Unit): Watch { onEach(Findings(emptyList(), complete = true)); return Watch(talks.screens.launch { awaitCancellation() }) }
    override fun deeper(done: (String?) -> Unit) = done(null)
    override fun reach(id: String, done: (String?) -> Unit) = done(null)
    override fun sendSticker(pack: String, id: String, replyTo: Message?) = Unit
    override fun typing() = Unit
    override fun edit(message: Message, text: String) = Unit
    override fun delete(message: Message) = Unit
    override fun hide(message: Message) = Unit
    override fun react(message: Message, emoji: String) = Unit
    override fun sendVoice(data: NSData, seconds: Double, levels: List<Int>, replyTo: Message?, done: (String?) -> Unit) = done("В Звёздах голосовых нет")
}

/** Общая доска Комнаты глазами Swift: одна для учителя, ученика и участников обычной Звезды. */
class Slate internal constructor(private val talks: Talks, private val board: RoomBoard) {
    val me: String get() = board.myId

    /** Пока смотрят, доска обновляется. */
    fun watch(onEach: (Board) -> Unit): Watch {
        val shown = board.now.let { with(talks) { it.watch(onEach) } }
        return Watch(talks.screens.launch { try { withContext(Dispatchers.Default) { board.follow() } } finally { shown.stop() } })
    }

    fun fresh(kind: String, color: String): BoardItem = BoardItem.new(kind, color, board.myId)
    /** Та же заметка с другим содержанием. */
    fun rewritten(item: BoardItem, kind: String, color: String, text: String): BoardItem = item.copy(kind = kind, color = color, text = text.trim().take(BoardItem.MAX_TEXT))
    fun put(item: BoardItem) = board.put(item)
    fun remove(item: BoardItem) = board.remove(item)
    fun undo() = board.undo()
    fun clear() = board.clear()
    /** again — не вышло, и человек повторяет сознательно: пишем поверх того, что на доске теперь. */
    fun save(item: BoardItem, again: Boolean, done: (Unit?, String?) -> Unit) = talks.ask(done) {
        val now = if (again) board.now.value.items.firstOrNull { it.id == item.id } else null
        board.save(if (now != null) item.copy(revision = now.revision, x = now.x, y = now.y) else item)
    }
}
