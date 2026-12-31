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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.guide.GuideDevice
import ru.quazarmsg.core.guide.GuidePerson
import ru.quazarmsg.core.guide.GuideRoom
import ru.quazarmsg.core.guide.GuideState
import ru.quazarmsg.core.guide.QueueDecision
import ru.quazarmsg.core.guide.QueueEntry
import ru.quazarmsg.core.guide.sameName
import ru.quazarmsg.core.guide.splitNames
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.RoomDays
import ru.quazarmsg.core.star.Star
import kotlin.time.Clock
import kotlin.time.Instant

// «Путеводная» глазами учителя. Тексты и правила — те же, что на сайте (web/src/components/constellation/guide).

private fun clock(at: Instant) = RoomDays.clock(RoomDays.minutes(at))

/** Почему человек в Очереди. */
internal fun queueText(q: QueueEntry, now: Instant = Clock.System.now()): String = when {
    q.channelId == null -> "новое устройство, скажите, кто это"
    !q.known -> "был на одной встрече, пришёл снова"
    q.reason == "schedule" -> (q.startsAt?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: now).let { "по графику, ${if (it > now) "в" else "с"} ${clock(it)}" }
    q.reason == "returning" -> "не по графику, вернулся на встречу"
    q.reason == "again" -> "не по графику, встреча сегодня уже была"
    else -> "не по графику"
}

internal fun roomPlan(room: GuideRoom?, now: Instant = Clock.System.now()): String {
    val next = room?.next ?: return "Без расписания"
    return if (next.live(now)) "Сейчас, до ${runCatching { clock(Instant.parse(next.endsAt)) }.getOrDefault("")}" else Dates.ahead(next.startsAt, Dates.MOSCOW).replaceFirstChar(Char::uppercase)
}

private fun Star.roomName(id: String?) = channels.firstOrNull { it.id == id }?.name ?: "Комната"

/** Пока экран виден, следим за Очередью. */
@Composable
internal fun FollowGuide(account: Account, star: Star?) {
    val id = star?.takeIf { it.isGuide }?.id ?: return
    val scope = rememberCoroutineScope()
    LifecycleStartEffect(id) {
        val job = scope.launch { account.guides.follow(id) }
        onStopOrDispose { job.cancel() }
    }
}

/** guide — null, пока не загрузили; here — Комната этой Звезды, где учитель сейчас. */
data class CabinetView(val star: Star, val guide: GuideState?, val here: String? = null, val unread: Map<String, Int> = emptyMap())

interface CabinetActs {
    /** Войти в Комнату: кто её ждёт, войдёт следом. */
    fun enter(channelId: String)
    fun decide(entry: QueueEntry)
    fun room(room: Channel)
    fun link()
    fun add()
}

private val Card = RoundedCornerShape(24.dp)

