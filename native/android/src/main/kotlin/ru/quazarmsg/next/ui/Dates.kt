package ru.quazarmsg.next.ui

import ru.quazarmsg.core.api.Presence
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

/** Время сервера — словами для человека, в часовом поясе телефона. */
object Dates {
    private val ru = Locale.forLanguageTag("ru")
    private val time = DateTimeFormatter.ofPattern("HH:mm", ru)
    private val dayMonth = DateTimeFormatter.ofPattern("d MMMM", ru)
    private val dayMonthYear = DateTimeFormatter.ofPattern("d MMMM yyyy", ru)
    private val short = DateTimeFormatter.ofPattern("dd.MM.yy", ru)
    private val weekday = DateTimeFormatter.ofPattern("EE", ru)

    fun parse(value: String, zone: ZoneId = ZoneId.systemDefault()): LocalDateTime? =
        // Сервер иногда отдаёт время без пояса — это UTC.
        (runCatching { OffsetDateTime.parse(value).toInstant() }.getOrNull() ?: runCatching { Instant.parse(value + "Z") }.getOrNull())
            ?.atZone(zone)?.toLocalDateTime()

    /** Брони Комнат всегда по московскому времени. */
    val MOSCOW: ZoneId = ZoneId.of("Europe/Moscow")

    fun clock(value: String, zone: ZoneId = ZoneId.systemDefault()): String = parse(value, zone)?.format(time).orEmpty()

    fun day(date: LocalDate, today: LocalDate = LocalDate.now()): String = when {
        date == today -> "Сегодня"
        date == today.minusDays(1) -> "Вчера"
        else -> full(date, today)
    }

    /** Всегда датой: «15 января», а у другого года и он. */
    fun full(date: LocalDate, today: LocalDate = LocalDate.now()): String = date.format(if (date.year == today.year) dayMonth else dayMonthYear)

    /** Для списка чатов: сегодня — время, на этой неделе — день недели, раньше — дата. */
    fun brief(value: String, today: LocalDate = LocalDate.now()): String {
        val at = parse(value) ?: return ""
        val days = ChronoUnit.DAYS.between(at.toLocalDate(), today)
        return when { days <= 0 -> at.format(time); days < 7 -> at.format(weekday); else -> at.format(short) }
    }

    /** О том, что впереди: «сегодня в 18:30», «завтра в 09:00», «3 января в 12:00». */
    fun ahead(value: String, zone: ZoneId = ZoneId.systemDefault(), today: LocalDate = LocalDate.now(zone)): String {
        val at = parse(value, zone) ?: return ""
        val day = when (at.toLocalDate()) { today -> "сегодня"; today.plusDays(1) -> "завтра"; else -> at.format(dayMonth) }
        return "$day в ${at.format(time)}"
    }

    fun presence(p: Presence?, now: LocalDateTime = LocalDateTime.now()): String {
        if (p == null) return ""
        if (p.online) return if (p.status == "away") "отошёл(ла)" else "в сети"
        val seen = p.lastSeen?.let(::parse) ?: return "не в сети"
        val minutes = ChronoUnit.MINUTES.between(seen, now)
        return when {
            minutes < 1 -> "был(а) только что"
            minutes < 60 -> "был(а) $minutes мин назад"
            seen.toLocalDate() == now.toLocalDate() -> "был(а) в ${seen.format(time)}"
            seen.toLocalDate() == now.toLocalDate().minusDays(1) -> "был(а) вчера в ${seen.format(time)}"
            else -> "был(а) ${seen.toLocalDate().let { if (it.year == now.year) it.format(dayMonth) else it.format(dayMonthYear) }}"
        }
    }

    fun left(until: Instant, now: Instant = Instant.now()): String {
        val s = ChronoUnit.SECONDS.between(now, until).coerceAtLeast(0)
        return LocalTime.ofSecondOfDay(s.coerceAtMost(86_399)).format(DateTimeFormatter.ofPattern("m:ss"))
    }
}
