package ru.quazarmsg.core.star

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** Задача рабочей Звезды. */
@Serializable
data class StarTask(
    val id: String, val title: String,
    /** open, in_progress, done. */
    val status: String = OPEN,
    @SerialName("star_id") val starId: String = "",
    @SerialName("channel_id") val channelId: String? = null,
    @SerialName("created_by") val createdBy: String? = null,
    @SerialName("assignee_id") val assigneeId: String? = null,
    /** День без времени: 2026-12-30. */
    @SerialName("due_on") val dueOn: String? = null,
    @SerialName("estimate_hours") val estimateHours: Int? = null,
    @SerialName("spent_minutes") val spentMinutes: Int = 0,
    @SerialName("created_at") val createdAt: String = "",
) {
    companion object { const val OPEN = "open"; const val WORKING = "in_progress"; const val DONE = "done" }
}

/** Что вписали в форму задачи. dueOn — день: 2026-12-30. Спутник выбирают только у новой. */
data class TaskDraft(val title: String, val assigneeId: String? = null, val dueOn: String? = null, val estimateHours: Int? = null, val channelId: String? = null)

@Serializable
data class StarTasks(val items: List<StarTask> = emptyList(), @SerialName("has_more") val more: Boolean = false)

/** Списанное на задачу время: одна запись одного человека. userId — null, если аккаунта больше нет. */
@Serializable
data class TaskTime(
    val id: String, val minutes: Int, val comment: String,
    @SerialName("user_id") val userId: String? = null,
    @SerialName("created_at") val createdAt: String = "",
)

/** Время задач словами и в полях. Правила общие с сайтом: web/src/components/constellation/taskHours.ts. */
object TaskClock {
    /** Рабочий день: так считаются дни в оценке. На сервере оценка лежит в часах. */
    const val HOURS_IN_DAY = 8
    /** Пределы сервера: оценка — 999 дней и 7 часов, одна запись — 99:59. */
    const val MAX_ESTIMATE = 999 * HOURS_IN_DAY + HOURS_IN_DAY - 1
    const val MAX_ENTRY = 99 * 60 + 59

    fun digits(value: String, length: Int) = value.filter { it in '0'..'9' }.take(length)

    /** Хватает одного поля; пустые или нули — оценки нет. */
    fun estimate(days: String, hours: String): Int? = (number(days) * HOURS_IN_DAY + number(hours)).takeIf { it > 0 }

    /** Часы обратно в поля «дни» и «часы». */
    fun fields(hours: Int?): Pair<String, String> = if (hours == null) "" to "" else filled(hours / HOURS_IN_DAY) to filled(hours % HOURS_IN_DAY)

    fun minutes(hours: String, minutes: String) = number(hours) * 60 + number(minutes)

    fun estimateText(hours: Int) = words(hours / HOURS_IN_DAY, "д", hours % HOURS_IN_DAY, "ч")
    fun spentText(minutes: Int) = words(minutes / 60, "ч", minutes % 60, "мин").ifEmpty { "0 мин" }

    /** Сколько списал каждый, больше всех — первым. */
    fun byPerson(entries: List<TaskTime>): List<Pair<String?, Int>> = entries.groupBy { it.userId }.map { (who, all) -> who to all.sumOf { it.minutes } }.sortedByDescending { it.second }

    private fun number(value: String) = value.toIntOrNull() ?: 0
    private fun filled(value: Int) = if (value > 0) "$value" else ""
    private fun words(big: Int, bigUnit: String, small: Int, smallUnit: String) = listOfNotNull("$big $bigUnit".takeIf { big > 0 }, "$small $smallUnit".takeIf { small > 0 }).joinToString(" ")
}
