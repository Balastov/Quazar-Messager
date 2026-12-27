package ru.quazarmsg.core

import ru.quazarmsg.core.star.Reminders
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.time.Duration.Companion.hours
import kotlin.time.Instant

/** Подписи — как на сайте (web/src/components/constellation/__tests__/remind.test.ts). */
class RemindersTest {
    @Test fun labels() {
        assertEquals(
            listOf("В момент начала", "За 1 минуту", "За 10 минут", "За 22 минуты", "За 1 час", "За 1 ч 30 мин", "За 2 часа", "За 5 часов", "За сутки", "За 2 дня", "За 5 дней"),
            listOf(0, 1, 10, 22, 60, 90, 120, 300, 1440, 2880, 7200).map(Reminders::label),
        )
        assertEquals("за сутки, за 1 час и в момент начала", Reminders.describe(listOf(0, 60, 1440)))
        assertEquals("не напоминать", Reminders.describe(emptyList()))
    }

    @Test fun missed() {
        val now = Instant.parse("2026-12-26T09:00:00Z")
        assertEquals(listOf(1440), Reminders.missed(listOf(1440, 60, 0), now + 2.hours, now))
        assertEquals(emptyList(), Reminders.missed(listOf(10), now - 1.hours, now))
    }
}
