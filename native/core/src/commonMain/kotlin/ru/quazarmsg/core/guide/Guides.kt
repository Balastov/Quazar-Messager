package ru.quazarmsg.core.guide

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.QuazarApi
import ru.quazarmsg.core.room.Rooms
import ru.quazarmsg.core.star.Stars

/**
 * «Путеводная» глазами учителя. Правила доступа и Очереди знает сервер (backend/app/core/guide.py): любое действие
 * возвращает новое состояние «Кабинета», а о переменах без нас говорит событие star_guide.
 */
class Guides internal constructor(private val api: QuazarApi, private val stars: Stars, private val rooms: Rooms, private val scope: CoroutineScope) {
    private val _all = MutableStateFlow<Map<String, GuideState>>(emptyMap())
    /** Звезда → её «Кабинет». */
    val all: StateFlow<Map<String, GuideState>> = _all
    private val _arrived = MutableSharedFlow<QueueEntry>(extraBufferCapacity = 8, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    /** Кто-то новый встал в Очередь: пора дать сигнал. */
    val arrived: SharedFlow<QueueEntry> = _arrived
    /** Ответ, который собирали до более позднего, уже устарел. */
    private val asked = MutableStateFlow(0)

    suspend fun load(starId: String) = take(starId) { api.guide(starId) }

    private suspend fun take(starId: String, ask: suspend () -> GuideState) {
        val turn = asked.value + 1
        asked.value = turn
        val fresh = ask()
        if (asked.value == turn) accept(starId, fresh) else accept(starId, api.guide(starId))
    }

    private fun accept(starId: String, fresh: GuideState) {
        val before = _all.value[starId]
        _all.update { it + (starId to fresh) }
        // В первый раз молчим: ждать могли и до нас.
        if (before != null) fresh.queue.filter { q -> before.queue.none { it.id == q.id } }.forEach { _arrived.tryEmit(it) }
    }

    /** Пока «Кабинет» на экране. События могли потеряться, а закрывший страницу уходит из Очереди без них. */
    suspend fun follow(starId: String): Nothing { while (true) { try { load(starId) } catch (_: ApiException) {}; delay(POLL_MS) } }

    internal suspend fun refresh() {
        val mine = stars.list.value.orEmpty().filter { it.isGuide }.map { it.id }
        _all.update { all -> all.filterKeys { it in mine } }
        for (id in mine) try { load(id) } catch (_: ApiException) {}
    }

    internal fun onEvent(type: String, starId: String?) {
        when (type) {
            "star_removed" -> _all.update { it - (starId ?: return) }
            // Встреча по графику меняет и порядок в Очереди.
            "star_guide", "star_bookings" -> if (starId != null && stars.isGuide(starId)) scope.launch { try { load(starId) } catch (_: ApiException) {} }
        }
    }

    fun link(state: GuideState) = "${api.server}/visit/${state.code}"

    /** Учитель идёт в Комнату: прежняя встреча кончается, ждущие эту Комнату свои входят. После этого — в саму Комнату. */
    suspend fun enter(starId: String, channelId: String) {
        if (rooms.calling) throw ApiException(409, "Сначала завершите звонок")
        take(starId) { api.guideEnter(starId, channelId) }
    }

    /** «Закончить встречу»: ученики выходят, учитель тоже — даже если сервер не ответил. */
    fun end(starId: String, channelId: String) {
        rooms.leave()
        scope.launch { try { take(starId) { api.guideEnd(starId, channelId) } } catch (_: ApiException) {} }
    }

    /** Выйти из Комнаты, где мы сейчас: в «Путеводной» это конец встречи. */
    fun leave() { val stay = rooms.now.value; if (stay != null && stay.guest == null && stars.isGuide(stay.starId)) end(stay.starId, stay.channelId) else rooms.leave() }

    /** Вернёт Комнату, в которую учителю пора перейти: «Новая Комната на всех». */
    suspend fun decide(starId: String, entry: QueueEntry, decision: QueueDecision): String? {
        var room: String? = null
        take(starId) { api.guideDecide(starId, entry.id, decision).also { room = it.second }.first }
        // О новой Комнате могло ещё не прийти событие.
        if (decision is QueueDecision.Pupil || decision is QueueDecision.Together) stars.reload(starId)
        return room
    }

    /** Новая Комната на одного или на семью. */
    suspend fun add(starId: String, names: List<String>): GuideRoom {
        val made = api.guideAddRoom(starId, names)
        stars.reload(starId)
        try { load(starId) } catch (_: ApiException) {}
        return made
    }

    suspend fun addPerson(starId: String, channelId: String, name: String, history: Boolean) = take(starId) { api.guideAddPerson(starId, channelId, name.trim(), history) }
    suspend fun rename(starId: String, person: GuidePerson, name: String) = take(starId) { api.guideRename(starId, person.id, name.trim()) }
    /** Закрыть человеку эту Комнату. */
    suspend fun remove(starId: String, channelId: String, person: GuidePerson) = take(starId) { api.guideRemove(starId, channelId, person.id) }
    /** Устройство больше не узнаём. */
    suspend fun unlink(starId: String, device: GuideDevice) = take(starId) { api.guideUnlink(starId, device.id) }
    /** Старая ссылка перестаёт открываться. */
    suspend fun replaceLink(starId: String) = take(starId) { api.guideReplaceLink(starId) }

    private companion object { const val POLL_MS = 20_000L }
}
