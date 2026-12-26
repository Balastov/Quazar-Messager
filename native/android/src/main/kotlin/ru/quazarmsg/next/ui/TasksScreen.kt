package ru.quazarmsg.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.StarTask
import ru.quazarmsg.core.star.TaskClock
import ru.quazarmsg.core.star.TaskTime

private val STATUSES = listOf(StarTask.OPEN to "Открыта", StarTask.WORKING to "В работе", StarTask.DONE to "Готово")
private val NUMBERS = KeyboardOptions(keyboardType = KeyboardType.Number)

internal fun Star.personName(id: String?) = members.firstOrNull { it.user.id == id }?.user?.title ?: "Бывший участник"
private fun Star.assignee(task: StarTask) = if (task.assigneeId == null) "Без исполнителя" else personName(task.assigneeId)
/** «до 15 января»: другой год называем, а сегодняшний день — словом. */
private fun due(task: StarTask): String? {
    val day = task.dueOn?.let { runCatching { LocalDate.parse(it) }.getOrNull() } ?: return null
    return "до " + if (day == LocalDate.now()) "сегодня" else Dates.full(day)
}

/** Растёт, когда на сервере что-то изменилось в задачах этой Звезды или вернулась связь. */
@Composable
private fun taskChanges(account: Account, starId: String): Int {
    var changes by remember { mutableIntStateOf(0) }
    val connected by account.connected.collectAsStateWithLifecycle()
    LaunchedEffect(starId) { account.stars.tasksChanged.collect { if (it == starId) changes++ } }
    LaunchedEffect(connected) { if (connected) changes++ }
    return changes
}

@Composable
fun TasksRoute(account: Account, starId: String, onBack: () -> Unit, onNew: () -> Unit, onOpen: (StarTask) -> Unit) {
    val all by account.stars.stars.collectAsStateWithLifecycle()
    val star = all[starId] ?: return LaunchedEffect(Unit) { onBack() }
    val scope = rememberCoroutineScope()
    val changes = taskChanges(account, starId)
    var mine by rememberSaveable { mutableStateOf(false) }
    var tasks by remember { mutableStateOf<List<StarTask>?>(null) }
    var more by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(mine, changes) {
        try { val page = account.stars.tasks(starId, mine); tasks = page.items; more = page.more; error = null }
        catch (e: ApiException) { error = e.message }
    }
    TasksScreen(star, tasks, mine, more, busy, error, { if (mine != it) { mine = it; tasks = null } }, {
        val shown = tasks
        val last = shown?.lastOrNull()
        if (!busy && last != null) {
            busy = true
            scope.launch {
                try {
                    val page = account.stars.tasks(starId, mine, last)
                    // Пока ждали, список могли обновить или сменить: чужую страницу к нему не клеим.
                    if (tasks === shown) { tasks = shown + page.items; more = page.more; error = null }
                } catch (e: ApiException) { error = e.message } finally { busy = false }
            }
        }
    }, onBack, onNew, onOpen)
}

@Composable
fun TasksScreen(
    star: Star, tasks: List<StarTask>?, mine: Boolean, more: Boolean, busy: Boolean, error: String?,
    onMine: (Boolean) -> Unit, onMore: () -> Unit, onBack: () -> Unit, onNew: () -> Unit, onOpen: (StarTask) -> Unit,
) = Column(Modifier.fillMaxSize()) {
    TopBar(onBack, { Title("Задачи") }) { if (star.rulesAccepted) IconAction(Icons.Attach, "Новая задача", onNew, tint = colors.accentText) }
    Row(Modifier.selectableGroup().padding(horizontal = 16.dp), Arrangement.spacedBy(8.dp)) {
        Chip("Все", !mine) { onMine(false) }
        Chip("Назначены мне", mine) { onMine(true) }
    }
    if (error != null) Hint(error, Modifier.padding(horizontal = 20.dp, vertical = 8.dp), color = colors.danger)
    when {
        tasks == null -> if (error == null) Centered { CircularProgressIndicator(Modifier.size(32.dp), colors.accent, 3.dp) }
        tasks.isEmpty() -> Centered { Hint(if (mine) "Вам пока ничего не назначено." else "Задач пока нет. Создать первую можно кнопкой «+» вверху.", center = true) }
        else -> LazyColumn(Modifier.fillMaxSize().navigationBarsPadding(), contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(tasks, { it.id }) { TaskRow(star, it) { onOpen(it) } }
            if (more) item("more") { SecondButton("Показать ещё", onMore, enabled = !busy) }
        }
    }
}

