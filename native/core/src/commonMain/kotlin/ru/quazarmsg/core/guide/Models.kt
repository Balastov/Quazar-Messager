package ru.quazarmsg.core.guide

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlin.time.Clock
import kotlin.time.Instant

/** С чего приходит ученик. */
@Serializable
data class GuideDevice(
    val id: String,
    /** Как человек представился. */
    @SerialName("guest_name") val guestName: String = "",
    /** «Safari · iPhone». */
    val label: String = "",
    /** Узнаём и по аккаунту Quazar, а не только это устройство. */
    val account: Boolean = false,
    val since: String = "",
)

@Serializable
data class GuidePerson(
    val id: String, val name: String,
    /** Пусто — ещё не приходил. */
    val devices: List<GuideDevice> = emptyList(),
    /** Видит всю историю Комнаты; нет — только со своего прихода. */
    val history: Boolean = false,
)

@Serializable
data class GuideMeeting(val id: String, val title: String = "", @SerialName("starts_at") val startsAt: String, @SerialName("ends_at") val endsAt: String) {
    fun live(now: Instant = Clock.System.now()) = runCatching { Instant.parse(startsAt) <= now }.getOrDefault(false)
}

/** Комната ученика или семьи. Без людей — архив, его видит только учитель. */
@Serializable
data class GuideRoom(
    @SerialName("channel_id") val channelId: String, val people: List<GuidePerson> = emptyList(),
    @SerialName("next_meeting") val next: GuideMeeting? = null,
)

/** Кто-то ждёт учителя. */
@Serializable
data class QueueEntry(
    val id: String, val name: String,
    /** null — незнакомое устройство: учитель решает, кто это и куда его. */
    @SerialName("channel_id") val channelId: String? = null,
    /** Свой в этой Комнате и на знакомом устройстве; нет — решает учитель. */
    val known: Boolean = false,
    /** schedule — по графику; returning — вернулся на идущую встречу; again — встреча уже была; early — не по графику. */
    val reason: String = "early",
    @SerialName("starts_at") val startsAt: String? = null,
) {
    /** Жёлтая рамка: пришёл не по графику или неизвестно кто. */
    val offSchedule get() = !known || reason != "schedule"
}

/** «Кабинет» учителя: ученики, их Комнаты, общая ссылка и Очередь. */
@Serializable
data class GuideState(
    /** Одна ссылка на всех учеников. */
    val code: String = "",
    val rooms: List<GuideRoom> = emptyList(), val queue: List<QueueEntry> = emptyList(),
    /** Кого позовёт «Следующий». */
    @SerialName("next_id") val nextId: String? = null,
) {
    val next get() = queue.firstOrNull { it.id == nextId }
    fun room(channelId: String?) = rooms.firstOrNull { it.channelId == channelId }
    fun isArchive(channelId: String) = room(channelId)?.people?.isEmpty() == true
    /** Все ученики по разу; рядом — первая Комната каждого. */
    fun pupils(): List<Pair<GuidePerson, GuideRoom>> = rooms.flatMap { r -> r.people.map { it to r } }.distinctBy { it.first.id }.sortedBy { it.first.name.lowercase() }
    /** Кого показать тому, кто сейчас в этой Комнате: просятся сюда или незнакомы. */
    fun asking(channelId: String) = queue.filter { it.channelId == null || it.channelId == channelId }
}

@Serializable
internal data class Decided(@SerialName("channel_id") val channelId: String? = null)

/** Что учитель решил о том, кто ждёт. */
sealed class QueueDecision(internal val choice: String, internal val personId: String? = null, internal val channelId: String? = null) {
    /** Это знакомый ученик с нового устройства. */
    class Same(person: GuidePerson) : QueueDecision("same", personId = person.id)
    /** Новый ученик: своя пустая Комната. */
    data object Pupil : QueueDecision("pupil")
    /** Не впускать. */
    data object No : QueueDecision("no")
    /** На эту встречу. */
    class Once(room: String) : QueueDecision("one", channelId = room)
    /** Насовсем, прошлая переписка скрыта. */
    class FromNow(room: String) : QueueDecision("now", channelId = room)
    /** Насовсем и со всей историей. */
    class Everything(room: String) : QueueDecision("all", channelId = room)
    /** Отдельная Комната на всех, кто в этой, и на него. */
    class Together(room: String) : QueueDecision("new", channelId = room)
}

private fun plain(name: String) = name.trim().lowercase().replace('ё', 'е')

/** Представился так же, как записан: «Соня» и «Соня Петрова» — тоже. Иначе переспросим. Как sameName на сайте. */
fun sameName(a: String, b: String): Boolean {
    val (x, y) = plain(a) to plain(b)
    return x == y || x.substringBefore(' ') == y.substringBefore(' ') && (' ' !in x || ' ' !in y)
}

/** «Соня, Ирина» — двое в одной Комнате. */
fun splitNames(text: String): List<String> = text.split(',').map { it.trim().replace(Regex("\\s+"), " ") }.filter { it.isNotEmpty() }.distinct()