@Composable
fun Cabinet(view: CabinetView, act: CabinetActs, list: LazyListState) = LazyColumn(Modifier.fillMaxSize(), list, contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    val guide = view.guide
    if (guide == null) {
        item("loading") { Box(Modifier.fillMaxWidth().padding(48.dp), Alignment.Center) { CircularProgressIndicator(Modifier.size(32.dp), colors.accent, 3.dp) } }
        return@LazyColumn
    }
    item("queue") {
        Block(if (guide.queue.isEmpty()) "Очередь: никто не ждёт" else "Очередь: ${guide.queue.size}", Icons.Clock, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
            if (guide.queue.isNotEmpty()) Column(Modifier.padding(horizontal = 8.dp).padding(bottom = 4.dp), Arrangement.spacedBy(8.dp)) {
                val next = guide.next?.takeIf { it.channelId != null }
                guide.queue.forEach { q -> QueueRow(q, next?.id == q.id && !q.offSchedule, act) }
                if (next != null) NextButton(next, view.here != null && next.channelId != view.here, act)
            }
        }
    }
    val rooms = view.star.rooms
    val (archive, pupils) = rooms.partition { guide.isArchive(it.id) }
    item("pupils") {
        Block("Ученики", Icons.People) {
            pupils.forEach { PupilRow(it, if (it.id == view.here) "Вы сейчас здесь" else roomPlan(guide.room(it.id)), it.id == view.here, view.unread[it.id] ?: 0) { act.room(it) } }
            if (pupils.isEmpty()) Hint("Добавьте первого ученика или отправьте ссылку: кто придёт, появится в Очереди.", Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            SecondButton("Добавить ученика", act::add, Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
        }
    }
    item("link") {
        Row(
            Modifier.fillMaxWidth().clip(Card).background(colors.surface).border(1.dp, colors.line, Card).clickable(role = Role.Button, onClick = act::link).heightIn(min = 56.dp).padding(horizontal = 16.dp),
            Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
        ) {
            Icon(Icons.Invite, null, Modifier.size(23.dp), colors.accentText)
            Text("Ссылка для учеников", Modifier.weight(1f).padding(vertical = 8.dp), fontSize = 19.sp, lineHeight = 24.sp, fontWeight = FontWeight.Bold)
            Icon(Icons.Later, null, Modifier.size(20.dp), colors.muted)
        }
    }
    if (archive.isNotEmpty()) item("archive") {
        Block("Архив", Icons.Lock) { archive.forEach { PupilRow(it, if (it.id == view.here) "Вы сейчас здесь" else "Видите только вы", it.id == view.here, view.unread[it.id] ?: 0) { act.room(it) } } }
    }
}

@Composable
private fun Block(title: String, icon: ImageVector, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) = Column(modifier.fillMaxWidth().clip(Card).background(colors.surface).border(1.dp, colors.line, Card).padding(bottom = 4.dp)) {
    Row(Modifier.heightIn(min = 56.dp).padding(horizontal = 16.dp).semantics { heading() }, Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Icon(icon, null, Modifier.size(23.dp), colors.accentText)
        Text(title, fontSize = 19.sp, lineHeight = 24.sp, fontWeight = FontWeight.Bold)
    }
    content()
}

@Composable
private fun PupilRow(room: Channel, plan: String, live: Boolean, unread: Int, onClick: () -> Unit) = Row(
    Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).heightIn(min = 60.dp).padding(horizontal = 16.dp, vertical = 6.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    Avatar(room.name, room.id, null, 42.dp, behind = colors.surface)
    Column(Modifier.weight(1f)) {
        Text(room.name, fontSize = 16.sp, lineHeight = 21.sp, fontWeight = if (unread > 0) FontWeight.SemiBold else FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(plan, color = if (live) colors.online else colors.muted, fontSize = 13.sp, lineHeight = 17.sp)
    }
    if (unread > 0) Counter(unread)
}

/** Кто ждёт: свои — «Впустить», остальные — «Решить». plain — без кнопки: этого зовёт «Следующий». */
@Composable
private fun QueueRow(q: QueueEntry, plain: Boolean, act: CabinetActs) {
    val shape = RoundedCornerShape(18.dp)
    // С крупным шрифтом кнопке рядом с именем тесно: она уходит вниз.
    val large = LocalDensity.current.fontScale > 1.25f
    val button: @Composable () -> Unit = {
        val room = q.channelId
        if (!q.known || room == null) SmallButton("Решить") { act.decide(q) } else if (!plain) SmallButton("Впустить") { act.enter(room) }
    }
    Column(Modifier.fillMaxWidth().clip(shape).background(colors.surfaceHigh).border(if (q.offSchedule) 2.dp else 1.dp, if (q.offSchedule) EjectYellow else colors.line, shape).padding(start = 12.dp, end = 8.dp, top = 6.dp, bottom = 6.dp)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 52.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            Avatar(q.name, q.id, null, 40.dp, behind = colors.surfaceHigh)
            Column(Modifier.weight(1f)) {
                Text(q.name, fontSize = 16.sp, lineHeight = 21.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(queueText(q), color = colors.muted, fontSize = 13.sp, lineHeight = 17.sp)
            }
            if (!large) button()
        }
        if (large) Box(Modifier.align(Alignment.End)) { button() }
    }
}

@Composable
private fun SmallButton(text: String, onClick: () -> Unit) = Box(
    Modifier.heightIn(min = 48.dp).clip(CircleShape).background(colors.selected).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 16.dp), Alignment.Center,
) { Text(text, color = colors.onSelected, fontSize = 15.sp, fontWeight = FontWeight.SemiBold) }

/** instead — сейчас идёт другая встреча, и она закончится. */
@Composable
private fun NextButton(next: QueueEntry, instead: Boolean, act: CabinetActs) = GreenButton("${if (instead) "Следующий" else "Впустить"}: ${next.name}", { next.channelId?.let(act::enter) })

/** В Комнате над кнопками: кто просится сюда или незнаком и «Следующий». */
@Composable
fun MeetingStrip(guide: GuideState, here: String, act: CabinetActs) {
    val asking = guide.asking(here)
    val next = guide.next?.takeIf { it.channelId != null && it.channelId != here }
    if (asking.isEmpty() && next == null) return
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp).padding(top = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }, Arrangement.spacedBy(8.dp)) {
        // Больше двух закрыли бы ученика; остальные покажутся следом.
        asking.take(2).forEach { QueueRow(it, false, act) }
        if (asking.size > 2) Hint("И ещё ${asking.size - 2} в Очереди")
        if (next != null) NextButton(next, true, act)
    }
}