@Composable
private fun TaskRow(star: Star, task: StarTask, onClick: () -> Unit) {
    val shape = RoundedCornerShape(20.dp)
    Column(Modifier.fillMaxWidth().clip(shape).background(colors.surface).border(1.dp, colors.line, shape).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp), Arrangement.spacedBy(4.dp)) {
        Text(task.title, fontSize = 16.sp, lineHeight = 21.sp, fontWeight = FontWeight.SemiBold, maxLines = 3, overflow = TextOverflow.Ellipsis)
        Hint(listOfNotNull(star.assignee(task), due(task)).joinToString(", "))
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
            Text(STATUSES.firstOrNull { it.first == task.status }?.second ?: task.status, Modifier.weight(1f), if (task.status == StarTask.DONE) colors.online else colors.accentText, fontSize = 14.sp, fontWeight = FontWeight.Medium)
            val estimate = task.estimateHours?.let(TaskClock::estimateText)
            val spent = task.spentMinutes.takeIf { it > 0 }?.let(TaskClock::spentText)
            if (estimate != null || spent != null) {
                Icon(Icons.Clock, "Время", Modifier.size(15.dp), colors.muted)
                Hint(listOfNotNull(spent, estimate).joinToString(" из "))
            }
        }
    }
}

interface TaskActs {
    fun back()
    fun edit()
    fun status(value: String)
    fun estimate(hours: Int?)
    /** done — когда сервер списал. */
    fun log(minutes: Int, comment: String, done: () -> Unit)
    fun delete(entry: TaskTime)
}

@Composable
fun TaskRoute(account: Account, starId: String, id: String, app: CoroutineScope, onBack: () -> Unit, onEdit: () -> Unit) {
    val stars = account.stars
    val all by stars.stars.collectAsStateWithLifecycle()
    val star = all[starId] ?: return LaunchedEffect(Unit) { onBack() }
    val changes = taskChanges(account, starId)
    val doing = rememberDoing(app)
    var task by remember { mutableStateOf<StarTask?>(null) }
    var time by remember { mutableStateOf<List<TaskTime>?>(null) }
    var failed by remember { mutableStateOf<String?>(null) }
    var mine by remember { mutableIntStateOf(0) }
    // Меняется после удачной записи: повтор после обрыва связи не спишет время дважды.
    var request by rememberSaveable { mutableStateOf(UUID.randomUUID().toString()) }
    LaunchedEffect(changes, mine) {
        try { task = stars.task(starId, id); time = stars.taskTime(starId, id); failed = null }
        catch (e: ApiException) { failed = e.message }
    }
    val now = task ?: return Column(Modifier.fillMaxSize()) {
        TopBar(onBack, { Title("Задача") })
        Centered { if (failed == null) CircularProgressIndicator(Modifier.size(32.dp), colors.accent, 3.dp) else Hint(failed!!, center = true) }
    }
    TaskScreen(star, now, time, account.myId, doing.busy, doing.error ?: failed, object : TaskActs {
        override fun back() = onBack()
        override fun edit() = onEdit()
        override fun status(value: String) = doing.run({ stars.setTaskStatus(now, value) }) { task = it }
        override fun estimate(hours: Int?) = doing.run({ stars.setTaskEstimate(now, hours) }) { task = it }
        override fun log(minutes: Int, comment: String, done: () -> Unit) = doing.run({ stars.logTime(now, request, minutes, comment) }) { request = UUID.randomUUID().toString(); mine++; done() }
        override fun delete(entry: TaskTime) = doing.run({ stars.deleteTime(now, entry) }) { mine++ }
    })
}

/** Два числа через черту: дни и часы или часы и минуты. */
@Composable
internal fun TwoNumbers(first: String, firstLabel: String, second: String, secondLabel: String, firstLength: Int, onChange: (String, String) -> Unit) = Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
    Field(first, { onChange(TaskClock.digits(it, firstLength), second) }, firstLabel, Modifier.weight(1f), keyboard = NUMBERS)
    Text("/", color = colors.muted, fontSize = 20.sp)
    Field(second, { onChange(first, TaskClock.digits(it, 2)) }, secondLabel, Modifier.weight(1f), keyboard = NUMBERS)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TaskScreen(star: Star, task: StarTask, time: List<TaskTime>?, myId: String, busy: Boolean, error: String?, act: TaskActs) = Column(Modifier.fillMaxSize().imePadding()) {
    // Кому что можно, как на сайте; последнее слово за сервером.
    val manages = star.rulesAccepted && (star.isAdmin || task.createdBy == myId)
    TopBar(act::back, { Title("Задача") }) { if (manages) IconAction(Icons.Edit, "Изменить задачу", act::edit) }
    val editable = manages || star.rulesAccepted && task.assigneeId == myId
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).navigationBarsPadding().padding(horizontal = 20.dp, vertical = 8.dp), Arrangement.spacedBy(12.dp)) {
        Text(task.title, fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold)
        val place = star.channels.firstOrNull { it.id == task.channelId }?.let { "Спутник «${it.name}»" }
        Hint(listOfNotNull(star.assignee(task), due(task), place).joinToString(", "))
        if (error != null) Hint(error, color = colors.danger)
        if (editable) FlowRow(Modifier.selectableGroup(), Arrangement.spacedBy(8.dp)) {
            STATUSES.forEach { (value, title) -> Chip(title, task.status == value) { if (!busy && task.status != value) act.status(value) } }
        } else Text(STATUSES.firstOrNull { it.first == task.status }?.second ?: task.status, color = if (task.status == StarTask.DONE) colors.online else colors.accentText, fontWeight = FontWeight.Medium)

        if (editable) Estimate(task, busy, act)
        Spent(star, task, time)
        if (star.rulesAccepted) LogTime(busy, act)
        time?.forEach { Entry(star, it, it.userId == myId && star.rulesAccepted, busy) { act.delete(it) } }
    }
}

