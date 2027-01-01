package ru.quazarmsg.next.ui

import android.content.ClipData
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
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
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.ChatMember
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.FileRef
import ru.quazarmsg.core.chat.History
import ru.quazarmsg.core.chat.ImageRef
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.guide.Visit
import ru.quazarmsg.core.guide.VisitRoom
import ru.quazarmsg.core.guide.VisitState
import ru.quazarmsg.core.room.RoomGuest
import ru.quazarmsg.core.room.Stay
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.Occupant
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.StarFeed
import kotlin.time.Clock
import kotlin.time.Instant

// «Путеводная» глазами ученика: та же страница, что на сайте (web/src/pages/PersonPage.tsx), и те же слова.

private fun roomTitle(room: VisitRoom) = if (room.others.isEmpty()) "Личная Комната" else "Вместе с: ${room.others.joinToString(", ")}"

/** Что сейчас происходит. Кто у учителя, не говорим никогда. */
internal fun waitingText(state: VisitState) = when {
    !state.approved -> "${state.teacher} видит, что вы пришли, и скоро решит, впустить ли вас. Не закрывайте этот экран."
    state.busy -> "Учитель пока занят, вас скоро позовут. Не закрывайте этот экран."
    else -> "Учитель видит, что вы пришли, и скоро вас впустит. Не закрывайте этот экран."
}

internal fun meetingText(room: VisitRoom, now: Instant = Clock.System.now()): String? {
    val at = room.startsAt ?: return null
    val start = runCatching { Instant.parse(at) }.getOrNull() ?: return null
    return if (start <= now) "Встреча уже идёт" else "Следующая встреча: ${Dates.ahead(at, Dates.MOSCOW)} по Москве"
}

interface VisitActs {
    fun back()
    /** «Да, это я» — один из тех, кого узнали. */
    fun choose(name: String)
    fun introduce(name: String, other: Boolean)
    fun notMe()
    fun pick(room: VisitRoom)
    fun enter()
    fun giveUp()
    fun chat(room: VisitRoom)
    fun board(room: VisitRoom)
    fun forget()
}

/** Пока экран или чат ссылки видны, спрашиваем сервер сами: ученику он событий не шлёт. */
@Composable
internal fun FollowVisit(account: Account, code: String) {
    val scope = rememberCoroutineScope()
    LifecycleStartEffect(code) {
        val job = scope.launch { account.visits.follow(code) }
        onStopOrDispose { job.cancel() }
    }
}

@Composable
fun VisitRoute(account: Account, code: String, app: CoroutineScope, onBack: () -> Unit, onBoard: (channelId: String) -> Unit, onChat: (channelId: String) -> Unit) {
    val visits = account.visits
    val doing = rememberDoing(app)
    val all by visits.all.collectAsStateWithLifecycle()
    val visit = all[code] ?: Visit(code)
    FollowVisit(account, code)
    KeepScreenOn(visit.state?.waiting == true)
    fun leave() { visits.away(code); onBack() }
    BackHandler { leave() }
    VisitScreen(visit, doing.busy, doing.error, account.user.title.substringBefore(' '), object : VisitActs {
        override fun back() = leave()
        override fun choose(name: String) = doing.run({ visits.choose(code, name) }) {}
        override fun introduce(name: String, other: Boolean) = doing.run({ visits.introduce(code, name, other) }) {}
        override fun notMe() { doing.error = null; visits.notMe(code) }
        override fun pick(room: VisitRoom) = visits.pick(code, room.channelId)
        override fun enter() = doing.run({ visits.enter(code) }) {}
        override fun giveUp() = doing.run({ visits.giveUp(code) }) {}
        override fun chat(room: VisitRoom) = onChat(room.channelId)
        override fun board(room: VisitRoom) = onBoard(room.channelId)
        override fun forget() { visits.forget(code); onBack() }
    })
}

/** account — как человека зовут в Квазаре: предложим, чтобы не печатать. */
@Composable
fun VisitScreen(visit: Visit, busy: Boolean, error: String?, account: String, act: VisitActs) = Column(Modifier.fillMaxSize().sky().imePadding()) {
    val state = visit.state
    val info = visit.info
    TopBar(act::back, { Title("Путеводная") })
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).navigationBarsPadding().padding(horizontal = 20.dp, vertical = 12.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
        if (info == null) {
            Hint(visit.trouble ?: "Открываем вашу Комнату…", Modifier.padding(vertical = 32.dp).semantics { liveRegion = LiveRegionMode.Polite }, center = true, color = if (visit.trouble != null) colors.danger else colors.muted)
            if (visit.dead) SecondButton("Убрать этого учителя", act::forget)
            return@Column
        }
        val teacher = state?.teacher ?: info.teacher
        Planet(visit.room?.channelId ?: info.starId, 96.dp, true)
        Text(if (state?.approved == true) "Ваша Комната" else teacher, fontSize = 24.sp, lineHeight = 30.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
        Hint(if (state?.approved == true) "${state.name} · $teacher" else state?.starName ?: info.starName, center = true)
        if (error != null) Hint(error, Modifier.semantics { liveRegion = LiveRegionMode.Assertive }, center = true, color = colors.danger)
        when {
            visit.me == null -> Meeting(visit, busy, account, act)
            state == null -> Hint("Открываем вашу Комнату…", center = true)
            else -> Inside(visit, state, busy, act)
        }
    }
}

