package ru.quazarmsg.core.guide

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.QuazarApi
import kotlin.math.hypot
import kotlin.math.round
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

@Serializable
data class BoardPoint(val x: Double, val y: Double)

/** Линия, заметка или карточка на доске Комнаты. Доска — 1200 на 700, как на сайте (web/src/components/constellation/RoomBoard.tsx). */
@Serializable
data class BoardItem(
    val id: String, val kind: String, val color: String = "green",
    /** С какой версией сверится сервер; 0 — ещё не отправлено. */
    val revision: Int = 0,
    val points: List<BoardPoint> = emptyList(), val width: Int = 3,
    // Как на сервере: равное умолчанию в запрос не попадает.
    val x: Double = 40.0, val y: Double = 40.0, val text: String = "",
    @SerialName("updated_by") val updatedBy: String = "",
) {
    val isStroke get() = kind == STROKE

    /** near — насколько палец может промахнуться мимо линии. */
    fun touched(at: BoardPoint, near: Double): Boolean {
        if (!isStroke) return at.x in x..x + NOTE_WIDTH && at.y in y..y + NOTE_HEIGHT
        val reach = near + width / 2.0
        return points.singleOrNull()?.let { hypot(at.x - it.x, at.y - it.y) <= reach } ?: points.zipWithNext().any { (a, b) -> distance(at, a, b) <= reach }
    }

    /** Дальше край доски. */
    fun movedTo(x: Double, y: Double) = copy(x = x.coerceIn(0.0, WIDTH - NOTE_WIDTH), y = y.coerceIn(0.0, HEIGHT - NOTE_HEIGHT))

    /** Линия длиннее, чем берёт сервер, становится чуть грубее, а не обрывается. */
    fun through(at: BoardPoint): BoardItem {
        val last = points.lastOrNull()
        if (last != null && hypot(at.x - last.x, at.y - last.y) < STEP) return this
        val kept = if (points.size < MAX_POINTS) points else points.filterIndexed { i, _ -> i % 2 == 0 }
        return copy(points = kept + BoardPoint(round(at.x * 10) / 10, round(at.y * 10) / 10))
    }

    /** Одно касание — точка: запятая в дроби нужна не меньше линии. Сервер берёт линии от двух точек. */
    fun finished(): BoardItem = points.singleOrNull()?.let { copy(points = listOf(it, it.copy(x = if (it.x < WIDTH) it.x + DOT else it.x - DOT))) } ?: this

    companion object {
        const val STROKE = "stroke"
        const val NOTE = "note"
        const val CARD = "card"
        const val WIDTH = 1200.0
        const val HEIGHT = 700.0
        const val NOTE_WIDTH = 200.0
        const val NOTE_HEIGHT = 120.0
        const val MAX_TEXT = 1000
        internal const val MAX_POINTS = 500
        private const val STEP = 2.0
        private const val DOT = 0.5

        @OptIn(ExperimentalUuidApi::class)
        fun new(kind: String, color: String, me: String) = BoardItem(Uuid.random().toString(), kind, color, updatedBy = me)

        private fun distance(p: BoardPoint, a: BoardPoint, b: BoardPoint): Double {
            val dx = b.x - a.x
            val dy = b.y - a.y
            val length = dx * dx + dy * dy
            val t = if (length == 0.0) 0.0 else (((p.x - a.x) * dx + (p.y - a.y) * dy) / length).coerceIn(0.0, 1.0)
            return hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
        }
    }
}

/** Чья доска: участник Звезды и ученик «Путеводной» ходят к ней разными путями. */
internal interface BoardSource {
    val me: String
    /** Как часто перечитывать, миллисекунды. */
    val pace: Long
    /** null — сервер нас в Комнате ещё не видит. */
    suspend fun load(): BoardPage?
    suspend fun draw(item: BoardItem): BoardItem
    suspend fun erase(item: BoardItem)
    suspend fun clear()
}

@Serializable internal data class BoardPage(val items: List<BoardItem> = emptyList(), val editable: Boolean = false)

/** Что на доске сейчас. */
data class Board(
    /** Как знает сервер, нижние — первыми. */
    private val saved: List<BoardItem> = emptyList(),
    /** Наши правки в пути: null — стираем. */
    private val sending: Map<String, BoardItem?> = emptyMap(),
    /** Рисовать можно, только пока мы в Комнате. */
    val editable: Boolean = false,
    /** Сервер уже ответил. */
    val loaded: Boolean = false,
    /** Доска не обновляется, словами для человека. */
    val lost: String? = null,
    /** Последняя правка не сохранилась. */
    val error: String? = null,
) {
    /** Свою правку видно сразу, не дожидаясь сервера. */
    val items: List<BoardItem> = saved.mapNotNull { if (it.id in sending) sending[it.id] else it } + sending.values.filterNotNull().filter { new -> saved.none { it.id == new.id } }

    /** Пока правка в пути, вторую поверх неё не начинаем: сервер сверяет версии. */
    fun busy(id: String) = id in sending

    internal fun loaded(page: BoardPage) = copy(saved = page.items.sortedBy { it.revision }, editable = page.editable, loaded = true, lost = null)
    internal fun sending(id: String, next: BoardItem?) = copy(sending = sending + (id to next), error = null)
    internal fun saved(id: String, item: BoardItem?) = copy(saved = (saved.filterNot { it.id == id } + listOfNotNull(item)).sortedBy { it.revision }, sending = sending - id)
    /** Чужая или наша же правка пришла событием; revision — какой стала доска. */
    internal fun arrived(id: String, item: BoardItem?, revision: Int) =
        if ((saved.firstOrNull { it.id == id }?.revision ?: 0) > revision) this else copy(saved = (saved.filterNot { it.id == id } + listOfNotNull(item)).sortedBy { it.revision })
    internal fun cleared(revision: Int) = copy(saved = saved.filter { it.revision > revision }, error = null)
    internal fun failed(id: String) = copy(sending = sending - id)
}