/** Всё, что открывается поверх «Кабинета» и Комнаты, когда решают, кто пришёл. */
@Composable
internal fun DecideSheet(account: Account, app: CoroutineScope, star: Star, guide: GuideState, entryId: String, here: String?, entrance: Entrance, onClose: () -> Unit) {
    val doing = rememberDoing(app)
    // Перестал ждать, пока мы думали.
    val entry = guide.queue.firstOrNull { it.id == entryId }
    LaunchedEffect(entry == null) { if (entry == null && !doing.busy) onClose() }
    if (entry == null) return
    TallSheet(onClose) {
        DecideBody(star, guide, entry, here, doing.busy, doing.error, onClose) { decision ->
            doing.run({ account.guides.decide(star.id, entry, decision) }) { room -> onClose(); room?.let { entrance.enter(star.id, it) } }
        }
    }
}

private enum class Step { Who, Pupils, Rooms, Where }
private class Asking(val text: String, val yes: String, val decision: QueueDecision)

/**
 * Сначала — кто это: знакомый с нового устройства, новый ученик или гость в чью-то Комнату. Прошлую переписку
 * открываем только после переспроса, если человек назвался иначе: ошибка показала бы чужое.
 */
@Composable
fun DecideBody(star: Star, guide: GuideState, entry: QueueEntry, here: String?, busy: Boolean, error: String?, onClose: () -> Unit, onDecide: (QueueDecision) -> Unit) = SheetBody {
    var room by remember { mutableStateOf(entry.channelId) }
    var step by remember { mutableStateOf(if (entry.channelId == null) Step.Who else Step.Where) }
    var asking by remember { mutableStateOf<Asking?>(null) }
    // Архив не предлагаем: в нём чужая переписка.
    val rooms = guide.rooms.filter { it.people.isNotEmpty() || it.channelId == entry.channelId }
    val pupils = guide.pupils()
    val alike = pupils.filter { sameName(it.first.name, entry.name) }
    val name = star.roomName(room)
    Text(if (step == Step.Where) "${entry.name}: в Комнату «$name»" else "Кто пришёл: «${entry.name}»?", fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold)
    val ask = asking
    if (ask != null) {
        Text(ask.text, Modifier.semantics { liveRegion = LiveRegionMode.Assertive }, fontSize = 16.sp, lineHeight = 22.sp)
        if (error != null) Hint(error, color = colors.danger)
        MainButton(ask.yes, { onDecide(ask.decision) }, busy = busy)
        SecondButton("Назад", { asking = null }, enabled = !busy)
        return@SheetBody
    }
    Hint("Пока вы не решили, ${entry.name} не видит ни людей, ни переписки.")
    when (step) {
        Step.Who -> {
            alike.forEach { (p, r) -> Option(if (alike.size > 1) "Это ${p.name}, Комната «${star.roomName(r.channelId)}»" else "Это ${p.name}", "Откроется Комната «${star.roomName(r.channelId)}», а это устройство мы запомним", busy) { onDecide(QueueDecision.Same(p)) } }
            if (pupils.size > alike.size) Option(if (alike.isEmpty()) "Это ученик из списка…" else "Это другой ученик…", "Выберите, кто это", busy) { step = Step.Pupils }
            Option("Новый ученик", "Появится отдельная Комната с пустой перепиской", busy) { onDecide(QueueDecision.Pupil) }
            if (rooms.isNotEmpty()) Option("Гость в чью-то Комнату", "Родитель, второй врач: на одну встречу или насовсем", busy) { step = Step.Rooms }
        }
        Step.Pupils -> (pupils - alike.toSet()).forEach { (p, r) ->
            val its = star.roomName(r.channelId)
            Option(p.name, "Комната «$its»".takeIf { its != p.name }, busy) {
                asking = Asking(
                    "Человек назвался «${entry.name}». Открыть ему Комнату «$its» как «${p.name}»? ${if (p.history) "Он увидит всю прошлую переписку, файлы и доску." else "Он увидит то же, что и с прежнего устройства."}",
                    "Да, это ${p.name}", QueueDecision.Same(p),
                )
            }
        }
        Step.Rooms -> rooms.sortedByDescending { it.channelId == here }.forEach { r -> Option(star.roomName(r.channelId), "Вы сейчас здесь".takeIf { r.channelId == here }, busy) { room = r.channelId; step = Step.Where } }
        Step.Where -> room?.let { id ->
            if (here == id) Option("Только на эту встречу", "Увидит лишь то, что будет в Комнате с этой минуты и до конца встречи", busy) { onDecide(QueueDecision.Once(id)) }
            Option("Добавить насовсем, с этого момента", "Прошлая переписка останется скрытой", busy) { onDecide(QueueDecision.FromNow(id)) }
            Option("Добавить насовсем, со всей историей", "Увидит всё, что было в Комнате «$name»", busy) {
                asking = Asking("Человек назвался «${entry.name}». Открыть ему всю прошлую переписку, файлы и доску Комнаты «$name»?", "Да, открыть", QueueDecision.Everything(id))
            }
            Option("Новая Комната на всех", "Личная переписка «$name» останется отдельно", busy) { onDecide(QueueDecision.Together(id)) }
            if (here != id) Hint("Вы сейчас не в этой Комнате: ${entry.name} останется в Очереди, пока вы туда не войдёте.")
        }
    }
    if (error != null) Hint(error, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = colors.danger)
    val first = if (entry.channelId == null) Step.Who else Step.Where
    if (step != first) SecondButton("Назад", { step = if (step == Step.Where) Step.Rooms else Step.Who }, enabled = !busy)
    else {
        SecondButton("Не впускать", { onDecide(QueueDecision.No) }, enabled = !busy, danger = true)
        LinkButton("Решу позже", onClose, Modifier.align(Alignment.CenterHorizontally))
    }
}