/** Кто пришёл: узнаём сами или просим представиться. */
@Composable
private fun ColumnScope.Meeting(visit: Visit, busy: Boolean, account: String, act: VisitActs) {
    var other by rememberSaveable { mutableStateOf(false) }
    var name by rememberSaveable { mutableStateOf("") }
    val familiar = visit.familiar
    if (familiar.isNotEmpty() && !other) {
        Text(if (familiar.size > 1) "Кто пришёл?" else "Вы ${familiar.single()}?", fontSize = 18.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold)
        familiar.forEach { who -> MainButton(if (familiar.size > 1) who else "Да, это я", { act.choose(who) }, enabled = !busy) }
        SecondButton(if (familiar.size > 1) "Меня здесь нет" else "Это не я", { other = true }, enabled = !busy)
        return
    }
    Field(name, { name = it.take(40) }, "Как вас зовут?", keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Words))
    MainButton("Попроситься к учителю", { act.introduce(name, other) }, enabled = name.isNotBlank() && !busy)
    if (!other && name.isEmpty() && account.isNotEmpty()) SecondButton("Я $account", { name = account.take(40) })
    Hint("Учитель увидит, кто пришёл, и впустит вас, а этот телефон мы запомним.", center = true)
    if (other && familiar.isNotEmpty()) LinkButton("Назад", { other = false })
}

@Composable
private fun ColumnScope.Inside(visit: Visit, state: VisitState, busy: Boolean, act: VisitActs) {
    val room = visit.room
    if (state.waiting) {
        val shape = RoundedCornerShape(24.dp)
        Column(Modifier.fillMaxWidth().background(colors.surface, shape).border(1.dp, colors.online.copy(alpha = 0.6f), shape).padding(20.dp).semantics { liveRegion = LiveRegionMode.Polite }, Arrangement.spacedBy(6.dp), Alignment.CenterHorizontally) {
            Text("Вы в Очереди", fontSize = 19.sp, lineHeight = 24.sp, fontWeight = FontWeight.Bold)
            Hint(waitingText(state), center = true)
        }
        SecondButton("Не ждать", act::giveUp, enabled = !busy)
    } else {
        if (state.refused) Hint("Учитель пока не может вас принять. Попробуйте через минуту.", Modifier.semantics { liveRegion = LiveRegionMode.Polite }, center = true)
        else if (!state.approved) Hint("Чтобы войти, попроситесь к учителю.", center = true)
        if (state.rooms.size > 1) Column(Modifier.fillMaxWidth().selectableGroup()) { state.rooms.forEach { r -> Chip(roomTitle(r), r.channelId == room?.channelId) { act.pick(r) } } }
        room?.let { meetingText(it) }?.let { Text(it, fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center) }
        if (state.approved && room == null) Hint("Комнаты сейчас нет, напишите учителю.", center = true)
        if (room != null || !state.approved) GreenButton(if (state.approved) "Войти" else "Попроситься к учителю", act::enter, enabled = !busy && !state.refused)
    }
    if (state.approved && room != null) {
        SecondButton(if (visit.unread > 0) "Чат и файлы · ${visit.unread}" else "Чат и файлы", { act.chat(room) })
        SecondButton(BOARD, { act.board(room) })
        Hint("Писать и отправлять файлы можно в любое время, не только на встрече.", center = true)
    }
    if (!state.waiting) LinkButton("Я не ${state.name}", act::notMe, enabled = !busy)
}

// --- Комната ---

/** Комната ученика для общего экрана: состав он узнаёт от самой связи, а не от Звезды. */
internal fun visitStar(stay: Stay, guest: RoomGuest, people: Map<String, String>) = Star(
    stay.starId, "", kind = "guide", myRole = "visitor", channels = listOf(Channel(stay.channelId, "planet", stay.name)),
    voice = mapOf(stay.channelId to people.map { (id, name) -> Occupant(id, guestName = name) } + Occupant(guest.id, guestName = guest.name, hand = stay.hand)),
)

// --- чат ---

const val VISIT = "visit"

