package ru.quazarmsg.core.star

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** Вопрос Звездочёту и его ответ. Историю хранит сервер: она одна на всех устройствах и видна только спросившему. */
@Serializable
data class StargazerExchange(val id: String, val question: String, val result: StargazerAnswer)

@Serializable
data class StargazerAnswer(val answer: String = "", val sources: List<StargazerSource> = emptyList(), val cards: List<StargazerCard> = emptyList())

/** Откуда взято: message, transcript или recap. messageId — null у итогов комнаты без записи. */
@Serializable
data class StargazerSource(
    val number: Int, val kind: String, val title: String = "",
    @SerialName("channel_id") val channelId: String,
    @SerialName("message_id") val messageId: String? = null,
    @SerialName("thread_id") val threadId: String? = null,
    val date: String? = null,
)

/** Точные данные под ответом. Поля зависят от type: visits, recordings, meeting, members, task_time, notice. */
@Serializable
data class StargazerCard(
    val type: String,
    /** День без времени; null — без границы. */
    val since: String? = null, val until: String? = null,
    val text: String = "", val title: String = "", val room: String? = null,
    val people: List<Visit> = emptyList(),
    val items: List<Item> = emptyList(),
    /** Показано не всё. */
    val more: Boolean = false,
    val count: Int = 0, val total: Int = 0,
    @SerialName("channel_id") val channelId: String? = null,
    @SerialName("message_id") val messageId: String? = null,
    @SerialName("started_at") val startedAt: String? = null,
    val minutes: Int? = null,
    val participants: List<String> = emptyList(),
    /** booking — это приглашённые, а не те, кто был. */
    @SerialName("participants_source") val participantsFrom: String? = null,
    val recap: Recap? = null,
    /** Похожие встречи: вдруг спрашивали о другой. */
    val others: List<String> = emptyList(),
) {
    /** Кто заходил в Комнату. */
    @Serializable
    data class Visit(
        val name: String = "", val visits: Int = 0, val minutes: Int = 0,
        @SerialName("first_at") val firstAt: String? = null, @SerialName("last_at") val lastAt: String? = null,
        val now: Boolean = false, val rooms: List<String> = emptyList(),
    )

    /** Запись встречи (title, room…), новый участник (name, joinedAt) или задача (title, minutes, estimateHours). */
    @Serializable
    data class Item(
        val title: String = "", val room: String = "",
        @SerialName("channel_id") val channelId: String? = null, @SerialName("message_id") val messageId: String? = null,
        @SerialName("started_at") val startedAt: String? = null, val minutes: Int? = null, val participants: List<String> = emptyList(),
        val name: String = "", @SerialName("joined_at") val joinedAt: String? = null,
        @SerialName("estimate_hours") val estimateHours: Int? = null,
    )

    @Serializable
    data class Recap(val decisions: String = "", val actions: List<Action> = emptyList())

    @Serializable
    data class Action(val title: String = "", val assignee: String? = null, @SerialName("due_on") val dueOn: String? = null)
}

/** Переписать ответ: ещё раз, подробнее или короче. */
enum class Rewrite(val mode: String) { Again("retry"), Longer("details"), Shorter("concise") }
