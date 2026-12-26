package ru.quazarmsg.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.StarTask
import ru.quazarmsg.core.star.TaskClock
import ru.quazarmsg.core.star.TaskDraft

/** Поля формы задачи. due — день: 2026-12-30; channel — Спутник, его выбирают только у новой. */
data class TaskForm(val title: String = "", val assignee: String? = null, val due: String? = null, val days: String = "", val hours: String = "", val channel: String? = null) {
    val estimate get() = TaskClock.estimate(days, hours)
    fun draft() = TaskDraft(title, assignee, due, estimate, channel)

    companion object {
        fun of(task: StarTask) = TaskClock.fields(task.estimateHours).let { (days, hours) -> TaskForm(task.title, task.assigneeId, task.dueOn, days, hours, task.channelId) }
        val Saver = listSaver<TaskForm?, String?>({ f -> if (f == null) emptyList() else listOf(f.title, f.assignee, f.due, f.days, f.hours, f.channel) }) { TaskForm(it[0]!!, it[1], it[2], it[3]!!, it[4]!!, it[5]) }
    }
}

/** id — null у новой задачи. */
@Composable
fun TaskFormRoute(account: Account, starId: String, id: String?, app: CoroutineScope, onBack: () -> Unit, onDone: (StarTask) -> Unit) {
    val stars = account.stars
    val all by stars.stars.collectAsStateWithLifecycle()
    val star = all[starId] ?: return LaunchedEffect(Unit) { onBack() }
    val doing = rememberDoing(app)
    val request = rememberSaveable { UUID.randomUUID().toString() }
    var before by remember { mutableStateOf<StarTask?>(null) }
    var form by rememberSaveable(stateSaver = TaskForm.Saver) { mutableStateOf(if (id == null) TaskForm() else null) }
    if (id != null) LaunchedEffect(Unit) { doing.run({ stars.task(starId, id) }) { before = it; if (form == null) form = TaskForm.of(it) } }
    val now = form
    if (now == null || id != null && before == null) return Column(Modifier.fillMaxSize()) {
        TopBar(onBack, { Title("Изменить задачу") })
        Centered { doing.error?.let { Hint(it, center = true) } ?: CircularProgressIndicator(Modifier.size(32.dp), colors.accent, 3.dp) }
    }
    TaskFormScreen(star, id == null, now, doing.busy, doing.error, { form = it }, onBack) {
        doing.run({ before?.let { stars.editTask(it, now.draft()) } ?: stars.createTask(starId, request, now.draft()) }, onDone)
    }
}

private enum class Picking { Person, Day, Satellite }

@Composable
fun TaskFormScreen(star: Star, new: Boolean, form: TaskForm, busy: Boolean, error: String?, onChange: (TaskForm) -> Unit, onBack: () -> Unit, onDone: () -> Unit) {
    var picking by remember { mutableStateOf<Picking?>(null) }
    val tooLong = (form.estimate ?: 0) > TaskClock.MAX_ESTIMATE
    FormScreen(if (new) "Новая задача" else "Изменить задачу", onBack, if (new) "Создать задачу" else "Сохранить", form.title.isNotBlank() && !tooLong, busy, error, onDone) {
        Field(form.title, { onChange(form.copy(title = it.take(160))) }, "Название", keyboard = SENTENCES)
        Label("Исполнитель")
        Choice(Icons.Person, form.assignee?.let(star::personName) ?: "Без исполнителя", { picking = Picking.Person })
        Label("Срок")
        Choice(Icons.Calendar, form.due?.let { runCatching { Dates.full(LocalDate.parse(it)) }.getOrNull() } ?: "Без срока", { picking = Picking.Day }, "Убрать срок".takeIf { form.due != null }) { onChange(form.copy(due = null)) }
        Label("Оценка")
        TwoNumbers(form.days, "Дни", form.hours, "Часы", 3) { days, hours -> onChange(form.copy(days = days, hours = hours)) }
        if (tooLong) Hint("Не больше 999 дней", color = colors.danger) else Hint("Достаточно одного поля. День — ${TaskClock.HOURS_IN_DAY} часов.")
        if (new && star.taskSatellites.isNotEmpty()) {
            Label("Спутник")
            Choice(Icons.Hash, star.taskSatellites.firstOrNull { it.id == form.channel }?.name ?: "Без Спутника", { picking = Picking.Satellite })
        }
    }
    val close = { picking = null }
    when (picking) {
        Picking.Person -> Sheet(close) {
            Options("Исполнитель", listOf(null to "Без исполнителя") + star.members.map { it.user.id to it.user.title }, form.assignee) { close(); onChange(form.copy(assignee = it)) }
        }
        Picking.Satellite -> Sheet(close) {
            Options("Спутник", listOf(null to "Без Спутника") + star.taskSatellites.map { it.id to it.name }, form.channel) { close(); onChange(form.copy(channel = it)) }
        }
        Picking.Day -> DayPicker(form.due, close) { close(); onChange(form.copy(due = it)) }
        null -> {}
    }
}

/** Строка с выбранным: нажатие открывает выбор. */
@Composable
private fun Choice(icon: ImageVector, text: String, onClick: () -> Unit, clearLabel: String? = null, onClear: () -> Unit = {}) {
    val shape = RoundedCornerShape(18.dp)
    Row(Modifier.fillMaxWidth().clip(shape).background(colors.surface).border(1.dp, colors.line, shape), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).clickable(onClickLabel = "Выбрать", role = Role.Button, onClick = onClick).heightIn(min = 56.dp).padding(horizontal = 16.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            Icon(icon, null, Modifier.size(20.dp), colors.accentText)
            Text(text, Modifier.weight(1f), fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (clearLabel == null) Icon(Icons.Down, null, Modifier.size(18.dp), colors.muted)
        }
        if (clearLabel != null) IconAction(Icons.Close, clearLabel, onClear, tint = colors.muted)
    }
}

@Composable
private fun Options(title: String, all: List<Pair<String?, String>>, chosen: String?, onPick: (String?) -> Unit) = LazyColumn(Modifier.selectableGroup(), contentPadding = PaddingValues(bottom = 12.dp)) {
    item { Text(title, Modifier.padding(horizontal = 24.dp, vertical = 8.dp), fontSize = 20.sp, fontWeight = FontWeight.SemiBold) }
    items(all, { it.first.orEmpty() }) { (id, name) ->
        Row(Modifier.fillMaxWidth().selectable(id == chosen, role = Role.RadioButton) { onPick(id) }.heightIn(min = 52.dp).padding(horizontal = 24.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            Text(name, Modifier.weight(1f), if (id == null) colors.muted else colors.text, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (id == chosen) Icon(Icons.Check, null, tint = colors.accentText)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DayPicker(day: String?, onClose: () -> Unit, onPick: (String) -> Unit) {
    // Календарь считает дни в UTC, часовой пояс телефона тут ни при чём.
    val start = day?.let { runCatching { LocalDate.parse(it) }.getOrNull() } ?: LocalDate.now()
    val state = rememberDatePickerState(start.atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli())
    DatePickerDialog(onClose, {
        LinkButton("Выбрать", { state.selectedDateMillis?.let { onPick(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString()) } }, enabled = state.selectedDateMillis != null)
    }, dismissButton = { LinkButton("Отмена", onClose) }) { DatePicker(state) }
}