/** Чат Комнаты ученика: писать и прикреплять, остальное — у участников Звезды. */
class VisitTalk(private val account: Account, private val code: String, private val channelId: String) : Talk {
    private val visits = account.visits
    override val history get() = throw UnsupportedOperationException("Поиска здесь нет")
    override val album = 1
    override suspend fun send(text: String, replyTo: Message?) = visits.send(code, channelId, text)
    override suspend fun attach(what: Outgoing, replyTo: Message?) {
        when (what) {
            is Outgoing.Photos -> what.photos.single().let { visits.sendFile(code, channelId, it.bytes, "Фото.jpg", it.mime, what.caption) }
            is Outgoing.Video -> visits.sendFile(code, channelId, what.file.read(), what.file.name, what.file.mime)
            is Outgoing.File -> visits.sendFile(code, channelId, what.file.read(), what.file.name, what.file.mime)
            is Outgoing.Round, is Outgoing.Voice -> throw UnsupportedOperationException("В Звёздах такого нет")
        }
    }
    override suspend fun edit(message: Message, text: String) {}
    override suspend fun react(message: Message, emoji: String) {}
    override suspend fun delete(message: Message) {}
    override suspend fun loadOlder() = visits.loadOlder(code, channelId)
    override suspend fun retry(clientId: String) = visits.retry(code, channelId, clientId)
    override fun discard(clientId: String) = visits.discard(clientId)
}

internal fun visitChat(channelId: String, teacher: String, me: String, feed: StarFeed): ChatState {
    val people = LinkedHashMap<String, User>()
    for (m in feed.messages) { m.replyTo?.sender?.let { people[it.id] = it }; m.sender?.let { people[it.id] = it } }
    return ChatState(
        Chat(channelId, VISIT, "Ваша Комната", "", members = people.values.map { ChatMember(it) }), me,
        History(feed.messages.map { it.asMessage() }, feed.complete, feed.loading, feed.error),
        satellite = Satellite(teacher, Satellite.Kind.Room, note = "Эту переписку видят только те, кому открыта ваша Комната."),
    )
}

/** Комнату закрыли или это уже другой человек. */
internal fun Visit.lost(channelId: String) = info != null && me == null || state?.let { s -> s.rooms.none { it.channelId == channelId } } == true

@Composable
fun VisitChatRoute(account: Account, code: String, channelId: String, model: ChatModel, onBack: () -> Unit) {
    val visits = account.visits
    val all by visits.all.collectAsStateWithLifecycle()
    val visit = all[code] ?: Visit(code)
    FollowVisit(account, code)
    LifecycleStartEffect(code, channelId) { visits.reads(code, channelId, true); onStopOrDispose { visits.reads(code, channelId, false) } }
    val feed by remember(code, channelId) { visits.feed(code, channelId) }.collectAsStateWithLifecycle()
    val gone = visit.lost(channelId)
    LaunchedEffect(gone) { if (gone) onBack() }
    if (gone) return
    val pending by visits.pending.collectAsStateWithLifecycle()
    val connected by account.connected.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val media = LocalMedia.current
    val attaching = rememberAttaching(model, channelId)
    var menu by remember { mutableStateOf<BubbleData?>(null) }
    LaunchedEffect(model) { model.problems.collect { Toast.makeText(context, it, Toast.LENGTH_LONG).show() } }
    val me = visit.me?.identity.orEmpty()
    val teacher = visit.state?.teacher ?: visit.info?.teacher.orEmpty()
    val state = remember(feed, me, teacher) { visitChat(channelId, teacher, me, feed) }.copy(
        outbox = pending.filter { it.chatId == channelId }.map { it.copy(text = Payloads.encodeText(it.text)) }, connected = connected,
        draft = model.draft, upload = model.upload, preparing = model.preparing,
    )
    ChatScreen(state, object : ChatActions {
        override fun back() = onBack()
        override fun type(value: TextFieldValue) = model.type(value)
        override fun send() = model.send()
        override fun pickPhoto() = attaching.photo()
        override fun pickFile() = attaching.file()
        override fun retryUpload() = model.retryUpload()
        override fun dropUpload() = model.dropUpload()
        override fun cancelExtra() = model.cancelExtra()
        override fun menu(data: BubbleData) { menu = data }
        override fun react(message: Message, emoji: String) {}
        override fun photos(images: List<ImageRef>, index: Int) { model.viewing = Viewing(images, index) }
        override fun video(file: FileRef) { media.stop(); model.watch(file) }
        override fun loadOlder() = model.loadOlder()
    })
    val sent = menu?.let { open -> open.message == null && pending.none { it.clientId == open.key } } == true
    LaunchedEffect(sent) { if (sent) menu = null }
    menu?.takeUnless { sent }?.let { data ->
        MessageMenu(
            data, state.chat, me, onClose = { menu = null }, onReact = {}, onReply = null,
            onCopy = { text -> scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Сообщение Quazar", text))) } },
            onEdit = {}, onDelete = {}, onHide = {}, onRetry = { model.retry(data.key) }, onDiscard = { model.discard(data.key) }, onSave = { attaching.save(data.payload) },
        )
    }
    Opened(model, channelId, attaching)
}
