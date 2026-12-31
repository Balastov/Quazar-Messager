package ru.quazarmsg.core.star

import kotlin.math.abs
import kotlin.time.Instant

/** Отрезок дня: минуты от его начала. */
data class Span(val from: Int, val to: Int) {
    val length get() = to - from
}

/** Встреча внутри одного дня. Перешедшая полночь видна в обоих днях своей частью. */
data class Slot(val booking: Booking, val span: Span)

/**
 * Календарь броней Комнаты: дни и время — московские, на каком бы поясе ни стоял телефон.
 * День — номер от 1 января 1970 года. Правила те же, что на сайте (web/src/components/constellation/calendar.ts).
 */
object RoomDays {
    /** Москва круглый год UTC+3, без перевода часов. */
    private const val MOSCOW = 3 * 3600L
    private const val DAY_S = 86_400L
    const val DAY = 24 * 60
    /** Рабочее окно: с него открывается неделя, его показывает циферблат и в нём ищем свободное. */
    val WORK = Span(8 * 60, 20 * 60)
    /** Шаг, с которым выбирают время. */
    const val SNAP = 15
    /** Дольше и дальше сервер не примет. */
    const val LONGEST = 8 * 60
    const val AHEAD = 60

    fun day(at: Instant): Long = (at.epochSeconds + MOSCOW).floorDiv(DAY_S)
    fun minutes(at: Instant): Int = ((at.epochSeconds + MOSCOW).mod(DAY_S) / 60).toInt()
    /** Минуты могут зайти и за полночь: это уже следующий день. */
    fun instant(day: Long, minutes: Int): Instant = Instant.fromEpochSeconds(day * DAY_S - MOSCOW + minutes * 60L)

    /** 0 — понедельник … 6 — воскресенье. */
    fun weekday(day: Long): Int = (day + 3).mod(7)
    fun week(day: Long): List<Long> = (day - weekday(day)).let { monday -> List(7) { monday + it } }

    /** «9:05»; конец дня — «24:00», а дальше — время следующего дня. */
    fun clock(minutes: Int): String = (if (minutes > DAY) minutes - DAY else minutes).let { "${it / 60}:${(it % 60).toString().padStart(2, '0')}" }
    fun clock(span: Span) = "${clock(span.from)}–${clock(span.to)}"

    /** «45 мин», «1 ч 30 мин». */
    fun duration(minutes: Int): String = when {
        minutes < 60 -> "$minutes мин"
        minutes % 60 == 0 -> "${minutes / 60} ч"
        else -> "${minutes / 60} ч ${minutes % 60} мин"
    }

    fun slots(bookings: List<Booking>, day: Long): List<Slot> = bookings.mapNotNull { b ->
        val (from, to) = (b.starts ?: return@mapNotNull null) to (b.ends ?: return@mapNotNull null)
        val start = instant(day, 0)
        val span = Span((from - start).inWholeMinutes.coerceIn(0, DAY.toLong()).toInt(), (to - start).inWholeMinutes.coerceIn(0, DAY.toLong()).toInt())
        if (span.length > 0) Slot(b, span) else null
    }.sortedBy { it.span.from }

    /** С какой минуты дня ещё можно бронировать: 0 — весь день впереди, DAY — день прошёл или слишком далеко. */
    fun openFrom(day: Long, now: Instant): Int {
        val today = day(now)
        return when {
            day < today || day > today + AHEAD -> DAY
            day == today -> (minutes(now) + SNAP - 1) / SNAP * SNAP
            else -> 0
        }
    }

    /** Свободное время в пределах окна, не короче четверти часа. */
    fun free(slots: List<Slot>, day: Long, now: Instant, window: Span = WORK): List<Span> {
        val free = mutableListOf<Span>()
        var at = maxOf(window.from, openFrom(day, now))
        for (busy in slots.map { it.span } + Span(window.to, window.to)) {
            val end = minOf(busy.from, window.to)
            if (end - at >= SNAP) free += Span(at, end)
            at = maxOf(at, busy.to)
        }
        return free
    }

    /**
     * Выделение в сетке: from — где нажали, to — где отпустили. Просто нажали — час.
     * Не заходит на соседние встречи, прошедшее время и за 8 часов; null — здесь бронировать нельзя.
     */
    fun pick(slots: List<Slot>, day: Long, now: Instant, from: Int, to: Int = from): Span? {
        val open = openFrom(day, now)
        val cell = from.floorDiv(SNAP) * SNAP
        val busy = slots.map { it.span }
        if (cell < open || cell >= DAY || busy.any { it.from < cell + SNAP && it.to > cell }) return null
        val floor = maxOf(open, busy.filter { it.to <= cell }.maxOfOrNull { it.to } ?: 0)
        val ceil = minOf(DAY, busy.filter { it.from >= cell + SNAP }.minOfOrNull { it.from } ?: DAY)
        if (abs(to - from) < SNAP / 2) return Span(cell, minOf(cell + 60, ceil))
        return if (to > from) Span(cell, minOf((to + SNAP - 1).floorDiv(SNAP) * SNAP, cell + LONGEST, ceil))
        else Span(maxOf(to.floorDiv(SNAP) * SNAP, cell + SNAP - LONGEST, floor), cell + SNAP)
    }

    /** Комнату можно бронировать: не зал ожидания и не личный кабинет. */
    fun bookable(star: Star, room: Channel) = star.hasRooms && star.myRole != "visitor" && room.isRoom && !room.isLobby && room.access != "personal"
}