/** Общая доска Комнаты. Участнику о чужих правках говорят события, ученику сервер их не шлёт — пока доска видна, спрашиваем. */
class RoomBoard internal constructor(private val source: BoardSource, private val scope: CoroutineScope, private val turn: CoroutineDispatcher) {
    private val _now = MutableStateFlow(Board())
    val now: StateFlow<Board> = _now
    val myId get() = source.me
    /** Линии уходят по одной и в том порядке, в каком нарисованы. */
    private val queue = Mutex()
    /** Сколько правок дошло: ответ о доске, вышедший раньше правки, её не отменяет. */
    private var edits = 0

    /** Пока доска перед глазами. */
    suspend fun follow(): Unit = withContext(turn) { while (true) { load(); delay(if (_now.value.loaded) source.pace else minOf(source.pace, SOON_MS)) } }

    private suspend fun load() {
        val before = edits
        try {
            val page = source.load()
            if (page == null) _now.update { it.copy(editable = false) } else if (before == edits) _now.update { it.loaded(page) }
        } catch (e: ApiException) { _now.update { it.copy(lost = e.message) } }
    }

    internal fun arrived(id: String, item: BoardItem?, revision: Int) { edits++; _now.update { it.arrived(id, item, revision) } }
    internal fun cleared(revision: Int) { edits++; _now.update { it.cleared(revision) } }

    /** Новое или изменённое. Не вышло — на доске снова то, что знает сервер, а причина — в Board.error. */
    fun put(item: BoardItem) = quietly { save(item) }
    fun remove(item: BoardItem) = quietly { erase(item) }
    private suspend fun erase(item: BoardItem) = change(item.id, null) { source.erase(item); null }

    /** То же, но ошибку видит тот, кто просил: набранный текст не должен пропасть. */
    suspend fun save(item: BoardItem) = change(item.id, item) { source.draw(item) }

    /** Убрать свою последнюю линию, в том числе ту, что ещё в пути. */
    fun undo() = quietly {
        queue.withLock {}
        val now = _now.value
        // Стираем здесь же, а не отдельно: второе нажатие подряд должно увидеть, что эта линия уже занята.
        now.items.lastOrNull { mine(it) && !now.busy(it.id) }?.let { erase(it) }
    }

    /** Стереть всё у всех. Что уже нарисовано, сначала доходит: иначе оно появилось бы на чистой доске. */
    fun clear() = quietly { queue.withLock { source.clear() }; load() }

    fun mine(item: BoardItem) = item.isStroke && item.updatedBy == source.me

    private fun quietly(job: suspend () -> Unit) { scope.launch { try { job() } catch (e: ApiException) { _now.update { it.copy(error = e.message) } } } }

    private suspend fun change(id: String, next: BoardItem?, send: suspend () -> BoardItem?): Unit = withContext(turn) {
        if (_now.value.busy(id)) throw ApiException(409, "Прошлая правка ещё сохраняется. Повторите через секунду")
        _now.update { it.sending(id, next) }
        var done = false
        try {
            queue.withLock {
                val item = send()
                edits++
                _now.update { it.saved(id, item) }
                done = true
            }
        } finally { if (!done) { _now.update { it.failed(id) }; scope.launch { load() } } }
    }

    private companion object { const val SOON_MS = 1_000L }
}

/** Участник Звезды. Сервер отдаёт доску, только пока видит нас в Комнате, а узнаёт он об этом от LiveKit чуть позже нас. */
internal class MemberBoard(private val api: QuazarApi, override val me: String, private val starId: String, private val channelId: String) : BoardSource {
    override val pace = 15_000L
    override suspend fun load() = try { BoardPage(api.roomBoard(starId, channelId), true) } catch (e: ApiException) { if (e.status == 403) null else throw e }
    override suspend fun draw(item: BoardItem) = api.roomDraw(starId, channelId, item)
    override suspend fun erase(item: BoardItem) = api.roomErase(starId, channelId, item)
    override suspend fun clear() = api.roomClearBoard(starId, channelId)
}

internal class PupilBoard(private val api: QuazarApi, private val code: String, private val profile: VisitProfile, private val channelId: String) : BoardSource {
    override val me get() = profile.identity
    override val pace = 2_500L
    override suspend fun load() = api.visitBoard(code, profile, channelId)
    override suspend fun draw(item: BoardItem) = api.visitDraw(code, profile, channelId, item)
    override suspend fun erase(item: BoardItem) = api.visitErase(code, profile, channelId, item)
    override suspend fun clear() = throw ApiException(403, "Очистить доску целиком может учитель")
}
