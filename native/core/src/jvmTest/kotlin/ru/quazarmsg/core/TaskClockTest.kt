package ru.quazarmsg.core

import ru.quazarmsg.core.star.TaskClock
import ru.quazarmsg.core.star.TaskTime
import kotlin.test.Test
import kotlin.test.assertEquals

/** Те же случаи, что у сайта в taskHours.test.ts. */
class TaskClockTest {
    @Test fun estimate() {
        assertEquals(listOf(16, 4, 20, null, null), listOf("2" to "", "" to "4", "1" to "12", "" to "", "0" to "0").map { (d, h) -> TaskClock.estimate(d, h) })
        assertEquals(listOf("2" to "4", "2" to "", "" to ""), listOf(20, 16, null).map(TaskClock::fields))
        assertEquals(listOf("2 д 4 ч", "2 д", "3 ч"), listOf(20, 16, 3).map(TaskClock::estimateText))
    }

    @Test fun spent() {
        assertEquals(listOf(90, 45), listOf(TaskClock.minutes("1", "30"), TaskClock.minutes("", "45")))
        assertEquals(listOf("1 ч 30 мин", "2 ч", "5 мин", "0 мин"), listOf(90, 120, 5, 0).map(TaskClock::spentText))
        assertEquals("12", TaskClock.digits("1а2-34", 2))
        val entries = listOf("a" to 10, "b" to 30, "a" to 5).mapIndexed { i, (who, minutes) -> TaskTime("$i", minutes, "", who) }
        assertEquals(listOf<Pair<String?, Int>>("b" to 30, "a" to 15), TaskClock.byPerson(entries))
    }
}
