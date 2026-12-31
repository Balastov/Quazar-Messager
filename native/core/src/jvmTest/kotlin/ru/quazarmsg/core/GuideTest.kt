package ru.quazarmsg.core

import ru.quazarmsg.core.guide.GuidePerson
import ru.quazarmsg.core.guide.GuideRoom
import ru.quazarmsg.core.guide.GuideState
import ru.quazarmsg.core.guide.QueueEntry
import ru.quazarmsg.core.guide.sameName
import ru.quazarmsg.core.guide.splitNames
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class GuideTest {
    @Test fun names() {
        assertTrue(sameName("Соня", " соня Петрова"))
        assertTrue(sameName("Семён", "Семен"))
        // Однофамильцы и тёзки с разными фамилиями — разные люди: о них переспросим.
        assertFalse(sameName("Соня Петрова", "Соня Иванова"))
        assertFalse(sameName("Соня", "Петя"))
        assertEquals(listOf("Соня", "Ирина Петрова"), splitNames(" Соня, Ирина   Петрова,, Соня"))
    }

    @Test fun queue() {
        val sonya = GuidePerson("p1", "Соня")
        val state = GuideState(rooms = listOf(GuideRoom("r1", listOf(sonya)), GuideRoom("r2", listOf(sonya, GuidePerson("p2", "Аня"))), GuideRoom("r3")), queue = listOf(
            QueueEntry("1", "Соня", "r1", known = true, reason = "schedule"), QueueEntry("2", "Аня", "r2", known = true), QueueEntry("3", "Некто"),
        ), nextId = "1")
        assertEquals("Соня", state.next?.name)
        assertEquals(listOf(false, true, true), state.queue.map { it.offSchedule })
        assertEquals(listOf("2", "3"), state.asking("r2").map { it.id })
        assertEquals(listOf("Аня", "Соня"), state.pupils().map { it.first.name })
        assertTrue(state.isArchive("r3") && !state.isArchive("r1") && !state.isArchive("нет такой"))
    }
}
