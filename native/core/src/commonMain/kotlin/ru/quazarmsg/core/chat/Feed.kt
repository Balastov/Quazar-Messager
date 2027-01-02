package ru.quazarmsg.core.chat

import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.Presence
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.star.Gathering
import ru.quazarmsg.core.star.Poll

/** Что стоит у времени последнего сообщения. */
enum class LineMark { Waiting, Failed, Sent, Delivered, Read }

/** Строка списка чатов, готовая к показу. */
data class ChatLine(
    val id: String, val type: String, val title: String,
    /** Собеседник в личном чате. */
    val person: User?,
    val online: Boolean, val typing: Boolean, val preview: String,
    val time: String?, val mark: LineMark?, val unread: Int,
) {
    fun matches(query: String): Boolean = query.trim().let { title.contains(it, ignoreCase = true) || person?.username?.contains(it.removePrefix("@"), ignoreCase = true) == true }
}

data class ReactionCount(val emoji: String, val count: Int, val mine: Boolean)

/** Чем сообщение Спутника отличается от сообщения чата. */
data class StarPart(
    val poll: Poll? = null,
    /** Имена за каждый вариант открытого опроса. */
    val voters: List<List<String>> = emptyList(),
    /** Опрос можно закрыть. */
    val closable: Boolean = false,
    /** Ответы в ветке и новые среди них. */
    val replies: Int = 0, val fresh: Int = 0,
    val gathering: GatheringPart? = null,
)

/** Сбор группы: names — кто записался; manager — может начать, отменить и настроить; member — не гость по ссылке. */
data class GatheringPart(val lfg: Gathering, val names: List<String>, val joined: Boolean, val manager: Boolean, val member: Boolean, val work: Boolean)

/** notes — служебные строки («Вера теперь в Звезде»); underRoot — строка под корнем открытой ветки. */
data class StarParts(val parts: Map<String, StarPart> = emptyMap(), val notes: Set<String> = emptySet(), val underRoot: String? = null)

/** Лента чата, готовая к показу. */
sealed interface FeedRow {
    val key: String
    /** at — время первого сообщения этого дня. */
    data class Day(override val key: String, val at: String) : FeedRow
    /** Строка посередине ленты. */
    data class Note(override val key: String, val text: String) : FeedRow
    data class Bubble(
        /** Номер сообщения, а у стоящего в очереди — номер в ней. */
        override val key: String,
        val opened: Opened,
        /** Размеченный текст сообщения или подпись к вложению. */
        val blocks: List<Block>,
        val mine: Boolean, val createdAt: String,
        /** null — ещё в очереди отправки. */
        val message: Message? = null,
        /** Имя над сообщением — в группах, у первого подряд. */
        val author: String? = null,
        val replyAuthor: String? = null, val replyPreview: String? = null,
        /** Сообщение того же автора чуть раньше: отступ меньше. */
        val joined: Boolean = false,
        /** Последнее подряд: уголок у края острый. */
        val tail: Boolean = true,
        val mark: LineMark? = null,
        /** Почему не ушло. */
        val error: String? = null,
        val reactions: List<ReactionCount> = emptyList(),
        val star: StarPart? = null,
    ) : FeedRow {
        /** Текст, который можно скопировать. */
        val text: String? get() = when (val c = opened.content) { is Content.Text -> c.text; is Content.Photos -> c.caption.ifBlank { null }; is Content.File -> c.caption.ifBlank { null }; else -> null }
    }
}

/** Раскладывает чаты и сообщения для экрана. dayOf — номер дня в поясе телефона; null — время не разобрать. */
class Feed(private val myId: String, private val dayOf: (String) -> Int?) {
    private class Read(val opened: Opened) {
        val preview by lazy(LazyThreadSafetyMode.NONE) { opened.content.preview() }
        val blocks by lazy(LazyThreadSafetyMode.NONE) {
            val text = when (val c = opened.content) { is Content.Text -> c.text; is Content.Photos -> c.caption; is Content.File -> c.caption; else -> "" }
            if (text.isBlank()) emptyList() else Markup.parse(text)
        }
    }

    /** Разбор сообщений помним, пока они на экране: лента пересобирается от каждой галочки. */
    private var read = HashMap<String, Read>()
    private var rows = HashMap<String, FeedRow>()

    private fun remember(payloads: HashMap<String, Read>, payload: String) = payloads.getOrPut(payload) { read[payload] ?: Read(Payloads.open(payload)) }

