package ru.quazarmsg.next.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.systemGestureExclusion
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.toRect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.toSize
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.guide.Board
import ru.quazarmsg.core.guide.BoardItem
import ru.quazarmsg.core.guide.BoardPoint
import ru.quazarmsg.core.guide.Visit

// Доска Комнаты, та же, что на сайте (web/src/components/constellation/RoomBoard.tsx). На телефоне она мельче, поэтому её можно приблизить.

internal const val BOARD = "Доска"

private val INKS = linkedMapOf(
    "green" to ("Зелёный" to Color(0xFF34D399)), "purple" to ("Фиолетовый" to Color(0xFFC084FC)), "amber" to ("Жёлтый" to Color(0xFFFBBF24)),
    "pink" to ("Розовый" to Color(0xFFF472B6)), "blue" to ("Синий" to Color(0xFF60A5FA)), "white" to ("Белый" to Color(0xFFF4F1FF)),
)
private fun ink(name: String) = (INKS[name] ?: INKS.getValue("white")).second
/** Доска тёмная и в светлой теме: цвета линий подобраны под неё. */
private val SLATE = Color(0xFF0C0B14)
private val CARD = Color(0xFF171323)
private val CHALK = Color(0xFFF4F1FF)

enum class BoardTool(val title: String, val icon: ImageVector) { Pen("Рисовать", Icons.Edit), Move("Двигать", Icons.Move), Eraser("Ластик", Icons.Eraser) }

interface BoardActs {
    fun back()
    fun put(item: BoardItem)
    fun remove(item: BoardItem)
    fun undo()
    fun write(item: BoardItem)
    fun mute(on: Boolean)
}

/** me — чьи линии «Отменить» считает своими; speaks — null вне встречи. */
data class BoardView(val board: Board, val me: String, val speaks: Boolean? = null)

/** Отдельным экраном, между встречами: следим и за самой ссылкой, чтобы не потерять место в Очереди. */
@Composable
fun VisitBoardScreenRoute(account: Account, code: String, channelId: String, app: CoroutineScope, onBack: () -> Unit) {
    val all by account.visits.all.collectAsStateWithLifecycle()
    val visit = all[code] ?: Visit(code)
    FollowVisit(account, code)
    KeepScreenOn(visit.state?.waiting == true)
    val gone = visit.lost(channelId)
    LaunchedEffect(gone) { if (gone) onBack() }
    if (!gone) VisitBoardRoute(account, code, channelId, app, onBack)
}

@Composable
fun VisitBoardRoute(account: Account, code: String, channelId: String, app: CoroutineScope, onBack: () -> Unit, speaks: Boolean? = null, onMute: (Boolean) -> Unit = {}) {
    val all by account.visits.all.collectAsStateWithLifecycle()
    val who = all[code]?.me?.identity
    val desk = remember(who, code, channelId) { account.visits.board(code, channelId) } ?: return
    val scope = rememberCoroutineScope()
    LifecycleStartEffect(desk) {
        val job = scope.launch { desk.follow() }
        onStopOrDispose { job.cancel() }
    }
    val board by desk.now.collectAsStateWithLifecycle()
    val doing = rememberDoing(app)
    /** Какую заметку пишем: её id, у новой — ещё неизвестный доске. */
    var writing by remember { mutableStateOf<BoardItem?>(null) }
    BoardScreen(BoardView(board, desk.myId, speaks), object : BoardActs {
        override fun back() = onBack()
        override fun put(item: BoardItem) = desk.put(item)
        override fun remove(item: BoardItem) = desk.remove(item)
        override fun undo() = desk.undo()
        override fun write(item: BoardItem) { doing.error = null; writing = item }
        override fun mute(on: Boolean) = onMute(on)
    })
    writing?.let { item ->
        NoteSheet(item, item.revision == 0, doing.busy, doing.error, { writing = null }, { desk.remove(item); writing = null }) { done ->
            // Пока писали, заметку изменил кто-то другой, и об этом уже сказали: повтор — сознательный, поверх того, что на доске теперь.
            val fresh = if (doing.error != null) board.items.firstOrNull { it.id == done.id }?.let { done.copy(revision = it.revision, x = it.x, y = it.y) } else null
            doing.run({ desk.save(fresh ?: done) }) { writing = null }
        }
    }
}