@Composable
private fun Estimate(task: StarTask, busy: Boolean, act: TaskActs) {
    val (d, h) = TaskClock.fields(task.estimateHours)
    var days by rememberSaveable(task.estimateHours) { mutableStateOf(d) }
    var hours by rememberSaveable(task.estimateHours) { mutableStateOf(h) }
    val typed = TaskClock.estimate(days, hours)
    Label("Оценка")
    TwoNumbers(days, "Дни", hours, "Часы", 3) { first, second -> days = first; hours = second }
    when {
        typed != null && typed > TaskClock.MAX_ESTIMATE -> Hint("Не больше 999 дней", color = colors.danger)
        typed != task.estimateHours -> SecondButton(if (typed == null) "Убрать оценку" else "Сохранить оценку", { act.estimate(typed) }, enabled = !busy)
        else -> Hint("Достаточно одного поля. День — 8 часов.")
    }
}

@Composable
private fun Spent(star: Star, task: StarTask, time: List<TaskTime>?) {
    val shape = RoundedCornerShape(20.dp)
    val spent = time?.sumOf { it.minutes } ?: task.spentMinutes
    val estimate = (task.estimateHours ?: 0) * 60
    val over = estimate in 1..<spent
    Column(Modifier.fillMaxWidth().clip(shape).background(colors.surface).border(1.dp, colors.line, shape).padding(16.dp), Arrangement.spacedBy(8.dp)) {
        Text("Списано ${TaskClock.spentText(spent)}", fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold)
        if (estimate > 0) {
            Hint(if (over) "На ${TaskClock.spentText(spent - estimate)} больше оценки в ${TaskClock.estimateText(task.estimateHours!!)}" else "Из ${TaskClock.estimateText(task.estimateHours!!)}")
            Box(Modifier.fillMaxWidth().height(6.dp).clip(CircleShape).background(colors.surfaceHigh)) {
                Box(Modifier.fillMaxWidth((spent.toFloat() / estimate).coerceAtMost(1f)).fillMaxHeight().background(if (over) EjectYellow else colors.online))
            }
        }
        val people = TaskClock.byPerson(time.orEmpty())
        if (people.size > 1) people.forEach { (who, sum) ->
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) { Hint(star.personName(who), Modifier.weight(1f)); Hint(TaskClock.spentText(sum)) }
        }
    }
}

@Composable
private fun LogTime(busy: Boolean, act: TaskActs) {
    var hours by rememberSaveable { mutableStateOf("") }
    var minutes by rememberSaveable { mutableStateOf("") }
    var comment by rememberSaveable { mutableStateOf("") }
    val total = TaskClock.minutes(hours, minutes)
    Label("Списать время")
    TwoNumbers(hours, "Часы", minutes, "Минуты", 2) { first, second -> hours = first; minutes = second }
    Field(comment, { comment = it.take(500) }, "Что сделано", keyboard = SENTENCES)
    if (total > 0 && comment.isBlank()) Hint("Комментарий обязателен: напишите, на что ушло время.")
    if (total > TaskClock.MAX_ENTRY) Hint("Одной записью можно списать до 99 часов 59 минут", color = colors.danger)
    MainButton("Списать", { act.log(total, comment) { hours = ""; minutes = ""; comment = "" } }, enabled = total in 1..TaskClock.MAX_ENTRY && comment.isNotBlank(), busy = busy)
}

@Composable
private fun Entry(star: Star, entry: TaskTime, mine: Boolean, busy: Boolean, onDelete: () -> Unit) {
    var sure by remember(entry.id) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(star.personName(entry.userId), Modifier.weight(1f), fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(TaskClock.spentText(entry.minutes), color = colors.online, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            if (mine && !sure) IconAction(Icons.Delete, "Удалить запись", { sure = true }, tint = colors.muted)
        }
        Hint(Dates.parse(entry.createdAt)?.let { "${Dates.day(it.toLocalDate())}, ${Dates.clock(entry.createdAt)}" }.orEmpty())
        Text(entry.comment, Modifier.padding(top = 2.dp), fontSize = 15.sp, lineHeight = 21.sp)
        if (sure) Row { LinkButton("Удалить", onDelete, enabled = !busy); LinkButton("Оставить", { sure = false }) }
    }
}
