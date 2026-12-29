package ru.quazarmsg.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.star.Rewrite
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.StargazerCard
import ru.quazarmsg.core.star.StargazerExchange

/** Пределы сервера. */
private const val LONGEST = 1500
private const val SHORTEST = 3

/** asked — вопрос, на который ждём ответа; rewriting — чей ответ сейчас переписывают. items — null, пока не загрузили. */
data class StargazerState(
    val star: Star, val items: List<StargazerExchange>?, val draft: String = "",
    val asked: String? = null, val rewriting: String? = null, val busy: Boolean = false, val error: String? = null,
)

interface StargazerActs {
    fun back()
    fun type(value: String)
    fun ask(question: String)
    fun rewrite(id: String, how: Rewrite)
    fun clear()
    /** К сообщению в Спутнике или чате Комнаты. */
    fun open(channelId: String, messageId: String, threadId: String?)
}

@Composable
fun StargazerRoute(account: Account, starId: String, app: CoroutineScope, onBack: () -> Unit, onOpen: (channelId: String, messageId: String, threadId: String?) -> Unit) {
    val stars = account.stars
    val all by stars.stars.collectAsStateWithLifecycle()
    // Из Звезды убрали или Звездочёта выключили.
    val star = all[starId]?.takeIf { it.stargazer } ?: return LaunchedEffect(Unit) { onBack() }
    val doing = rememberDoing(app)
    val connected by account.connected.collectAsStateWithLifecycle()
    var changes by remember { mutableIntStateOf(0) }
    var items by remember { mutableStateOf<List<StargazerExchange>?>(null) }
    var failed by remember { mutableStateOf<String?>(null) }
    var draft by rememberSaveable { mutableStateOf("") }
    var asked by remember { mutableStateOf<String?>(null) }
    var rewriting by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(starId) { stars.stargazerChanged.collect { if (it == starId) changes++ } }
    LaunchedEffect(connected) { if (connected) changes++ }
    LaunchedEffect(changes) { 
        try {
            val now = stars.stargazerHistory(starId)
            // Событие о готовом ответе обгоняет сам ответ: второй раз тот же вопрос не показываем.
            if (now.lastOrNull()?.let { last -> last.question == asked && items.orEmpty().none { it.id == last.id } } == true) asked = null
            items = now
            failed = null
        } catch (e: ApiException) { failed = e.message }
    }
    // Ответ приходит вместе с историей: вопрос держим на экране, пока она не обновится.
    LaunchedEffect(items) { if (!doing.busy) { asked = null; rewriting = null } }
    LaunchedEffect(doing.error) { if (doing.error != null) { asked?.let { if (draft.isEmpty()) draft = it }; asked = null; rewriting = null } }
    val zone = ZoneId.systemDefault().id
    StargazerScreen(StargazerState(star, items, draft, asked, rewriting, doing.busy, doing.error ?: failed), object : StargazerActs {
        override fun back() = onBack()
        override fun type(value: String) { draft = value.take(LONGEST) }
        override fun ask(question: String) {
            if (doing.busy || question.trim().length < SHORTEST) return
            asked = question.trim()
            draft = ""
            doing.run({ stars.askStargazer(starId, question, zone); stars.stargazerHistory(starId) }) { items = it; asked = null }
        }
        override fun rewrite(id: String, how: Rewrite) {
            if (doing.busy) return
            rewriting = id
            doing.run({ stars.rewriteStargazer(starId, id, how, zone); stars.stargazerHistory(starId) }) { items = it; rewriting = null }
        }
        override fun clear() = doing.run({ stars.clearStargazer(starId) }) { items = emptyList() }
        override fun open(channelId: String, messageId: String, threadId: String?) = onOpen(channelId, messageId, threadId)
    })
}

