package ru.quazarmsg.core.ios

import kotlin.time.Clock
import kotlin.time.Instant
import ru.quazarmsg.core.star.Booking
import ru.quazarmsg.core.star.Reminders
import ru.quazarmsg.core.star.RoomDays
import ru.quazarmsg.core.star.Span

/** Отрезок дня в минутах от его начала. */
data class Stretch(val from: Int, val to: Int) { val length get() = to - from }

/** Встреча внутри одного дня; mine — моя или меня позвали. */
data class DayMeeting(val booking: Booking, val from: Int, val to: Int, val live: Boolean, val past: Boolean, val mine: Boolean)

/** Что вписали в окно брони: day — московский день, from и length — минуты. */
data class BookingDraft(val title: String, val day: Long, val from: Int, val length: Int, val attendees: List<String>, val record: Boolean) {
    internal val starts get() = RoomDays.instant(day, from)
    internal val ends get() = RoomDays.instant(day, from + length)
}

/** Правила календаря (RoomDays) глазами Swift: «сейчас» он берёт сам, время везде московское. */
object BookingDays {
    private val now get() = Clock.System.now()

    fun today(): Long = RoomDays.day(now)
    fun minutes(): Int = RoomDays.minutes(now)
    fun openFrom(day: Long): Int = RoomDays.openFrom(day, now)
    fun far(day: Long) = day > today() + RoomDays.AHEAD

    fun meetings(all: List<Booking>, day: Long, me: String): List<DayMeeting> = now.let { now ->
        RoomDays.slots(all, day).map { DayMeeting(it.booking, it.span.from, it.span.to, live(it.booking, now), past(it.booking, now), it.booking.of(me)) }
    }
    fun isLive(b: Booking) = live(b, now)
    fun isPast(b: Booking) = past(b, now)
    private fun live(b: Booking, now: Instant) = b.starts.let { it != null && it <= now } && !past(b, now)
    private fun past(b: Booking, now: Instant) = b.ends.let { it != null && it <= now }

    fun free(all: List<Booking>, day: Long): List<Stretch> = RoomDays.free(RoomDays.slots(all, day), day, now).map(::stretch)
    /** Нажали на свободное в сетке — час с этого места; null — здесь бронировать нельзя. */
    fun pick(all: List<Booking>, day: Long, at: Int): Stretch? = RoomDays.pick(RoomDays.slots(all, day), day, now, at)?.let(::stretch)
    private fun stretch(span: Span) = Stretch(span.from, span.to)

    /** Время не выбрали — первое свободное в этот день, а если его нет, завтра утром. */
    fun suggest(all: List<Booking>, day: Long): BookingDraft {
        val near = day.coerceIn(today(), today() + RoomDays.AHEAD)
        val free = free(all, near).firstOrNull() ?: return BookingDraft("", minOf(near + 1, today() + RoomDays.AHEAD), 10 * 60, 60, emptyList(), true)
        return BookingDraft("", near, free.from, minOf(free.length, 60), emptyList(), true)
    }
    fun draft(b: Booking): BookingDraft {
        val starts = b.starts ?: now
        return BookingDraft(b.title, RoomDays.day(starts), RoomDays.minutes(starts), ((b.ends ?: starts) - starts).inWholeMinutes.toInt(), b.attendees, b.record)
    }
    fun late(draft: BookingDraft) = draft.ends <= now
    /** Встреча, которая мешает; except — та, которую правим. */
    fun clash(all: List<Booking>, draft: BookingDraft, except: String?): Booking? = all.firstOrNull { b -> b.id != except && b.starts.let { it != null && it < draft.ends } && b.ends.let { it != null && it > draft.starts } }

    /** Напоминания, которые уже не успеют. */
    fun missed(remind: List<Int>, startsAt: String): List<Int> = runCatching { Instant.parse(startsAt) }.getOrNull()?.let { Reminders.missed(remind, it, now) }.orEmpty()
}
