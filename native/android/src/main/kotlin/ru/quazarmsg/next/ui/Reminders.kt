package ru.quazarmsg.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.ZoneId
import kotlinx.coroutines.CoroutineScope
import ru.quazarmsg.core.star.Booking
import ru.quazarmsg.core.star.Gathering
import ru.quazarmsg.core.star.GatheringStep
import ru.quazarmsg.core.star.Reminders
import ru.quazarmsg.core.star.SeriesScope
import kotlin.time.Clock
import kotlin.time.Instant

/** Сбор для ленты: names — кто записался; manager — может начать, отменить и настроить; member — не гость по ссылке. */
data class GatheringView(val lfg: Gathering, val names: List<String>, val joined: Boolean, val manager: Boolean, val member: Boolean = true, val work: Boolean = true)

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun GatheringCard(view: GatheringView, text: Color, quiet: Color, modifier: Modifier, onStep: (GatheringStep) -> Unit, onRemind: () -> Unit) = Column(modifier.fillMaxWidth(), Arrangement.spacedBy(6.dp)) {
    val lfg = view.lfg
    val full = lfg.members.size >= lfg.slots
    Text("🎮 ${lfg.title}", color = text, fontSize = 16.sp, lineHeight = 21.sp, fontWeight = FontWeight.SemiBold)
    Text(when (lfg.status) {
        "cancelled" -> "Сбор отменён"
        "started" -> "Сбор начался. Вход — в списке ${if (view.work) "Комнат" else "Планет"}"
        else -> "${lfg.members.size} из ${lfg.slots}${if (full) ", группа собрана" else ""}${lfg.startsAt?.let { ", начало ${Dates.ahead(it)}" }.orEmpty()}"
    }, color = quiet, fontSize = 13.sp, lineHeight = 18.sp)
    if (view.names.isNotEmpty()) Text(view.names.joinToString(", "), color = quiet, fontSize = 13.sp, lineHeight = 18.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
    if (!lfg.open) return@Column
    lfg.remind?.takeIf { lfg.startsAt != null }?.let { Text(if (it.isEmpty()) "Без напоминаний" else "Напомним ${Reminders.describe(it)}", color = quiet, fontSize = 13.sp, lineHeight = 18.sp) }
    if (view.member && !view.joined && !full) MainButton("Записаться", { onStep(GatheringStep.Join) })
    FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        if (view.manager && lfg.startsAt != null) Action("Напоминания", text, onRemind)
        if (view.manager) Action("Начать сейчас", text) { onStep(GatheringStep.Start) }
        if (view.joined) Action("Выйти из сбора", quiet) { onStep(GatheringStep.Leave) }
        if (view.manager) Action("Отменить", quiet) { onStep(GatheringStep.Cancel) }
    }
}

@Composable
private fun Action(title: String, color: Color, onClick: () -> Unit) =
    Box(Modifier.clip(CircleShape).clickable(role = Role.Button, onClick = onClick).heightIn(min = 44.dp).padding(horizontal = 8.dp), Alignment.Center) { Text(title, color = color, fontSize = 14.sp, fontWeight = FontWeight.SemiBold) }

/** Брони Комнаты. Напоминания меняет автор брони, владелец или админ. */
class BookingsView(val list: List<Booking>, val myId: String, val admin: Boolean, val onRemind: (Booking) -> Unit)

fun LazyListScope.bookings(view: BookingsView) {
    if (view.list.isEmpty()) return
    item("bookings") { Subtitle("Брони, время московское", Modifier.padding(horizontal = 8.dp)) }
    items(view.list, { "booking/${it.id}" }) { b ->
        val own = b.createdBy == view.myId || view.admin
        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(start = 24.dp, end = if (own) 12.dp else 24.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(b.title, fontSize = 16.sp, lineHeight = 21.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text("${Dates.ahead(b.startsAt, Dates.MOSCOW)}–${Dates.clock(b.endsAt, Dates.MOSCOW)}", color = colors.muted, fontSize = 13.sp, lineHeight = 17.sp)
                if (b.remind != null) Text(if (b.remind!!.isEmpty()) "Без напоминаний" else "Напомним ${Reminders.describe(b.remind!!)}", color = colors.muted, fontSize = 13.sp, lineHeight = 17.sp)
            }
            if (own) IconAction(Icons.Bell, "Напоминания: ${b.title}", { view.onRemind(b) }, tint = colors.online)
        }
    }
}

