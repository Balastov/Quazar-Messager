package ru.quazarmsg.next.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ru.quazarmsg.core.star.Poll

/** Опрос для ленты: voters — имена за каждый вариант, если опрос открытый. */
data class PollView(val poll: Poll, val voters: List<List<String>> = emptyList(), val closable: Boolean = false)

/** Ветка под сообщением. */
data class Replies(val count: Int, val unread: Int = 0)

fun replies(n: Int) = "$n ${plural(n, "ответ", "ответа", "ответов")}"

@Composable
fun PollCard(view: PollView, text: Color, quiet: Color, modifier: Modifier, onVote: (List<Int>) -> Unit, onClose: () -> Unit) = Column(modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
    val poll = view.poll
    val voted = poll.myVotes.isNotEmpty()
    // В опросе с несколькими ответами сначала выбирают, потом голосуют.
    var picked by remember(poll.id, voted) { mutableStateOf(emptySet<Int>()) }
    Text(poll.question, color = text, fontSize = 16.sp, lineHeight = 21.sp, fontWeight = FontWeight.SemiBold)
    Text(listOfNotNull(
        if (poll.anonymous) "Анонимный опрос" else "Открытый опрос", if (poll.multiple) "можно несколько" else null,
        if (poll.closed) "закрыт" else poll.closesAt?.let { "до ${Dates.ahead(it)}" },
    ).joinToString(", "), color = quiet, fontSize = 13.sp, lineHeight = 17.sp)
    val results = voted || poll.closed
    val top = poll.options.maxOfOrNull { it.votes }?.coerceAtLeast(1) ?: 1
    poll.options.forEachIndexed { i, option ->
        val mine = i in poll.myVotes || i in picked
        val shape = RoundedCornerShape(14.dp)
        fun tap() = when {
            !poll.multiple -> onVote(if (mine) emptyList() else listOf(i))
            voted -> onVote(if (mine) poll.myVotes - i else poll.myVotes + i)
            else -> picked = if (mine) picked - i else picked + i
        }
        val press = if (poll.multiple) Modifier.toggleable(mine, !poll.closed, Role.Checkbox) { tap() } else Modifier.selectable(mine, !poll.closed, Role.RadioButton) { tap() }
        Box(Modifier.fillMaxWidth().clip(shape).background(text.copy(alpha = 0.06f)).border(1.dp, if (mine) text.copy(alpha = 0.7f) else text.copy(alpha = 0.18f), shape).then(press)) {
            if (results) Box(Modifier.matchParentSize()) { Box(Modifier.fillMaxHeight().fillMaxWidth(option.votes / top.toFloat()).background(if (colors.dark) text.copy(alpha = 0.16f) else colors.accent.copy(alpha = 0.28f))) }
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 7.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                val mark = if (poll.multiple) RoundedCornerShape(5.dp) else CircleShape
                Box(Modifier.size(18.dp).border(1.5.dp, text.copy(alpha = 0.7f), mark), Alignment.Center) { if (mine) Box(Modifier.size(10.dp).background(text, if (poll.multiple) RoundedCornerShape(2.dp) else CircleShape)) }
                Column(Modifier.weight(1f)) {
                    Text(option.text, color = text, fontSize = 15.sp, lineHeight = 19.sp)
                    val names = view.voters.getOrNull(i).orEmpty()
                    if (results && names.isNotEmpty()) Text(names.joinToString(", "), color = quiet, fontSize = 12.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (results) Text(option.votes.toString(), color = text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
    if (picked.isNotEmpty()) MainButton("Проголосовать", { onVote(picked.sorted()) })
    Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) {
        Text("${poll.totalVoters} ${plural(poll.totalVoters, "голос", "голоса", "голосов")}", color = quiet, fontSize = 13.sp)
        if (view.closable) Text("Закрыть опрос", Modifier.clip(CircleShape).clickable(role = Role.Button, onClick = onClose).padding(horizontal = 8.dp, vertical = 10.dp), text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
fun RepliesChip(replies: Replies, onOpen: () -> Unit) = Row(
    Modifier.padding(top = 4.dp).clip(CircleShape).background(colors.surfaceHigh).border(1.dp, colors.line, CircleShape)
        .clickable(onClickLabel = "Открыть ветку", role = Role.Button, onClick = onOpen).heightIn(min = 36.dp).padding(horizontal = 12.dp),
    Arrangement.spacedBy(7.dp), Alignment.CenterVertically,
) {
    Icon(Icons.Chats, null, Modifier.size(16.dp), colors.accentText)
    Text(replies(replies.count), color = colors.accentText, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    if (replies.unread > 0) Text("+${replies.unread}", color = colors.online, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
}

/** Что человек задумал спросить. */
data class NewPoll(val question: String, val options: List<String>, val multiple: Boolean, val anonymous: Boolean, val minutes: Int?)

private val TERMS = listOf("Пока не закроют" to null, "1 час" to 60, "1 день" to 1440, "1 неделя" to 10_080)

/** Новый опрос — отдельным экраном: с клавиатурой в окошко поместились бы полтора поля. */
@Composable
fun PollScreen(busy: Boolean, onCreate: (NewPoll) -> Unit, onClose: () -> Unit) {
    var question by rememberSaveable { mutableStateOf("") }
    var options by rememberSaveable { mutableStateOf(listOf("", "")) }
    var multiple by rememberSaveable { mutableStateOf(false) }
    var anonymous by rememberSaveable { mutableStateOf(false) }
    var minutes by rememberSaveable { mutableStateOf<Int?>(null) }
    val keyboard = LocalSoftwareKeyboardController.current
    val focus = LocalFocusManager.current
    // Старый Android сам клавиатуру не убирает, и она осталась бы поверх опубликованного опроса.
    fun put(then: () -> Unit) { focus.clearFocus(); keyboard?.hide(); then() }
    BackHandler { put(onClose) }
    PollForm(
        NewPoll(question, options, multiple, anonymous, minutes), busy,
        { question = it.question; options = it.options; multiple = it.multiple; anonymous = it.anonymous; minutes = it.minutes },
        { put { onCreate(it) } }, { put(onClose) },
    )
}

/** Пределы — как у сервера: вопрос до 300 знаков, от 2 до 10 вариантов до 100 знаков. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PollForm(poll: NewPoll, busy: Boolean, onChange: (NewPoll) -> Unit, onCreate: (NewPoll) -> Unit, onClose: () -> Unit) = Column(Modifier.fillMaxSize().imePadding()) {
    val keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences)
    val shape = RoundedCornerShape(18.dp)
    val options = poll.options
    TopBar(onClose, { Title("Новый опрос") })
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 8.dp), Arrangement.spacedBy(10.dp)) {
        OutlinedTextField(poll.question, { onChange(poll.copy(question = it.take(300))) }, Modifier.fillMaxWidth(), label = { Text("Вопрос") }, maxLines = 4, shape = shape, keyboardOptions = keyboard)
        options.forEachIndexed { i, option ->
            OutlinedTextField(
                option, { text -> onChange(poll.copy(options = options.mapIndexed { j, old -> if (i == j) text.take(100) else old })) }, Modifier.fillMaxWidth(),
                label = { Text("Вариант ${i + 1}") }, singleLine = true, shape = shape, keyboardOptions = keyboard,
                trailingIcon = if (options.size > 2) {
                    { IconAction(Icons.Close, "Убрать вариант ${i + 1}", { onChange(poll.copy(options = options.filterIndexed { j, _ -> j != i })) }, tint = colors.muted) }
                } else null,
            )
        }
        if (options.size < 10) LinkButton("Ещё вариант", { onChange(poll.copy(options = options + "")) })
        Choice("Можно выбрать несколько", poll.multiple) { onChange(poll.copy(multiple = it)) }
        Choice("Анонимно: не показывать, кто как голосовал", poll.anonymous) { onChange(poll.copy(anonymous = it)) }
        Text("Когда закрыть", color = colors.muted, fontSize = 14.sp)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            TERMS.forEach { (title, term) -> Chip(title, poll.minutes == term) { onChange(poll.copy(minutes = term)) } }
        }
    }
    MainButton(
        "Опубликовать", { onCreate(poll) }, Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 20.dp, vertical = 12.dp),
        enabled = poll.question.isNotBlank() && options.count { it.isNotBlank() } >= 2, busy = busy,
    )
}

@Composable
private fun Choice(title: String, on: Boolean, onChange: (Boolean) -> Unit) = Row(
    Modifier.fillMaxWidth().toggleable(on, role = Role.Switch, onValueChange = onChange).heightIn(min = 48.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    Text(title, Modifier.weight(1f), fontSize = 15.sp, lineHeight = 20.sp)
    Switch(on, null)
}