/** Что из доски видно: во сколько раз приблизили и на сколько сдвинули от середины. */
internal data class Look(val zoom: Float = 1f, val shift: Offset = Offset.Zero) {
    fun scale(area: Size) = minOf(area.width / BoardItem.WIDTH.toFloat(), area.height / BoardItem.HEIGHT.toFloat()).coerceAtLeast(0.01f) * zoom
    fun frame(area: Size): Rect {
        val size = Size(BoardItem.WIDTH.toFloat(), BoardItem.HEIGHT.toFloat()) * scale(area)
        return Rect(Offset((area.width - size.width) / 2, (area.height - size.height) / 2) + shift, size)
    }
    fun at(point: Offset, area: Size): BoardPoint = frame(area).let { BoardPoint(((point.x - it.left) / scale(area)).toDouble(), ((point.y - it.top) / scale(area)).toDouble()) }

    /** Точка доски под пальцами остаётся под ними. Края доски внутрь экрана не заходят. */
    fun moved(by: Float, around: Offset, pan: Offset, area: Size): Look {
        val next = (zoom * by).coerceIn(1f, MAX_ZOOM)
        val middle = Offset(area.width / 2, area.height / 2)
        val at = (shift - (around - middle)) * (next / zoom) + (around - middle) + pan
        val size = Look(next).frame(area).size
        val x = ((size.width - area.width) / 2).coerceAtLeast(0f)
        val y = ((size.height - area.height) / 2).coerceAtLeast(0f)
        return Look(next, Offset(at.x.coerceIn(-x, x), at.y.coerceIn(-y, y)))
    }

    private companion object { const val MAX_ZOOM = 6f }
}

private fun BoardPoint.onBoard() = x in 0.0..BoardItem.WIDTH && y in 0.0..BoardItem.HEIGHT

