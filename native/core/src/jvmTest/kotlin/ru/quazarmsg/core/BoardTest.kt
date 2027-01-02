package ru.quazarmsg.core

import ru.quazarmsg.core.guide.Board
import ru.quazarmsg.core.guide.BoardItem
import ru.quazarmsg.core.guide.BoardPage
import ru.quazarmsg.core.guide.BoardPoint
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class BoardTest {
    private val line = BoardItem("l", BoardItem.STROKE, revision = 1, points = listOf(BoardPoint(0.0, 0.0), BoardPoint(100.0, 0.0)), updatedBy = "me")
    private val note = BoardItem("n", BoardItem.NOTE, revision = 2, x = 200.0, y = 100.0, text = "Слово")

    @Test fun touches() {
        assertTrue(line.touched(BoardPoint(50.0, 9.0), 10.0))
        assertFalse(line.touched(BoardPoint(50.0, 20.0), 10.0))
        // Мимо конца линии, хотя на её продолжении.
        assertFalse(line.touched(BoardPoint(130.0, 0.0), 10.0))
        assertTrue(note.touched(BoardPoint(399.0, 219.0), 0.0))
        assertFalse(note.touched(BoardPoint(199.0, 150.0), 0.0))
    }

    @Test fun longLineFits() {
        var long = BoardItem("x", BoardItem.STROKE)
        for (i in 0..1999) long = long.through(BoardPoint(i % 1200.0, i * 0.3))
        assertTrue(long.points.size <= 500)
        assertEquals(BoardPoint(0.0, 0.0), long.points.first())
        assertEquals(799.0, long.points.last().x, 2.0)
        // Точка у правого края остаётся на доске.
        assertTrue(BoardItem("d", BoardItem.STROKE).through(BoardPoint(1200.0, 700.0)).finished().points.let { it.size == 2 && it.all { p -> p.x <= 1200 } })
    }

    @Test fun editsShowAtOnce() {
        val board = Board().loaded(BoardPage(listOf(note, line), true))
        assertEquals(listOf("l", "n"), board.items.map { it.id })
        val fresh = BoardItem("f", BoardItem.STROKE)
        val busy = board.sending("f", fresh).sending("l", null)
        assertEquals(listOf("n", "f"), busy.items.map { it.id })
        // Ответ, в котором правок ещё нет, их не отменяет.
        assertEquals(busy.items, busy.loaded(BoardPage(listOf(line, note), true)).items)
        assertEquals(listOf("l", "n"), busy.failed("l").failed("f").items.map { it.id })
        assertEquals(listOf("n", "f"), busy.saved("l", null).saved("f", fresh.copy(revision = 3)).items.map { it.id })
    }

    @Test fun eventsNeverGoBack() {
        val board = Board().loaded(BoardPage(listOf(line, note), true))
        // Событие о старой правке пришло после ответа о новой.
        assertEquals(board, board.arrived("n", note.copy(text = "Старое", revision = 1), 1))
        assertEquals("Новое", board.arrived("n", note.copy(text = "Новое", revision = 5), 5).items.last().text)
        assertEquals(listOf("l"), board.arrived("n", null, 3).items.map { it.id })
        // Доску очистили, но заметку успели поправить позже.
        assertEquals(listOf("n"), board.cleared(1).items.map { it.id })
        assertEquals(listOf("f"), board.sending("f", BoardItem("f", BoardItem.STROKE)).cleared(9).items.map { it.id })
    }
}