@Composable
private fun Option(title: String, note: String?, busy: Boolean, onClick: () -> Unit) = Column(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(colors.surfaceHigh).clickable(!busy, role = Role.Button, onClick = onClick).heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 10.dp), Arrangement.Center,
) {
    Text(title, fontSize = 16.sp, lineHeight = 21.sp, fontWeight = FontWeight.SemiBold)
    if (note != null) Text(note, color = colors.muted, fontSize = 13.sp, lineHeight = 18.sp)
}

/** Комната ученика по нажатию в «Кабинете». at — Комната, где учитель сейчас. */
@Composable
fun GuideRoomBody(view: CabinetView, room: Channel, onEnter: () -> Unit, onChat: () -> Unit, onCalendar: () -> Unit, onSetup: () -> Unit) = SheetBody {
    val guide = view.guide
    val archive = guide?.isArchive(room.id) == true && guide.queue.none { it.channelId == room.id }
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
        Avatar(room.name, room.id, null, 56.dp, behind = colors.surface)
        Column(Modifier.weight(1f)) {
            Text(room.name, fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold)
            Text(if (view.here == room.id) "Вы сейчас здесь" else if (archive) "Архив, видите только вы" else roomPlan(guide?.room(room.id)), color = if (view.here == room.id) colors.online else colors.muted, fontSize = 14.sp, lineHeight = 19.sp)
        }
    }
    val waiting = guide?.queue?.firstOrNull { it.channelId == room.id && it.known }
    if (archive) Hint("Чтобы открыть архив ученику, добавьте его в «Комната и устройства».")
    else MainButton(when { view.here == room.id -> "Вернуться в Комнату"; waiting != null -> "Впустить: ${waiting.name}"; else -> "Войти в Комнату" }, onEnter)
    if (!archive && view.here != null && view.here != room.id) Hint("Сейчас вы в Комнате «${view.star.roomName(view.here)}». Войдёте сюда, и та встреча закончится.")
    else if (!archive && view.here == null && waiting == null) Hint("Можно войти заранее и подождать: ученик войдёт к вам сразу.")
    val fresh = view.unread[room.id] ?: 0
    SecondButton(if (fresh > 0) "Чат Комнаты, новых: $fresh" else "Чат Комнаты", onChat)
    if (!archive) SecondButton("Расписание", onCalendar)
    SecondButton("Комната и устройства", onSetup)
}