@Composable
fun StargazerScreen(state: StargazerState, act: StargazerActs) = Column(Modifier.fillMaxSize().imePadding()) {
    var clearing by remember { mutableStateOf(false) }
    val items = state.items
    TopBar(act::back, { Icon(Icons.Stargazer, null, Modifier.size(24.dp), colors.accentText); Title("Звездочёт") }) {
        if (!items.isNullOrEmpty() && !clearing) IconAction(Icons.Delete, "Очистить историю", { clearing = true }, tint = colors.muted, enabled = !state.busy)
    }
    if (clearing) Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) {
        Hint("История сотрётся на всех ваших устройствах.")
        Row { LinkButton("Очистить", { clearing = false; act.clear() }, enabled = !state.busy); LinkButton("Оставить", { clearing = false }) }
    }
    Box(Modifier.weight(1f)) {
        when {
            items == null && state.asked == null -> Centered { if (state.error == null) CircularProgressIndicator(Modifier.size(32.dp), colors.accent, 3.dp) }
            items.isNullOrEmpty() && state.asked == null -> Welcome(state, act)
            else -> Conversation(state, items.orEmpty(), act)
        }
    }
    if (state.error != null) Hint(state.error, Modifier.padding(horizontal = 20.dp, vertical = 6.dp).semantics { liveRegion = LiveRegionMode.Polite }, color = colors.danger)
    Composer(state, act)
}

/** Посещения Комнат видят только владелец и админы: остальным такой вопрос не предлагаем. Вопросы те же, что на сайте (stargazer.ts). */
private fun examples(star: Star) = listOf(
    if (star.isAdmin) "Кто вчера посещал «Переговорную»?" else "Что обсуждали в чатах на этой неделе?",
    "Какие записи встреч появились за неделю?", "Дай итоги последней встречи и состав участников", "Сколько пользователей присоединились к Звезде за 30 дней?",
)

@Composable
private fun Welcome(state: StargazerState, act: StargazerActs) = LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    item {
        Column(Modifier.fillMaxWidth().padding(vertical = 12.dp), Arrangement.spacedBy(10.dp), Alignment.CenterHorizontally) {
            Icon(Icons.Stargazer, null, Modifier.size(56.dp), colors.accentText)
            Text("Спросите о жизни Звезды", fontSize = 20.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
            Hint("Звездочёт ищет в чатах, расшифровках и итогах встреч «${state.star.name}» — только в том, что открыто вам.", center = true)
        }
    }
    items(examples(state.star)) { SecondButton(it, { act.ask(it) }, enabled = !state.busy) }
}

@Composable
private fun Conversation(state: StargazerState, items: List<StargazerExchange>, act: StargazerActs) {
    val list = rememberLazyListState()
    val count = items.size + if (state.asked != null) 1 else 0
    // Новый вопрос и новый ответ — в начало экрана: длинный ответ читают сверху.
    LaunchedEffect(count, items.lastOrNull()?.id) { if (count > 0) list.scrollToItem(count - 1) }
    LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
        items(items, { it.id }) { item ->
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Question(item.question)
                if (state.rewriting == item.id) Waiting() else Answer(state, item, act)
            }
        }
        if (state.asked != null) item("asked") { Column(verticalArrangement = Arrangement.spacedBy(10.dp)) { Question(state.asked); Waiting() } }
    }
}

@Composable
private fun Question(text: String) = Box(Modifier.fillMaxWidth(), Alignment.CenterEnd) {
    Text(text, Modifier.widthIn(max = 320.dp).background(colors.outgoing, RoundedCornerShape(20.dp)).padding(horizontal = 14.dp, vertical = 10.dp), colors.outgoingText, fontSize = 16.sp, lineHeight = 21.sp)
}

/** Модель сначала строит план, потом смотрит данные и пишет ответ: подписи по времени, как на сайте. */
@Composable
private fun Waiting() {
    var seconds by remember { mutableIntStateOf(0) }
    LaunchedEffect(Unit) { while (true) { delay(1000); seconds++ } }
    Row(Modifier.semantics { liveRegion = LiveRegionMode.Polite }, Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
        CircularProgressIndicator(Modifier.size(18.dp), colors.accent, 2.dp)
        Hint(when { seconds < 3 -> "Разбираю вопрос…"; seconds < 9 -> "Смотрю данные Звезды…"; else -> "Собираю ответ…" })
    }
}

