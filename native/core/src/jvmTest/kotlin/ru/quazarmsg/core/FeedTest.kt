package ru.quazarmsg.core

import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.ChatMember
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.Reaction
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.chat.Feed
import ru.quazarmsg.core.chat.FeedRow
import ru.quazarmsg.core.chat.LineMark
import ru.quazarmsg.core.chat.OutboxItem
import ru.quazarmsg.core.chat.StarPart
import ru.quazarmsg.core.chat.StarParts
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

class FeedTest {
    private val me = User("me", "me", "Я"); private val ira = User("ira", "ira", "Ирина")
    private val chat = Chat("c", "direct", createdAt = "2027-01-01T08:00:00Z", members = listOf(ChatMember(me), ChatMember(ira)))
    private fun message(id: String, who: String, at: String, text: String = id, status: String = "sent") = Message(id, "c", who, text, status, createdAt = at)
    /** Москва: день меняется в 21:00 UTC. */
    private val feed = Feed("me") { at -> ((kotlin.time.Instant.parse(at).epochSeconds + 3 * 3600) / 86_400).toInt() }

    @Test fun daysAndRuns() {
        val messages = listOf(
            message("1", "ira", "2027-01-01T20:58:00Z"), message("2", "ira", "2027-01-01T20:59:00Z"),
            message("3", "ira", "2027-01-01T21:01:00Z"), message("4", "me", "2027-01-01T21:02:00Z", status = "read"),
        )
        val rows = feed.rows(chat, messages, listOf(OutboxItem("q", "c", "**потом**", "2027-01-01T21:03:00Z")))
        assertEquals(listOf("q", "4", "3", "2", "1"), rows.filterIsInstance<FeedRow.Bubble>().map { it.key })
        assertEquals(listOf(3, 6), rows.indices.filter { rows[it] is FeedRow.Day }, "день стоит над своим первым сообщением")
        val bubbles = rows.filterIsInstance<FeedRow.Bubble>().associateBy { it.key }
        assertTrue(bubbles.getValue("2").joined && !bubbles.getValue("1").tail && bubbles.getValue("2").tail)
        assertTrue(!bubbles.getValue("3").joined, "новый день начинает ряд заново")
        assertEquals(listOf(LineMark.Waiting, LineMark.Read, null), listOf("q", "4", "3").map { bubbles.getValue(it).mark })
        assertNull(bubbles.getValue("1").author, "в личном чате имя не нужно")
    }

    @Test fun unchangedRowsStayTheSame() {
        val first = message("1", "ira", "2027-01-01T10:00:00Z"); val second = message("2", "me", "2027-01-01T11:00:00Z")
        val before = feed.rows(chat, listOf(first, second), emptyList())
        val after = feed.rows(chat, listOf(first.copy(reactions = listOf(Reaction("me", "👍"), Reaction("ira", "👍"))), second), emptyList())
        assertSame(before[0], after[0])
        assertEquals(2, (after[1] as FeedRow.Bubble).reactions.single().count)
        assertTrue((after[1] as FeedRow.Bubble).reactions.single().mine)
    }

    @Test fun satellite() {
        val messages = listOf(message("1", "ira", "2027-01-01T10:00:00Z"), message("2", "ira", "2027-01-01T10:01:00Z"), message("3", "ira", "2027-01-01T10:02:00Z"), message("4", "me", "2027-01-01T10:03:00Z"))
        val rows = feed.rows(chat.copy(type = "group"), messages, emptyList(), StarParts(mapOf("3" to StarPart(replies = 2)), setOf("2"), "3 ответа"))
        assertEquals(listOf("4", "3", "2", "under-root", "1"), rows.map { it.key }.dropLast(1))
        assertEquals("3 ответа", (rows[3] as FeedRow.Note).text)
        val third = rows[1] as FeedRow.Bubble
        assertEquals(listOf("Ирина", false, 2), listOf(third.author, third.joined, third.star?.replies), "после служебной строки ряд начинается заново")
        assertNull((rows[0] as FeedRow.Bubble).mark, "в Спутнике галочек нет")
    }

    @Test fun lines() {
        val last = message("1", "me", "2027-01-01T10:00:00Z", "*привет*", "delivered")
        val line = feed.lines(listOf(chat.copy(lastMessage = last, unreadCount = 2)), emptyList(), true, emptyMap(), mapOf("c" to setOf("ira"))).single()
        assertEquals(listOf("Ирина", "Вы: привет", LineMark.Delivered, 2, true), listOf(line.title, line.preview, line.mark, line.unread, line.typing))
        assertTrue(line.matches("@IRA") && line.matches("ири") && !line.matches("борис"))
        val waiting = feed.lines(listOf(chat.copy(lastMessage = last)), listOf(OutboxItem("q", "c", "ещё", "2027-01-01T10:01:00Z", error = "нет")), false, emptyMap(), mapOf("c" to setOf("ira"))).single()
        assertEquals(listOf("Вы: ещё", LineMark.Failed, false), listOf(waiting.preview, waiting.mark, waiting.typing))
        assertEquals("Сообщений пока нет", feed.lines(listOf(chat), emptyList(), true, emptyMap(), emptyMap()).single().preview)
    }
}