/** Ссылка одна на всех и постоянная. */
@Composable
internal fun GuideLinkSheet(account: Account, app: CoroutineScope, star: Star, guide: GuideState, onClose: () -> Unit, onShare: (String) -> Unit) = TallSheet(onClose) {
    val doing = rememberDoing(app)
    GuideLinkBody(account.guides.link(guide), doing.busy, doing.error, { onShare(account.guides.link(guide)) }) { doing.run({ account.guides.replaceLink(star.id) }) {} }
}

@Composable
fun GuideLinkBody(link: String, busy: Boolean, error: String?, onShare: () -> Unit, onReplace: () -> Unit) = SheetBody {
    var sure by remember { mutableStateOf<Question?>(null) }
    Text("Ссылка для учеников", fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold)
    VisitLink(link, onShare)
    Hint("Она одна на всех и постоянная: её можно разослать или напечатать на визитке. В первый раз человек называет имя и ждёт в Очереди, а вы отмечаете, кто это. Дальше мы узнаём его устройство или аккаунт Quazar.")
    Hint("Сама ссылка ничего не открывает: чужой сможет только постучаться.")
    if (error != null) Hint(error, color = colors.danger)
    LinkButton("Заменить ссылку", {
        sure = Question("Заменить ссылку?", "Старая перестанет открываться, новую придётся разослать всем. Знакомые устройства мы узнаем и по новой.", "Заменить", onReplace)
    }, enabled = !busy)
    sure?.let { Confirm(it) { sure = null } }
}

@Composable
private fun VisitLink(link: String, onShare: () -> Unit) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var copied by remember(link) { mutableStateOf(false) }
    Text(link, Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(colors.surfaceHigh).padding(16.dp), fontSize = 15.sp, lineHeight = 21.sp)
    MainButton("Отправить", onShare)
    SecondButton(if (copied) "Скопировано" else "Скопировать", { scope.launch { clipboard.setClipEntry(ClipEntry(android.content.ClipData.newPlainText("Ссылка для учеников", link))); copied = true } })
}

@Composable
fun NewPupilRoute(account: Account, starId: String, app: CoroutineScope, onBack: () -> Unit, onShare: (String) -> Unit) {
    val doing = rememberDoing(app)
    val stars by account.stars.stars.collectAsStateWithLifecycle()
    val guides by account.guides.all.collectAsStateWithLifecycle()
    if (stars[starId]?.isGuide != true) return LaunchedEffect(Unit) { onBack() }
    var text by rememberSaveable { mutableStateOf("") }
    var made by rememberSaveable { mutableStateOf(emptyList<String>()) }
    val link = guides[starId]?.takeIf { it.code.isNotEmpty() }?.let(account.guides::link)
    NewPupilScreen(text, made, link, doing.busy, doing.error, { text = it; doing.error = null }, onBack, onShare) {
        if (made.isNotEmpty()) onBack() else doing.run({ account.guides.add(starId, splitNames(text)) }) { room -> made = room.people.map { it.name } }
    }
}