@Composable
private fun Answer(state: StargazerState, item: StargazerExchange, act: StargazerActs) = Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
    MarkupText(item.result.answer, colors.text, colors.muted)
    item.result.cards.forEach { DataCard(it, act) }
    item.result.sources.forEach { source ->
        val kind = when (source.kind) { "transcript" -> "Расшифровка"; "recap" -> "Итоги"; else -> "Сообщение" }
        val open = source.messageId?.let { { act.open(source.channelId, it, source.threadId) } }
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(colors.surface).then(if (open != null) Modifier.clickable(role = Role.Button, onClick = open) else Modifier).heightIn(min = 48.dp).padding(horizontal = 14.dp, vertical = 8.dp),
            Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
        ) {
            Text("${source.number}", color = colors.accentText, fontSize = 14.sp, fontWeight = FontWeight.Bold)
            Text("$kind, ${source.title}", Modifier.weight(1f), fontSize = 14.sp, lineHeight = 19.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Hint(source.date?.let(Dates::brief).orEmpty())
        }
    }
    var choosing by remember { mutableStateOf(false) }
    Box {
        LinkButton("Ответить иначе", { choosing = true }, enabled = !state.busy)
        DropdownMenu(choosing, { choosing = false }, shape = RoundedCornerShape(20.dp), containerColor = colors.surface) {
            listOf(Rewrite.Again to "Ещё раз", Rewrite.Longer to "Подробнее", Rewrite.Shorter to "Короче").forEach { (how, title) ->
                DropdownMenuItem({ Text(title, color = colors.text) }, { choosing = false; act.rewrite(item.id, how) })
            }
        }
    }
}

// --- карточки с данными ---

@Composable
private fun Card(title: String, meta: String, content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(20.dp)
    Column(Modifier.fillMaxWidth().clip(shape).background(colors.surface).border(1.dp, colors.line, shape).padding(16.dp), Arrangement.spacedBy(8.dp)) {
        Text(title, fontSize = 16.sp, lineHeight = 21.sp, fontWeight = FontWeight.SemiBold)
        if (meta.isNotEmpty()) Hint(meta)
        content()
    }
}

@Composable
private fun Line(title: String, details: String, onClick: (() -> Unit)? = null) = Column(
    Modifier.fillMaxWidth().then(if (onClick != null) Modifier.clip(RoundedCornerShape(10.dp)).clickable(onClickLabel = "Открыть в чате", role = Role.Button, onClick = onClick).heightIn(min = 48.dp) else Modifier),
    Arrangement.Center,
) {
    Text(title, color = if (onClick != null) colors.accentText else Color.Unspecified, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium)
    if (details.isNotEmpty()) Hint(details)
}

private fun day(value: String?) = value?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
internal fun period(card: StargazerCard): String {
    val from = day(card.since); val to = day(card.until)
    return when {
        from == null && to == null -> "за всё время"
        from == to -> Dates.full(from!!)
        from == null -> "по ${Dates.full(to!!)}"
        to == null -> "с ${Dates.full(from)}"
        else -> "${Dates.full(from)} – ${Dates.full(to)}"
    }
}
internal fun lasted(minutes: Int): String = when {
    minutes < 1 -> "меньше минуты"
    minutes < 60 -> "$minutes мин"
    else -> "${minutes / 60} ч" + if (minutes % 60 > 0) " ${minutes % 60} мин" else ""
}
private fun moment(value: String?): String = value?.let { Dates.parse(it) }?.let { "${Dates.full(it.toLocalDate())}, ${Dates.clock(value)}" }.orEmpty()
private fun joined(vararg parts: String?) = parts.filterNot { it.isNullOrEmpty() }.joinToString(", ")