/** Когда напомнить: несколько вариантов сразу и свои. series — спросить, у каких встреч серии менять. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RemindSheet(
    name: String, startsAt: String, now: List<Int>?, usual: List<Int>, series: Boolean, app: CoroutineScope, onClose: () -> Unit, zone: ZoneId = ZoneId.systemDefault(),
    onSave: suspend (List<Int>?, SeriesScope) -> Unit,
) = ModalBottomSheet(onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = colors.surface) {
    val doing = rememberDoing(app)
    var value by remember { mutableStateOf(now) }
    var scope by remember { mutableStateOf(SeriesScope.One) }
    RemindBody(name, startsAt, value, usual, scope.takeIf { series }, doing.busy, doing.error, { value = it }, { scope = it }, { doing.run({ onSave(value, scope) }) { onClose() } }, zone)
}

private enum class Span(val minutes: Int, val title: String) { Minutes(1, "минут"), Hours(60, "часов"), Days(1440, "дней") }

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RemindBody(
    name: String, startsAt: String, value: List<Int>?, usual: List<Int>, scope: SeriesScope?, busy: Boolean, error: String?,
    onChange: (List<Int>?) -> Unit, onScope: (SeriesScope) -> Unit, onSave: () -> Unit, zone: ZoneId = ZoneId.systemDefault(),
) = Column(Modifier.verticalScroll(rememberScrollState()).imePadding().navigationBarsPadding().padding(horizontal = 24.dp).padding(bottom = 16.dp), Arrangement.spacedBy(10.dp)) {
    val chosen = value ?: usual
    var amount by remember { mutableStateOf("") }
    var span by remember { mutableStateOf(Span.Minutes) }
    Text("Когда напомнить", fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold)
    Hint("$name, начало ${Dates.ahead(startsAt, zone)}${if (zone == Dates.MOSCOW) " по Москве" else ""}. Напоминания придут всем участникам.")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Reminders.sorted(Reminders.PRESETS + chosen).forEach { m ->
            val on = m in chosen
            Toggle(Reminders.label(m), on, on || chosen.size < Reminders.MOST) { onChange(Reminders.sorted(if (on) chosen - m else chosen + m)) }
        }
    }
    val own = amount.toIntOrNull()?.let { it * span.minutes }
    val fits = own != null && own in 1..Reminders.EARLIEST && chosen.size < Reminders.MOST
    Text("Своё время до начала", color = colors.muted, fontSize = 14.sp)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Field(amount, { amount = it.filter(Char::isDigit).take(4) }, "За", Modifier.width(104.dp), keyboard = KeyboardOptions(keyboardType = KeyboardType.Number))
        FlowRow(Modifier.weight(1f).selectableGroup(), horizontalArrangement = Arrangement.spacedBy(6.dp)) { Span.entries.forEach { s -> Chip(s.title, span == s) { span = s } } }
    }
    LinkButton("Добавить", { onChange(Reminders.sorted(chosen + own!!)); amount = "" }, enabled = fits)
    if (own != null && own !in 1..Reminders.EARLIEST) Hint("От 1 минуты до 30 дней")
    if (chosen.isEmpty()) Hint("Напоминаний не будет")
    val late = runCatching { Instant.parse(startsAt) }.getOrNull()?.let { Reminders.missed(chosen, it, Clock.System.now()) }.orEmpty()
    if (late.isNotEmpty()) Hint("Уже не успеет: ${late.joinToString(", ") { Reminders.label(it).lowercase() }}")
    if (value != null) LinkButton("Вернуть как обычно: ${Reminders.describe(usual)}", { onChange(null) })
    if (scope != null) {
        SeriesChoice("Каким встречам серии", listOf("Только этой", "Этой и следующим", "Всем"), scope, onScope)
    }
    if (error != null) Hint(error, color = colors.danger)
    MainButton("Сохранить", onSave, busy = busy)
}

/** Какие встречи серии менять; titles — по порядку SeriesScope. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SeriesChoice(title: String, titles: List<String>, scope: SeriesScope, onScope: (SeriesScope) -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
    Text(title, color = colors.muted, fontSize = 14.sp)
    FlowRow(Modifier.selectableGroup(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SeriesScope.entries.forEach { s -> Chip(titles[s.ordinal], scope == s) { onScope(s) } }
    }
}

/** Плашка, которых можно выбрать несколько. */
@Composable
internal fun Toggle(text: String, on: Boolean, enabled: Boolean, onClick: () -> Unit) = Box(Modifier.heightIn(min = 48.dp).toggleable(on, enabled, Role.Checkbox) { onClick() }, Alignment.Center) {
    Row(
        Modifier.background(if (on) colors.selected else Color.Transparent, CircleShape).border(1.dp, if (on) colors.online else colors.line, CircleShape).padding(horizontal = 14.dp, vertical = 8.dp),
        Arrangement.spacedBy(6.dp), Alignment.CenterVertically,
    ) {
        if (on) Icon(Icons.Check, null, Modifier.size(16.dp), colors.online)
        Text(text, color = if (on) colors.onSelected else colors.muted, fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium)
    }
}