@Composable
fun BoardScreen(view: BoardView, act: BoardActs) {
    val board = view.board
    var tool by rememberSaveable { mutableStateOf(BoardTool.Pen) }
    var color by rememberSaveable { mutableStateOf("green") }
    val look = remember { mutableStateOf(Look()) }
    var area by remember { mutableStateOf(Size.Zero) }
    val canUndo = board.editable && board.items.any { it.isStroke && it.updatedBy == view.me }
    val addNote = {
        // В середине того, что сейчас видно; следующая — чуть в стороне, чтобы не закрыть прежнюю.
        val middle = look.value.at(Offset(area.width / 2, area.height / 2), area)
        val aside = board.items.size % 6 * 18.0
        act.write(BoardItem.new(BoardItem.NOTE, color, view.me).movedTo(middle.x - BoardItem.NOTE_WIDTH / 2 + aside, middle.y - BoardItem.NOTE_HEIGHT / 2 + aside))
    }
    val microphone = @Composable { view.speaks?.let { on -> IconAction(if (on) Icons.Mic else Icons.MicOff, if (on) "Выключить микрофон" else "Включить микрофон", { act.mute(on) }, tint = if (on) colors.online else colors.danger) } }
    val undo = @Composable { IconAction(Icons.Undo, "Отменить мою линию", act::undo, enabled = canUndo) }
    val tools = @Composable {
        BoardTool.entries.forEach { Toggle(it.icon, it.title, it == tool) { tool = it } }
        IconAction(Icons.Note, "Добавить заметку", addNote)
    }
    val inks = @Composable { INKS.forEach { (name, ink) -> Ink(ink.first, ink.second, name == color) { color = name; if (tool == BoardTool.Eraser) tool = BoardTool.Pen } } }
    val news = @Composable { modifier: Modifier ->
        val text = board.error ?: board.lost ?: when { !board.loaded -> "Открываем доску…"; !board.editable -> "Рисовать можно во время встречи."; else -> null }
        if (text != null) Hint(text, modifier.semantics { liveRegion = LiveRegionMode.Polite }, center = true, color = if (board.error ?: board.lost != null) colors.danger else colors.muted)
    }
    val slate = @Composable { modifier: Modifier -> Slate(view, act, tool, color, look, area, { area = it }, modifier) }
    // На боку доска больше всего: инструменты — по сторонам.
    if (LocalWindowInfo.current.containerDpSize.height <= 480.dp) return Row(Modifier.fillMaxSize().background(colors.background).safeDrawingPadding()) {
        Column(Modifier.fillMaxHeight().padding(horizontal = 4.dp), Arrangement.SpaceBetween, Alignment.CenterHorizontally) {
            IconAction(Icons.Back, "Назад", act::back)
            microphone()
            undo()
        }
        Column(Modifier.weight(1f).fillMaxHeight()) { slate(Modifier.weight(1f).fillMaxWidth()); news(Modifier.fillMaxWidth().padding(4.dp)) }
        if (board.editable) Row {
            Column(Modifier.fillMaxHeight().verticalScroll(rememberScrollState()).selectableGroup(), Arrangement.Center) { tools() }
            Column(Modifier.fillMaxHeight().verticalScroll(rememberScrollState()).selectableGroup(), Arrangement.Center) { inks() }
        }
    }
    Column(Modifier.fillMaxSize().background(colors.background)) {
        TopBar(act::back, { Title(BOARD) }) { if (board.editable) undo(); microphone() }
        slate(Modifier.weight(1f).fillMaxWidth())
        Column(Modifier.fillMaxWidth().background(colors.surface).navigationBarsPadding().padding(vertical = 8.dp), Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally) {
            news(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            if (board.editable) {
                Row(Modifier.selectableGroup(), Arrangement.spacedBy(8.dp)) { tools() }
                Row(Modifier.selectableGroup()) { inks() }
            }
        }
    }
}

@Composable
private fun Toggle(icon: ImageVector, label: String, chosen: Boolean, onClick: () -> Unit) = Box(
    Modifier.size(48.dp).clip(CircleShape).background(if (chosen) colors.selected else Color.Transparent).selectable(chosen, role = Role.RadioButton, onClick = onClick), Alignment.Center,
) { Icon(icon, label, Modifier.size(24.dp), if (chosen) colors.onSelected else colors.text) }

@Composable
private fun Ink(label: String, ink: Color, chosen: Boolean, onClick: () -> Unit) = Box(
    Modifier.size(48.dp).clip(CircleShape).selectable(chosen, role = Role.RadioButton, onClick = onClick).semantics { contentDescription = label }, Alignment.Center,
) {
    if (chosen) Box(Modifier.size(38.dp).border(2.dp, colors.text, CircleShape))
    Box(Modifier.size(28.dp).background(ink, CircleShape).border(1.dp, colors.line, CircleShape))
}

/** Сама доска. Один палец рисует, двигает или стирает, два — приближают и возят. */
@Composable
private fun Slate(view: BoardView, act: BoardActs, tool: BoardTool, color: String, looking: MutableState<Look>, area: Size, onArea: (Size) -> Unit, modifier: Modifier) {
    val board = view.board
    val words = rememberTextMeasurer(32)
    /** Линия под пальцем или заметка, которую тащат. */
    var draft by remember { mutableStateOf<BoardItem?>(null) }
    val now by rememberUpdatedState(view)
    val acts by rememberUpdatedState(act)
    // Касаний за кадр бывает несколько: приближение считаем от последнего, а не от нарисованного.
    var look by looking
    val edge = colors.line
    val paths = remember(board.items) { board.items.filter { it.isStroke }.associate { it.id to it.path() } }
    val notes = board.items.filter { !it.isStroke }.joinToString(". ") { it.text }
    Canvas(
        modifier.clipToBounds().testTag("slate").onSizeChanged { onArea(it.toSize()) }
            .semantics { contentDescription = if (notes.isEmpty()) "Общая доска Комнаты" else "Общая доска Комнаты. Заметки: $notes" }
            // Линия от края экрана — не жест «Назад».
            .systemGestureExclusion { if (board.editable && tool == BoardTool.Pen) look.frame(area).intersect(area.toRect()) else Rect.Zero }
            .pointerInput(tool, color, board.editable) {
                try { touches(tool.takeIf { board.editable }, color, { now }, { acts }, { look }, { look = it }) { draft = it } } finally { draft = null }
            },
    ) {
        val frame = look.frame(size)
        withTransform({ translate(frame.left, frame.top); scale(look.scale(size), look.scale(size), Offset.Zero) }) {
            drawRect(SLATE, size = Size(BoardItem.WIDTH.toFloat(), BoardItem.HEIGHT.toFloat()))
            val held = draft
            board.items.forEach { if (it.id != held?.id) item(it, paths[it.id], words) }
            drawRect(edge, size = Size(BoardItem.WIDTH.toFloat(), BoardItem.HEIGHT.toFloat()), style = Stroke(1.dp.toPx() / look.scale(this@Canvas.size)))
            if (held != null) item(held, if (held.isStroke) held.path() else null, words, held = true)
        }
    }
}

private suspend fun PointerInputScope.touches(tool: BoardTool?, color: String, view: () -> BoardView, act: () -> BoardActs, look: () -> Look, onLook: (Look) -> Unit, onDraft: (BoardItem?) -> Unit) = awaitEachGesture {
    val down = awaitFirstDown()
    val area = size.toSize()
    val start = look().at(down.position, area)
    val items = view().board.items
    fun near(px: Float) = (px / look().scale(area)).toDouble()
    var line = if (tool == BoardTool.Pen && start.onBoard()) BoardItem.new(BoardItem.STROKE, color, view().me).through(start) else null
    val note = if (tool == BoardTool.Move) items.lastOrNull { !it.isStroke && it.touched(start, 0.0) && !view().board.busy(it.id) } else null
    var moved: BoardItem? = null
    var travelled = false
    var pinched = false
    onDraft(line)
    down.consume()
    while (true) {
        val event = awaitPointerEvent()
        val pressed = event.changes.filter { it.pressed }
        if (pressed.size > 1 && !pinched) {
            pinched = true
            // Второй палец лёг почти сразу — хотели приблизить, а не рисовать.
            line?.takeIf { travelled }?.let { act().put(it.finished()) }
            line = null; moved = null
            onDraft(null)
        }
        val change = event.changes.firstOrNull { it.id == down.id }
        if (!travelled && change != null && (change.position - down.position).getDistance() > viewConfiguration.touchSlop) travelled = true
        when {
            pinched -> if (pressed.size > 1) onLook(look().moved(event.calculateZoom(), event.calculateCentroid(useCurrent = false), event.calculatePan(), area))
            change == null -> {}
            !change.pressed -> {
                // Касание перехватила система — правки не было.
                if (!change.isConsumed) when {
                    line != null -> act().put(line.finished())
                    moved != null -> act().put(moved)
                    travelled -> {}
                    note != null -> act().write(note)
                    tool == BoardTool.Eraser -> items.lastOrNull { it.touched(start, near(ERASES.toPx())) && !view().board.busy(it.id) }?.let { act().remove(it) }
                }
                onDraft(null)
            }
            line != null -> {
                (change.historical.map { it.position } + change.position).forEach { p -> look().at(p, area).takeIf { it.onBoard() }?.let { line = line?.through(it) } }
                onDraft(line)
            }
            note != null -> if (travelled) look().at(change.position, area).let { at -> moved = note.movedTo(note.x + at.x - start.x, note.y + at.y - start.y); onDraft(moved) }
            // Мимо заметки — возим саму доску.
            tool != BoardTool.Eraser && travelled -> onLook(look().moved(1f, Offset.Zero, event.calculatePan(), area))
        }
        event.changes.forEach { if (it.pressed) it.consume() }
        if (pressed.isEmpty()) break
    }
}

/** Насколько далеко от линии ластик её ещё достаёт. */
private val ERASES = 14.dp

private fun BoardItem.path() = Path().also { path -> points.forEachIndexed { i, p -> if (i == 0) path.moveTo(p.x.toFloat(), p.y.toFloat()) else path.lineTo(p.x.toFloat(), p.y.toFloat()) } }

/** Размеры — в единицах доски: масштаб уже применён. */
private fun DrawScope.item(item: BoardItem, path: Path?, words: TextMeasurer, held: Boolean = false) {
    val ink = ink(item.color)
    if (path != null) {
        // Пока палец не сдвинулся, у линии одна точка: путь из неё не виден.
        item.points.singleOrNull()?.let { drawCircle(ink, item.width / 2f, Offset(it.x.toFloat(), it.y.toFloat())) }
        return drawPath(path, ink, style = Stroke(item.width.toFloat(), cap = StrokeCap.Round, join = StrokeJoin.Round))
    }
    val at = Offset(item.x.toFloat(), item.y.toFloat())
    val size = Size(BoardItem.NOTE_WIDTH.toFloat(), BoardItem.NOTE_HEIGHT.toFloat())
    val corner = CornerRadius(if (item.kind == BoardItem.NOTE) 2f else 12f)
    drawRoundRect(if (item.kind == BoardItem.NOTE) ink.copy(alpha = 0.18f) else CARD, at, size, corner)
    drawRoundRect(if (held) CHALK else ink.copy(alpha = 0.75f), at, size, corner, style = Stroke(if (held) 2f else 1f))
    val text = words.measure(item.text, TextStyle(CHALK, 14.sp, fontFamily = Onest, lineHeight = 20.sp), TextOverflow.Ellipsis, maxLines = 5, constraints = Constraints(maxWidth = 176), density = Density(1f))
    drawText(text, topLeft = at + Offset(12f, 9f))
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NoteSheet(item: BoardItem, new: Boolean, busy: Boolean, error: String?, onClose: () -> Unit, onRemove: () -> Unit, onSave: (BoardItem) -> Unit) =
    ModalBottomSheet(onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = colors.surface) { NoteBody(item, new, busy, error, onRemove, onSave) }

@Composable
fun NoteBody(item: BoardItem, new: Boolean, busy: Boolean, error: String?, onRemove: () -> Unit, onSave: (BoardItem) -> Unit) {
    var draft by remember(item.id) { mutableStateOf(item) }
    Column(Modifier.verticalScroll(rememberScrollState()).imePadding().navigationBarsPadding().padding(start = 16.dp, end = 16.dp, bottom = 16.dp), Arrangement.spacedBy(12.dp)) {
        Text(if (new) "Новая заметка" else "Заметка", fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold)
        OutlinedTextField(
            draft.text, { draft = draft.copy(text = it.take(BoardItem.MAX_TEXT)) }, Modifier.fillMaxWidth(), label = { Text("Текст") }, minLines = 3, maxLines = 6,
            shape = RoundedCornerShape(18.dp), keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        )
        if (new) Row(Modifier.selectableGroup(), Arrangement.spacedBy(8.dp)) {
            Chip("Заметка", draft.kind == BoardItem.NOTE) { draft = draft.copy(kind = BoardItem.NOTE) }
            Chip("Карточка", draft.kind == BoardItem.CARD) { draft = draft.copy(kind = BoardItem.CARD) }
        }
        Row(Modifier.selectableGroup()) { INKS.forEach { (name, ink) -> Ink(ink.first, ink.second, name == draft.color) { draft = draft.copy(color = name) } } }
        if (error != null) Hint(error, Modifier.semantics { liveRegion = LiveRegionMode.Assertive }, color = colors.danger)
        MainButton(if (new) "Добавить на доску" else "Сохранить", { onSave(draft.copy(text = draft.text.trim())) }, enabled = draft.text.isNotBlank(), busy = busy)
        if (!new) SecondButton("Удалить", onRemove, enabled = !busy, danger = true)
    }
}
