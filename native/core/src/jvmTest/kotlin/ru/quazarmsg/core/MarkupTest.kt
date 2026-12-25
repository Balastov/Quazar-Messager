package ru.quazarmsg.core

import ru.quazarmsg.core.chat.Block
import ru.quazarmsg.core.chat.Mark
import ru.quazarmsg.core.chat.Markup
import ru.quazarmsg.core.chat.Span
import kotlin.test.Test
import kotlin.test.assertEquals

class MarkupTest {
    @Test fun marks() {
        assertEquals(listOf(Span("до "), Span("жирный", setOf(Mark.Bold)), Span(" и "), Span("курсив", setOf(Mark.Italic))), Markup.inline("до **жирный** и *курсив*"))
        assertEquals(listOf(Span("a "), Span("b", setOf(Mark.Bold, Mark.Italic))), Markup.inline("a **_b_**"))
        assertEquals(listOf(Span("*x*", setOf(Mark.Code))), Markup.inline("`*x*`"))
    }

    @Test fun arithmeticAndNamesStayText() {
        for (text in listOf("2 * 3 * 4", "snake_case_name", "5*6*7", "** пусто **", "`не закрыт", "~")) assertEquals(listOf(Span(text)), Markup.inline(text))
    }

    @Test fun links() {
        assertEquals(listOf(Span("см. "), Span("https://a.ru/x_y_z", setOf(Mark.Link)), Span(".")), Markup.inline("см. https://a.ru/x_y_z."))
        assertEquals(listOf(Span("("), Span("https://a.ru/b", setOf(Mark.Link)), Span(")")), Markup.inline("(https://a.ru/b)"))
        assertEquals(listOf(Span("https://ru.wikipedia.org/wiki/A_(b)", setOf(Mark.Link))), Markup.inline("https://ru.wikipedia.org/wiki/A_(b)"))
        // Код приглашения случайный и порой кончается на «_» или «-».
        val invite = "https://a.ru/invite/Ab3_dE-9xYz_"
        assertEquals(listOf(Span("зову: "), Span(invite, setOf(Mark.Link)), Span(".")), Markup.inline("зову: $invite."))
        assertEquals(listOf(Span(invite, setOf(Mark.Link))), Markup.inline(invite))
        assertEquals(listOf(Span(invite, setOf(Mark.Bold, Mark.Link))), Markup.inline("**$invite**"))
    }

    @Test fun blocks() {
        val blocks = Markup.parse("Привет\n> цитата\n> ещё\n- раз\n  - два\n1. три\n```kotlin\nval x = 1\n```\nконец")
        assertEquals(listOf("Paragraph", "Quote", "Items", "Items", "Code", "Paragraph"), blocks.map { it::class.simpleName })
        assertEquals(listOf(0, 1), (blocks[2] as Block.Items).items.map { it.depth })
        assertEquals("val x = 1", (blocks[4] as Block.Code).text)
        assertEquals("Привет\nцитата\nещё\nраз\nдва\n1. три\nval x = 1\nконец", Markup.plain("Привет\n> цитата\n> ещё\n- раз\n  - два\n1. три\n```kotlin\nval x = 1\n```\nконец"))
    }

    @Test fun hostileInputIsQuick() {
        Markup.parse("> ".repeat(5_000) + "x")
        Markup.parse("**a ".repeat(2_000))
        Markup.parse("`".repeat(10_000) + "a")
    }
}