@Composable
private fun DataCard(card: StargazerCard, act: StargazerActs) {
    fun chat(channelId: String?, messageId: String?): (() -> Unit)? = if (channelId != null && messageId != null) { { act.open(channelId, messageId, null) } } else null
    when (card.type) {
        "visits" -> Card(card.room.orEmpty(), period(card)) {
            if (card.people.isEmpty()) Hint("Никто не заходил.")
            card.people.forEach { who ->
                val stay = if (who.now) "сейчас в Комнате" else moment(who.lastAt).let { if (it.isEmpty()) "" else "по $it" }
                Line(who.name, joined(who.rooms.joinToString(", "), moment(who.firstAt).let { if (it.isEmpty()) "" else "с $it" }, stay, "${who.visits} ${plural(who.visits, "визит", "визита", "визитов")}", lasted(who.minutes)))
            }
        }
        "recordings" -> Card("${card.items.size}${if (card.more) "+" else ""} ${plural(card.items.size, "запись", "записи", "записей")}", period(card)) {
            if (card.items.isEmpty()) Hint("Записей за этот период нет.")
            card.items.forEach { Line(it.title, joined(it.room, moment(it.startedAt), it.minutes?.let(::lasted), it.participants.size.takeIf { n -> n > 0 }?.let { n -> "$n ${plural(n, "участник", "участника", "участников")}" }), chat(it.channelId, it.messageId)) }
        }
        "meeting" -> Card(card.title, joined(card.room, moment(card.startedAt), card.minutes?.let(::lasted))) {
            if (card.participants.isNotEmpty()) Line(if (card.participantsFrom == "booking") "Приглашены" else "Участники", card.participants.joinToString(", "))
            val recap = card.recap
            if (recap == null) Hint("Итоги к этой встрече ещё не написаны.")
            else {
                if (recap.decisions.isNotEmpty()) MarkupText(recap.decisions, colors.text, colors.muted)
                recap.actions.forEach { Line(it.title, joined(it.assignee, day(it.dueOn)?.let { d -> "до ${Dates.full(d)}" })) }
            }
            chat(card.channelId, card.messageId)?.let { LinkButton("Запись в чате", it) }
            if (card.others.isNotEmpty()) Hint("Похожие встречи: ${card.others.joinToString(", ")}. Уточните название, если нужна другая.")
        }
        "members" -> Card("Новых участников: ${card.count}", period(card)) {
            Hint("Сейчас в Звезде ${card.total} ${plural(card.total, "участник", "участника", "участников")}")
            card.items.forEach { Line(it.name, moment(it.joinedAt)) }
            if (card.count > card.items.size) Hint("Показаны последние ${card.items.size}.")
        }
        "task_time" -> Card("Списанное время", period(card)) {
            if (card.count == 0) Hint("Время на задачи не списывали.")
            else {
                Line("Всего", lasted(card.minutes ?: 0))
                card.items.forEach { Line(it.title, lasted(it.minutes ?: 0) + it.estimateHours?.let { h -> " из $h ч" }.orEmpty()) }
                if (card.more) Hint("Показаны первые ${card.items.size}.")
                Line("Кто списывал", card.people.joinToString(", ") { "${it.name} — ${lasted(it.minutes)}" })
            }
        }
        "notice" -> Hint(card.text)
    }
}

@Composable
private fun Composer(state: StargazerState, act: StargazerActs) = Column(Modifier.navigationBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp), Arrangement.spacedBy(6.dp)) {
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.Bottom) {
        BasicTextField(
            state.draft, act::type, Modifier.weight(1f).background(colors.surfaceHigh, RoundedCornerShape(28.dp)),
            textStyle = LocalTextStyle.current.merge(TextStyle(colors.text, fontSize = 16.sp, lineHeight = 21.sp)), cursorBrush = SolidColor(colors.accent), maxLines = 6, keyboardOptions = SENTENCES,
            decorationBox = { inner ->
                Box(Modifier.heightIn(min = 56.dp).padding(horizontal = 18.dp, vertical = 12.dp), Alignment.CenterStart) {
                    if (state.draft.isEmpty()) Text("Вопрос о Звезде", color = colors.muted)
                    inner()
                }
            },
        )
        val ready = !state.busy && state.draft.trim().length >= SHORTEST
        Box(Modifier.size(56.dp).alpha(if (ready) 1f else 0.45f).clip(CircleShape).background(colors.button).clickable(ready, onClickLabel = "Спросить", role = Role.Button) { act.ask(state.draft) }, Alignment.Center) {
            Icon(Icons.Send, "Спросить", tint = colors.buttonText)
        }
    }
    Text("Ответ видите только вы. Вопрос и найденные данные уходят облачной модели.", Modifier.padding(horizontal = 12.dp), colors.muted, fontSize = 12.sp, lineHeight = 16.sp)
}
