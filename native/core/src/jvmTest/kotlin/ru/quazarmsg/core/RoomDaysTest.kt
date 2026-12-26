package ru.quazarmsg.core

import ru.quazarmsg.core.star.Booking
import ru.quazarmsg.core.star.RoomDays
import ru.quazarmsg.core.star.Slot
import ru.quazarmsg.core.star.Span
import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.time.Instant

/** Правила — как на сайте (web/src/components/constellation/__tests__/calendar.test.ts). */
class RoomDaysTest {
    private fun msk(text: String) = Instant.parse("$text:00+03:00")
    private fun day(text: String) = LocalDate.parse(text).toEpochDay()
    private val now = msk("2026-12-23T13:20")
    private val today = day("2026-12-23")
    private fun booking(from: String, to: String) = Booking(from, "r1", "Встреча", msk(from).toString(), msk(to).toString())
    private val slots = RoomDays.slots(listOf(booking("2026-12-23T15:00", "2026-12-23T16:30"), booking("2026-12-23T13:00", "2026-12-23T14:00")), today)

    @Test fun moscow() {
        val late = Instant.parse("2026-12-22T21:30:00Z")
        assertEquals(today to 30, RoomDays.day(late) to RoomDays.minutes(late))
        assertEquals(Instant.parse("2026-12-22T22:30:00Z"), RoomDays.instant(today, 90))
        assertEquals(day("2026-12-21"), RoomDays.week(day("2026-12-27")).first())
        assertEquals(day("2027-01-03"), RoomDays.week(day("2027-01-01")).last())
        assertEquals(listOf("9:05", "24:00", "0:30"), listOf(545, 1440, 1470).map { RoomDays.clock(it) })
        assertEquals(listOf("45 мин", "2 ч", "1 ч 30 мин"), listOf(45, 120, 90).map(RoomDays::duration))
    }

    @Test fun overMidnight() {
        val night = listOf(booking("2026-12-23T23:00", "2026-12-24T01:00"))
        assertEquals(listOf(Span(1380, 1440)), RoomDays.slots(night, today).map(Slot::span))
        assertEquals(listOf(Span(0, 60)), RoomDays.slots(night, today + 1).map(Slot::span))
        assertEquals(emptyList(), RoomDays.slots(night, today + 2))
    }

    @Test fun free() {
        assertEquals(listOf(Span(840, 900), Span(990, 1200)), RoomDays.free(slots, today, now))
        assertEquals(emptyList(), RoomDays.free(emptyList(), today - 1, now))
        assertEquals(listOf(RoomDays.WORK), RoomDays.free(emptyList(), today + 60, now))
        assertEquals(emptyList(), RoomDays.free(emptyList(), today + 61, now))
    }

    @Test fun pick() {
        assertEquals(Span(990, 1050), RoomDays.pick(slots, today, now, 1000))
        assertEquals(Span(870, 900), RoomDays.pick(slots, today, now, 875))
        assertEquals(Span(840, 900), RoomDays.pick(slots, today, now, 845, 1100))
        assertEquals(Span(990, 1110), RoomDays.pick(slots, today, now, 1100, 700))
        assertEquals(Span(480, 960), RoomDays.pick(emptyList(), today + 1, now, 480, 1300))
        assertEquals(Span(825, 1305), RoomDays.pick(emptyList(), today + 1, now, 1300, 100))
        assertNull(RoomDays.pick(slots, today, now, 930))
        assertNull(RoomDays.pick(slots, today, now, 600))
        assertNull(RoomDays.pick(emptyList(), today - 1, now, 600, 700))
    }
}
