package ru.quazarmsg.core.star

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Instant

/**
 * Когда напоминать о брони или сборе: минуты до начала, 0 — в момент начала; null — как обычно.
 * Подписи те же, что на сайте (web/src/components/constellation/remind.ts).
 */
object Reminders {
    /** «Как обычно» у брони и у сбора — то же, что делает сервер. */
    val BOOKING = listOf(10, 0)
    val GATHERING = listOf(0)
    val PRESETS = listOf(1440, 60, 10, 0)
    const val MOST = 10
    /** Не раньше чем за 30 дней. */
    const val EARLIEST = 30 * 1440

    fun sorted(all: Collection<Int>) = all.distinct().sortedDescending()

    /** «За сутки», «За 2 дня», «За 1 час», «За 1 ч 30 мин», «В момент начала». */
    fun label(minutes: Int): String = when {
        minutes == 0 -> "В момент начала"
        minutes == 1440 -> "За сутки"
        minutes % 1440 == 0 -> "За ${count(minutes / 1440, "день", "дня", "дней")}"
        minutes % 60 == 0 -> "За ${count(minutes / 60, "час", "часа", "часов")}"
        minutes > 60 -> "За ${minutes / 60} ч ${minutes % 60} мин"
        else -> "За ${count(minutes, "минуту", "минуты", "минут")}"
    }

    /** «за сутки, за 1 час и в момент начала». */
    fun describe(all: Collection<Int>): String {
        val words = sorted(all).map { label(it).replaceFirstChar(Char::lowercase) }
        return if (words.size < 2) words.firstOrNull() ?: "не напоминать" else words.dropLast(1).joinToString(", ") + " и " + words.last()
    }

    /** Выбранные напоминания, время которых уже прошло. */
    fun missed(all: Collection<Int>, startsAt: Instant, now: Instant): List<Int> =
        if (startsAt <= now) emptyList() else sorted(all).filter { it > 0 && startsAt - it.minutes <= now }

    private fun count(n: Int, one: String, few: String, many: String) = "$n " + when {
        n % 100 in 11..14 -> many
        n % 10 == 1 -> one
        n % 10 in 2..4 -> few
        else -> many
    }
}

/** Бронь Комнаты. */
@Serializable
data class Booking(
    val id: String, @SerialName("channel_id") val channelId: String, val title: String,
    @SerialName("starts_at") val startsAt: String, @SerialName("ends_at") val endsAt: String,
    @SerialName("created_by") val createdBy: String? = null,
    val attendees: List<String> = emptyList(),
    /** Встреча повторяющейся серии. */
    @SerialName("series_id") val seriesId: String? = null,
    val remind: List<Int>? = null,
    /** Запись включится сама. */
    val record: Boolean = false,
) {
    val starts get() = runCatching { Instant.parse(startsAt) }.getOrNull()
    val ends get() = runCatching { Instant.parse(endsAt) }.getOrNull()
    fun of(userId: String) = createdBy == userId || userId in attendees
}

/** Какие встречи серии менять. */
enum class SeriesScope(internal val wire: String) { One("one"), Following("following"), All("all") }

/** Сбор группы. */
@Serializable
data class Gathering(
    val id: String = "", val title: String = "", val slots: Int = 0,
    @SerialName("starts_at") val startsAt: String? = null,
    /** open, started, cancelled. */
    val status: String = "open",
    val members: List<String> = emptyList(),
    @SerialName("created_by") val createdBy: String? = null,
    /** Назначенные организаторы; автор — организатор и без этого списка. */
    val admins: List<String> = emptyList(),
    val remind: List<Int>? = null,
) {
    val open get() = status == "open"
    fun organizedBy(userId: String) = createdBy == userId || userId in admins
}

enum class GatheringStep(internal val wire: String) { Join("join"), Leave("leave"), Start("start"), Cancel("cancel") }