/** made — кого добавили; пусто — ещё вписываем. */
@Composable
fun NewPupilScreen(text: String, made: List<String>, link: String?, busy: Boolean, error: String?, onText: (String) -> Unit, onBack: () -> Unit, onShare: (String) -> Unit, onDone: () -> Unit) =
    if (made.isEmpty()) FormScreen("Новый ученик или семья", onBack, "Создать Комнату", splitNames(text).isNotEmpty(), busy, error, onDone) {
        Field(text, { onText(it.take(300)) }, "Кто будет в Комнате", keyboard = WORDS, placeholder = "Например: Соня, Ирина")
        Hint("Несколько человек пишите через запятую: у них будет общая Комната.")
    } else FormScreen("Комната готова", onBack, "Готово", true, busy, error, onDone) {
        Hint("Отправьте ссылку: она одна на всех ваших учеников, регистрация не нужна. Когда в Очереди появится ${made.joinToString(" или ")}, отметьте, кто это. Дальше мы узнаем устройство сами.")
        if (link != null) VisitLink(link) { onShare(link) }
    }

private val WORDS = androidx.compose.foundation.text.KeyboardOptions(capitalization = androidx.compose.ui.text.input.KeyboardCapitalization.Words)

/** «Комната и устройства»: кто в ней свой и откуда приходит. */
interface GuideRoomActs {
    fun back()
    fun rename(name: String)
    fun add(name: String, history: Boolean)
    fun rename(person: GuidePerson, name: String)
    fun remove(person: GuidePerson)
    fun unlink(device: GuideDevice)
    fun delete()
}

@Composable
fun GuideRoomRoute(account: Account, starId: String, channelId: String, app: CoroutineScope, onBack: () -> Unit) {
    val doing = rememberDoing(app)
    val stars by account.stars.stars.collectAsStateWithLifecycle()
    val guides by account.guides.all.collectAsStateWithLifecycle()
    val room = stars[starId]?.takeIf { it.isGuide }?.rooms?.firstOrNull { it.id == channelId } ?: return LaunchedEffect(Unit) { onBack() }
    FollowGuide(account, stars[starId])
    val g = account.guides
    GuideRoomScreen(room, guides[starId]?.room(channelId)?.people, doing.busy, doing.error, object : GuideRoomActs {
        override fun back() = onBack()
        override fun rename(name: String) = doing.run({ account.stars.rename(starId, channelId, name) }) {}
        override fun add(name: String, history: Boolean) = doing.run({ g.addPerson(starId, channelId, name, history) }) {}
        override fun rename(person: GuidePerson, name: String) = doing.run({ g.rename(starId, person, name) }) {}
        override fun remove(person: GuidePerson) = doing.run({ g.remove(starId, channelId, person) }) {}
        override fun unlink(device: GuideDevice) = doing.run({ g.unlink(starId, device) }) {}
        override fun delete() = doing.run({ account.stars.delete(starId, channelId) }) { onBack() }
    })
}