    fun lines(chats: List<Chat>, outbox: List<OutboxItem>, connected: Boolean, presence: Map<String, Presence>, typing: Map<String, Set<String>>): List<ChatLine> {
        val seen = HashMap<String, Read>()
        val lines = chats.map { chat ->
            val peer = chat.peer(myId)
            val pending = outbox.lastOrNull { it.chatId == chat.id }
            val last = chat.lastMessage
            val text = (pending?.text ?: last?.payload)?.let { remember(seen, it).preview }
            ChatLine(
                chat.id, chat.type, chat.title(myId), peer,
                online = connected && presence[peer?.id]?.online == true, typing = connected && !typing[chat.id].isNullOrEmpty(),
                preview = when {
                    text == null -> "Сообщений пока нет"
                    pending != null -> "Вы: $text"
                    chat.type == "saved" -> text
                    last?.senderId == myId -> "Вы: $text"
                    chat.type == "group" -> chat.members.firstOrNull { it.user.id == last?.senderId }?.let { "${it.user.title}: $text" } ?: text
                    else -> text
                },
                time = pending?.createdAt ?: last?.createdAt,
                mark = if (pending != null) (if (pending.error == null) LineMark.Waiting else LineMark.Failed) else if (last != null && last.senderId == myId && chat.type != "saved") mark(last) else null,
                unread = chat.unreadCount,
            )
        }
        read = seen
        return lines
    }

    /** Новые сверху: очередь отправки, затем сообщения; день стоит над своим первым сообщением. star — это лента Спутника. */
    fun rows(chat: Chat, messages: List<Message>, outbox: List<OutboxItem>, star: StarParts? = null): List<FeedRow> {
        val names = chat.members.associate { it.user.id to it.user.title }
        fun name(id: String?) = if (id == myId) "Вы" else names[id] ?: "Удалённый аккаунт"
        val seen = HashMap<String, Read>()
        val out = ArrayList<FeedRow>()
        var day: Int? = null
        var previous: Message? = null
        for (m in messages) {
            val at = dayOf(m.createdAt)
            if (at != null && at != day) { day = at; out += FeedRow.Day("day-$at", m.createdAt); previous = null }
            if (star != null && m.id in star.notes) { out += FeedRow.Note(m.id, remember(seen, m.payload).preview); previous = null; continue }
            val joined = previous != null && previous.senderId == m.senderId && (time(m.createdAt) - time(previous.createdAt)).inWholeMinutes < 5
            // Уголок — только у последнего из сообщений подряд.
            if (joined) out[out.lastIndex] = (out.last() as FeedRow.Bubble).copy(tail = false)
            val mine = m.senderId == myId
            val body = remember(seen, m.payload)
            out += FeedRow.Bubble(
                m.id, body.opened, body.blocks, mine, m.createdAt, m,
                author = if (chat.type == "group" && !mine && !joined) name(m.senderId) else null,
                replyAuthor = m.replyTo?.let { name(it.senderId) }, replyPreview = m.replyTo?.let { remember(seen, it.payload).preview },
                joined = joined, mark = if (mine && chat.type != "saved" && star == null) mark(m) else null,
                reactions = m.reactions.groupBy { it.payload }.map { (emoji, who) -> ReactionCount(emoji, who.size, who.any { it.userId == myId }) },
                star = star?.parts?.get(m.id),
            )
            previous = m
            if (star?.underRoot != null && m === messages.first()) { out += FeedRow.Note("under-root", star.underRoot); previous = null }
        }
        for (item in outbox) {
            val at = dayOf(item.createdAt)
            if (at != null && (day == null || at > day)) { day = at; out += FeedRow.Day("day-$at", item.createdAt) }
            val body = remember(seen, item.text)
            out += FeedRow.Bubble(
                item.clientId, body.opened, body.blocks, true, item.createdAt,
                replyAuthor = item.replyTo?.let { name(it.senderId) }, replyPreview = item.replyTo?.let { remember(seen, it.payload).preview },
                mark = if (item.error == null) LineMark.Waiting else LineMark.Failed, error = item.error,
            )
        }
        out.reverse()
        read = seen
        // Не изменившиеся строки — прежние объекты: экран их не перерисовывает.
        val kept = HashMap<String, FeedRow>()
        return out.map { row -> (rows[row.key]?.takeIf { it == row } ?: row).also { kept[row.key] = it } }.also { rows = kept }
    }

    private fun mark(m: Message) = when (m.status) { Message.READ -> LineMark.Read; Message.DELIVERED -> LineMark.Delivered; else -> LineMark.Sent }
}
