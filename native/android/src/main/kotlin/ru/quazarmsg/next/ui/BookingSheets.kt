package ru.quazarmsg.next.ui

import android.app.TimePickerDialog
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CoroutineScope
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.star.Booking
import ru.quazarmsg.core.star.Reminders
import ru.quazarmsg.core.star.RoomDays
import ru.quazarmsg.core.star.SeriesScope
import ru.quazarmsg.core.star.Span

/** Что вписано в окно брони. from и length — в минутах, day — московский день. */
data class BookingForm(
    val editing: Booking? = null, val title: String = "", val day: Long, val from: Int, val length: Int,
    val attendees: List<String> = emptyList(), val record: Boolean = true, val scope: SeriesScope = SeriesScope.One,
) {
    val starts get() = RoomDays.instant(day, from)
    val ends get() = RoomDays.instant(day, from + length)

    companion object {
        /** Время не выбрали — первое свободное в этот день, а если его нет, завтра утром. */
        fun new(view: CalendarView, day: Long, span: Span?): BookingForm {
            val record = !view.star.isGuide
            if (span != null) return BookingForm(record = record, day = day, from = span.from, length = span.length)
            val near = day.coerceIn(view.today, view.today + RoomDays.AHEAD)
            val free = RoomDays.free(view.taken(near), near, view.now).firstOrNull()
            return if (free != null) BookingForm(record = record, day = near, from = free.from, length = minOf(free.length, 60)) else BookingForm(record = record, day = minOf(near + 1, view.today + RoomDays.AHEAD), from = 10 * 60, length = 60)
        }

        fun of(b: Booking): BookingForm {
            val starts = b.starts!!
            return BookingForm(b, b.title, RoomDays.day(starts), RoomDays.minutes(starts), (b.ends!! - starts).inWholeMinutes.toInt(), b.attendees, b.record)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TallSheet(onClose: () -> Unit, content: @Composable () -> Unit) =
    ModalBottomSheet(onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = colors.surface) { content() }

@Composable
internal fun SheetBody(content: @Composable ColumnScope.() -> Unit) =
    Column(Modifier.verticalScroll(rememberScrollState()).imePadding().navigationBarsPadding().padding(horizontal = 24.dp).padding(bottom = 16.dp), Arrangement.spacedBy(10.dp)) { content() }

/** Карточка встречи: что, когда, кто — и действия тем, кому можно. */
@Composable
internal fun BookingSheet(view: CalendarView, booking: Booking, onClose: () -> Unit, onEdit: (Booking) -> Unit, onRemind: (Booking) -> Unit, onCancel: (Booking) -> Unit) =
    TallSheet(onClose) { BookingBody(view, booking, { onEdit(booking) }, { onRemind(booking) }) { onCancel(booking) } }

@Composable
fun BookingBody(view: CalendarView, b: Booking, onEdit: () -> Unit, onRemind: () -> Unit, onCancel: () -> Unit) = SheetBody {
    Text(b.title, fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold)
    val form = remember(b) { BookingForm.of(b) }
    Fact(if (view.live(b)) "Идёт сейчас" else "Когда", "${dayTitle(form.day)}, ${RoomDays.clock(Span(form.from, form.from + form.length))} по Москве")
    Fact("Кто бронирует", view.author(b))
    if (b.attendees.isNotEmpty()) Fact("Позвали", b.attendees.joinToString(", ") { id -> if (id == view.myId) "вас" else view.star.members.firstOrNull { it.user.id == id }?.user?.title ?: "бывший участник" })
    if (b.seriesId != null) Fact("Повтор", "встреча повторяется")
    if (b.record) Fact("Запись", "включится сама")
    if (!view.past(b)) Fact("Напоминания", (b.remind ?: Reminders.BOOKING).let(Reminders::describe).replaceFirstChar(Char::uppercase))
    if (!view.past(b) && (b.createdBy == view.myId || view.star.isAdmin)) {
        SecondButton("Изменить", onEdit)
        SecondButton("Когда напомнить", onRemind)
        SecondButton("Отменить бронь", onCancel, danger = true)
    }
}

@Composable
private fun Fact(name: String, value: String) = Column(Modifier.fillMaxWidth().semantics(true) {}) {
    Text(name, color = colors.muted, fontSize = 13.sp, lineHeight = 17.sp)
    Text(value, fontSize = 16.sp, lineHeight = 21.sp)
}

@Composable
internal fun BookingFormSheet(account: Account, view: CalendarView, start: BookingForm, app: CoroutineScope, onClose: () -> Unit) = TallSheet(onClose) {
    val doing = rememberDoing(app)
    var form by remember { mutableStateOf(start) }
    BookingFormBody(view, form, doing.busy, doing.error, { form = it; doing.error = null }) {
        // В «Путеводной» хватит имени ученика.
        val f = if (view.star.isGuide && form.title.isBlank()) form.copy(title = view.room.name) else form
        val old = f.editing
        doing.run({
            if (old == null) account.stars.book(view.star.id, view.room.id, f.title, f.starts, f.ends, f.attendees, f.record)
            else account.stars.rebook(view.star.id, old, f.title, f.starts, f.ends, f.attendees, f.record, f.scope)
        }) { onClose() }
    }
}

private val LENGTHS = listOf(15, 30, 45, 60, 90, 120, 180, 240, 480)
/** Стольких участников показываем сразу; остальных ищут по имени. */
private const val PEOPLE = 8

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun BookingFormBody(view: CalendarView, form: BookingForm, busy: Boolean, error: String?, onChange: (BookingForm) -> Unit, onSave: () -> Unit) = SheetBody {
    val context = LocalContext.current
    Text(if (form.editing == null) "Новая бронь" else "Изменить бронь", fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold)
    Hint("${view.room.name}, время московское")
    Field(form.title, { onChange(form.copy(title = it.take(100))) }, "О чём встреча", keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences), placeholder = view.room.name.takeIf { view.star.isGuide })
    if (form.editing?.seriesId != null) SeriesChoice("Каким встречам серии", listOf("Только этой", "Этой и следующим", "Всем"), form.scope) {
        // У нескольких встреч серии меняется только время, день у каждой свой.
        onChange(form.copy(scope = it, day = if (it == SeriesScope.One) form.day else BookingForm.of(form.editing).day))
    }
    Stepper(dayTitle(form.day), "На день раньше", "На день позже", form.scope == SeriesScope.One && form.day > view.today, form.scope == SeriesScope.One && form.day < view.today + RoomDays.AHEAD) { onChange(form.copy(day = form.day + it)) }
    Stepper(RoomDays.clock(Span(form.from, form.from + form.length)), "На 15 минут раньше", "На 15 минут позже", form.from > 0, form.from + RoomDays.SNAP < RoomDays.DAY, {
        TimePickerDialog(context, { _, h, m -> onChange(form.copy(from = h * 60 + m)) }, form.from / 60, form.from % 60, true).show()
    }) { onChange(form.copy(from = if (it > 0) (form.from / RoomDays.SNAP + 1) * RoomDays.SNAP else (form.from - 1) / RoomDays.SNAP * RoomDays.SNAP)) }
    Text("Сколько длится", color = colors.muted, fontSize = 14.sp)
    FlowRow(Modifier.selectableGroup(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        (LENGTHS + form.length).distinct().sorted().forEach { m -> Chip(RoomDays.duration(m), form.length == m) { onChange(form.copy(length = m)) } }
    }
    val clash = (view.taken(form.day) + view.taken(form.day + 1)).map { it.booking }.firstOrNull { b -> b.id != form.editing?.id && b.starts!! < form.ends && b.ends!! > form.starts }
    val late = form.ends <= view.now
    when {
        late -> Hint("Это время уже прошло", color = colors.danger)
        clash != null -> Hint(if (view.star.isGuide) "У вас в это время встреча: «${clash.title}»" else "Комната занята: «${clash.title}», ${view.author(clash)}", color = colors.danger)
    }
    People(view, form.attendees) { onChange(form.copy(attendees = it)) }
    if (view.star.isGuide) Hint("Напоминания придут вам. Ученик увидит время на своей странице.")
    else Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).toggleable(form.record, role = Role.Switch) { onChange(form.copy(record = it)) }.heightIn(min = 56.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) { Text("Записывать встречу", fontWeight = FontWeight.Medium); Hint("Запись включится сама, когда соберутся участники") }
        Switch(form.record, null)
    }
    if (form.editing == null) Hint("Повторяющуюся встречу пока можно создать на сайте quazar-msg.ru.")
    if (error != null) Hint(error, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = colors.danger)
    GreenButton(if (form.editing == null) "Забронировать" else "Сохранить", onSave, (form.title.isNotBlank() || view.star.isGuide) && !late && clash == null, busy)
}

/** Значение и стрелки по бокам; нажатие на само значение — точный выбор, если он есть. */
@Composable
private fun Stepper(text: String, less: String, more: String, canLess: Boolean, canMore: Boolean, onPick: (() -> Unit)? = null, onStep: (Int) -> Unit) = Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(colors.surfaceHigh).heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically,
) {
    IconAction(Icons.Earlier, less, { onStep(-1) }, enabled = canLess)
    Text(
        text, Modifier.weight(1f).then(if (onPick != null) Modifier.clickable(onClickLabel = "Выбрать время", role = Role.Button, onClick = onPick) else Modifier).padding(vertical = 14.dp).semantics { liveRegion = LiveRegionMode.Polite },
        fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center,
    )
    IconAction(Icons.Later, more, { onStep(1) }, enabled = canMore)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun People(view: CalendarView, chosen: List<String>, onChange: (List<String>) -> Unit) {
    val others = view.star.members.map { it.user }.filter { it.id != view.myId }
    if (others.isEmpty()) return
    var search by remember { mutableStateOf("") }
    Text("Кого позвать", color = colors.muted, fontSize = 14.sp)
    if (others.size > PEOPLE) Field(search, { search = it }, "Найти по имени")
    val found = others.filter { it.id !in chosen && it.title.contains(search.trim(), ignoreCase = true) }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        (others.filter { it.id in chosen } + found.take(PEOPLE)).forEach { user ->
            val on = user.id in chosen
            Toggle(user.title, on, true) { onChange(if (on) chosen - user.id else chosen + user.id) }
        }
    }
    if (found.size > PEOPLE) Hint("И ещё ${found.size - PEOPLE}, их можно найти по имени")
}

@Composable
internal fun CancelSheet(account: Account, starId: String, booking: Booking, app: CoroutineScope, onClose: () -> Unit) = TallSheet(onClose) {
    val doing = rememberDoing(app)
    var scope by remember { mutableStateOf(SeriesScope.One) }
    CancelBody(booking, scope, doing.busy, doing.error, { scope = it }, account.stars.isGuide(starId)) { doing.run({ account.stars.cancel(starId, booking, scope) }) { onClose() } }
}

@Composable
fun CancelBody(booking: Booking, scope: SeriesScope, busy: Boolean, error: String?, onScope: (SeriesScope) -> Unit, guide: Boolean = false, onCancel: () -> Unit) = SheetBody {
    Text("Отменить бронь?", fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold)
    Hint("«${booking.title}», ${Dates.ahead(booking.startsAt, Dates.MOSCOW)} по Москве. ${if (guide) "Со страницы ученика она исчезнет." else "Участникам придёт уведомление."}")
    if (booking.seriesId != null) SeriesChoice("Какие встречи отменить", listOf("Только эту", "Эту и следующие", "Все"), scope, onScope)
    if (error != null) Hint(error, color = colors.danger)
    SecondButton("Отменить бронь", onCancel, enabled = !busy, danger = true)
}