@Composable
fun GuideRoomScreen(room: Channel, people: List<GuidePerson>?, busy: Boolean, error: String?, act: GuideRoomActs) = Column(Modifier.fillMaxSize().imePadding()) {
    var sure by remember { mutableStateOf<Question?>(null) }
    var naming by remember { mutableStateOf<Naming?>(null) }
    // Имя вписано и ждёт, пока его добавят: удалось — поле очищаем.
    var adding by rememberSaveable { mutableStateOf("") }
    var history by rememberSaveable { mutableStateOf(false) }
    var known by remember { mutableStateOf(people?.size ?: 0) }
    LaunchedEffect(people?.size) { val now = people?.size ?: return@LaunchedEffect; if (now > known) { adding = ""; history = false }; known = now }
    TopBar(act::back, { Title(room.name) }, actions = { IconAction(Icons.Edit, "Переименовать Комнату", { naming = Naming("Название Комнаты", room.name, 48, act::rename) }, enabled = !busy) })
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).navigationBarsPadding().padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(12.dp)) {
        if (error != null) Hint(error, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = colors.danger)
        if (people?.isEmpty() == true) Hint("Это архив: его видите только вы. Добавьте человека, и он сможет сюда приходить.")
        people.orEmpty().forEach { p ->
            Column(Modifier.fillMaxWidth().clip(Card).background(colors.surface).border(1.dp, colors.line, Card).padding(start = 16.dp, end = 8.dp, top = 14.dp, bottom = 4.dp)) {
                Text(p.name, fontSize = 18.sp, lineHeight = 23.sp, fontWeight = FontWeight.SemiBold)
                Hint((if (p.devices.isEmpty()) "По ссылке ещё не приходили, " else "") + (if (p.history) "видит всю историю" else "видит то, что было после добавления").let { if (p.devices.isEmpty()) it else it.replaceFirstChar(Char::uppercase) })
                p.devices.forEach { d ->
                    Row(Modifier.fillMaxWidth().padding(top = 8.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(d.label + if (d.account) ", аккаунт Quazar" else "", fontSize = 15.sp, lineHeight = 20.sp)
                            Hint("Представились: «${d.guestName}», ${Dates.brief(d.since)}")
                        }
                        LinkButton("Отвязать", {
                            sure = Question("Отвязать устройство?", "Оно сразу перестанет видеть Комнату, а в следующий раз ${p.name} снова попадёт в Очередь.", "Отвязать") { act.unlink(d) }
                        }, enabled = !busy)
                    }
                }
                Row {
                    LinkButton("Изменить имя", { naming = Naming("Как зовут?", p.name, 40) { act.rename(p, it) } }, enabled = !busy)
                    LinkButton("Убрать", {
                        sure = Question("Закрыть Комнату для ${p.name}?", "Сообщения останутся, но ${p.name} их больше не увидит.", "Закрыть", { act.remove(p) })
                    }, enabled = !busy)
                }
            }
        }
        Label("Добавить человека")
        Field(adding, { adding = it.take(40) }, "Имя", keyboard = WORDS)
        Row(Modifier.fillMaxWidth().toggleable(history, role = Role.Switch) { history = it }.heightIn(min = 56.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            Text("Показать и прошлую переписку", Modifier.weight(1f), fontSize = 16.sp)
            Switch(history, null)
        }
        SecondButton("Добавить", {
            val name = adding.trim()
            // Архив: здесь могли писать все прежние ученики сразу.
            if (history && people?.isEmpty() != false) sure = Question("Показать всю переписку?", "$name увидит всё, что писали в «${room.name}», в том числе другие люди.", "Показать") { act.add(name, true) }
            else act.add(name, history)
        }, enabled = !busy && adding.isNotBlank() && people != null)
        SecondButton("Удалить Комнату", { sure = Question("Удалить Комнату «${room.name}»?", "Переписка, файлы и доска исчезнут.", "Удалить", act::delete) }, enabled = !busy, danger = true)
    }
    sure?.let { Confirm(it) { sure = null } }
    naming?.let { n ->
        var text by remember(n) { mutableStateOf(n.now) }
        AlertDialog(
            { naming = null }, title = { Text(n.title) }, text = { Field(text, { text = it.take(n.most) }, "Имя".takeIf { n.most == 40 } ?: "Название", keyboard = WORDS) },
            confirmButton = { TextButton({ n.save(text.trim()); naming = null }, enabled = text.isNotBlank() && text.trim() != n.now) { Text("Сохранить") } },
            dismissButton = { TextButton({ naming = null }) { Text("Отмена", color = colors.accentText) } },
        )
    }
}

private class Naming(val title: String, val now: String, val most: Int, val save: (String) -> Unit)
private class Question(val title: String, val text: String, val yes: String, val act: () -> Unit)

@Composable
private fun Confirm(sure: Question, onClose: () -> Unit) = AlertDialog(
    onClose, title = { Text(sure.title) }, text = { Text(sure.text) },
    confirmButton = { TextButton({ onClose(); sure.act() }) { Text(sure.yes, color = colors.danger) } },
    dismissButton = { TextButton(onClose) { Text("Отмена", color = colors.accentText) } },
)
