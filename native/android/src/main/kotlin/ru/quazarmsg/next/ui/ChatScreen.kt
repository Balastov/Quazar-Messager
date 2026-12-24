package ru.quazarmsg.next.ui

import android.content.ClipData
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.Presence
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.History
import ru.quazarmsg.core.chat.ImageRef
import ru.quazarmsg.core.chat.KeyStatus
import ru.quazarmsg.core.chat.OutboxItem
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.next.Pictures
import java.time.Duration
import java.time.LocalDate

/** Порядок и набор — web/src/chat/reactions.ts. */
val REACTIONS = listOf("👍", "👎", "❤️", "🔥", "😂", "😮", "😢", "🎉")

data class ChatState(
    val chat: Chat, val myId: String, val history: History, val outbox: List<OutboxItem> = emptyList(), val connected: Boolean = true,
    val keys: KeyStatus = KeyStatus.Ready, val presence: Presence? = null, val typing: Set<String> = emptySet(),
    val draft: TextFieldValue = TextFieldValue(), val replyTo: Message? = null, val editing: Message? = null, val upload: PhotoUpload? = null,
)

interface ChatActions {
    fun back()
    fun keys()
    fun type(value: TextFieldValue)
    fun send()
    fun pickPhoto()
    fun cancelExtra()
    fun menu(data: BubbleData)
    fun react(message: Message, emoji: String)
    fun photo(ref: ImageRef)
    fun loadOlder()
    fun retryUpload()
    fun dropUpload()
}

@Composable
fun ChatRoute(model: ChatModel, app: CoroutineScope, onBack: () -> Unit, onKeys: () -> Unit) {
    val account = model.account
    val chats by account.chats.collectAsStateWithLifecycle()
    val chat = chats.firstOrNull { it.id == model.chatId }
    // Чат видно — его сообщения прочитаны; свернули приложение — уже нет.
    LifecycleStartEffect(model.chatId) {
        // Начинаем сразу, а не «когда-нибудь в фоне»: иначе быстро закрытый чат так и считался бы открытым.
        val opening = app.launch(start = CoroutineStart.UNDISPATCHED) { account.setActive(model.chatId) }
        onStopOrDispose { opening.cancel(); account.leave(model.chatId) }
    }
    if (chat == null) {
        val loaded by account.chatsLoaded.collectAsStateWithLifecycle()
        if (loaded) LaunchedEffect(Unit) { onBack() }
        return
    }
    val history by remember(model) { account.history(model.chatId) }.collectAsStateWithLifecycle()
    val outbox by account.outbox.collectAsStateWithLifecycle()
    val connected by account.connected.collectAsStateWithLifecycle()
    val keys by account.keys.collectAsStateWithLifecycle()
    val presence by account.presence.collectAsStateWithLifecycle()
    val typing by account.typing.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf<BubbleData?>(null) }
    var viewing by remember { mutableStateOf<ImageRef?>(null) }
    val picker = rememberLauncherForActivityResult(PickVisualMedia()) { uri -> if (uri != null) model.pick(context.contentResolver, uri) }
    LaunchedEffect(model) { model.problems.collect { Toast.makeText(context, it, Toast.LENGTH_LONG).show() } }
    BackHandler(model.editing != null || model.replyTo != null) { model.cancelExtra() }

    ChatScreen(
        ChatState(
            chat, account.myId, history, outbox.filter { it.chatId == chat.id }, connected, keys, presence[chat.peer(account.myId)?.id], typing[chat.id].orEmpty(),
            model.draft, model.replyTo, model.editing, model.upload,
        ),
        object : ChatActions {
            override fun back() = onBack()
            override fun keys() = onKeys()
            override fun type(value: TextFieldValue) = model.type(value)
            override fun send() = model.send()
            override fun pickPhoto() = picker.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly))
            override fun cancelExtra() = model.cancelExtra()
            override fun menu(data: BubbleData) { menu = data }
            override fun react(message: Message, emoji: String) = model.react(message, emoji)
            override fun photo(ref: ImageRef) { viewing = ref }
            override fun loadOlder() = model.loadOlder()
            override fun retryUpload() = model.retryUpload()
            override fun dropUpload() = model.dropUpload()
        },
    )

    // Сообщение ушло, пока меню открыто: «Не отправлять» уже неправда, а у отправленного меню другое.
    val sent = menu?.let { open -> open.message == null && outbox.none { it.clientId == open.key } } == true
    LaunchedEffect(sent) { if (sent) menu = null }
    menu?.takeUnless { sent }?.let { data ->
        MessageMenu(
            data, chat, account.myId, onClose = { menu = null },
            onReact = { emoji -> data.message?.let { model.react(it, emoji) } },
            onReply = { data.message?.let(model::reply) },
            onCopy = { text -> scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Сообщение Quazar", text))) } },
            onEdit = { data.message?.let(model::edit) },
            onDelete = { data.message?.let(model::delete) },
            onHide = { data.message?.let(model::hide) },
            onRetry = { model.retry(data.key) },
            onDiscard = { model.discard(data.key) },
        )
    }
    model.picked?.let { photo ->
        val image = remember(photo) { Pictures.thumbnail(photo) }
        AlertDialog(
            onDismissRequest = model::dropPicked,
            title = { Text("Отправить фото?") },
            text = { if (image != null) Image(image, "Выбранное фото", Modifier.fillMaxWidth().heightIn(max = 380.dp).clip(RoundedCornerShape(14.dp)), contentScale = ContentScale.Fit) },
            confirmButton = { TextButton(model::sendPicked) { Text("Отправить", color = colors.accentText) } },
            dismissButton = { TextButton(model::dropPicked) { Text("Отмена", color = colors.accentText) } },
        )
    }
    viewing?.let { PhotoViewer(chat.id, it) { viewing = null } }
}

/** Лента снизу вверх: очередь отправки, затем сообщения от новых к старым; между днями — дата. */
private sealed interface Row {
    val key: String
    data class Item(val data: BubbleData) : Row { override val key get() = data.key }
    data class Day(val date: LocalDate) : Row { override val key get() = "day-$date" }
}

private fun rows(state: ChatState): List<Row> {
    val me = state.myId
    val names = state.chat.members.associate { it.user.id to it.user.title }
    fun name(id: String?) = if (id == me) "Вы" else names[id] ?: state.chat.peer(me)?.title
    val out = ArrayList<Row>()
    var day: LocalDate? = null
    var previous: Message? = null
    for (m in state.history.messages) {
        val at = Dates.parse(m.createdAt)
        if (at != null && at.toLocalDate() != day) { day = at.toLocalDate(); out += Row.Day(day); previous = null }
        val joined = previous != null && previous.senderId == m.senderId && at != null && Dates.parse(previous.createdAt)?.let { Duration.between(it, at).toMinutes() < 5 } == true
        out += Row.Item(BubbleData(
            m.id, m.payload, m.senderId == me, m.createdAt, m,
            author = if (state.chat.type == "group" && m.senderId != me && !joined) name(m.senderId) ?: "Удалённый аккаунт" else null,
            replyAuthor = m.replyTo?.let { name(it.senderId) }, replyPayload = m.replyTo?.payload, joined = joined, showStatus = state.chat.type != "saved",
        ))
        previous = m
    }
    for (item in state.outbox) {
        val today = Dates.parse(item.createdAt)?.toLocalDate()
        if (today != null && today != day && day != null && today > day) { day = today; out += Row.Day(today) }
        out += Row.Item(BubbleData(
            item.clientId, item.text, true, item.createdAt, replyAuthor = item.replyTo?.let { name(it.senderId) }, replyPayload = item.replyTo?.payload, error = item.error,
        ))
    }
    out.reverse()
    return out
}

@Composable
fun ChatScreen(state: ChatState, act: ChatActions) = Column(Modifier.fillMaxSize().imePadding()) {
    val peer = state.chat.peer(state.myId)
    TopBar(act::back, {
        ChatAvatar(state.chat, state.myId, 40, state.connected && state.presence?.online == true)
        Column(Modifier.weight(1f)) {
            Text(state.chat.title(state.myId), fontSize = 17.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val live = state.typing.isNotEmpty() && state.connected
            val subtitle = when {
                !state.connected -> "соединяемся…"
                live -> if (state.chat.type == "group") "${state.chat.members.firstOrNull { it.user.id in state.typing }?.user?.title ?: "Кто-то"} печатает…" else "печатает…"
                state.chat.type == "saved" -> "видите только вы"
                state.chat.type == "group" -> "участников: ${state.chat.members.size}"
                peer != null -> Dates.presence(state.presence)
                else -> ""
            }
            if (subtitle.isNotEmpty()) Text(subtitle, color = if (live || (state.connected && state.presence?.online == true)) colors.online else colors.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    })
    Feed(state, act, Modifier.weight(1f))
    Bottom(state, act)
}

@Composable
private fun Feed(state: ChatState, act: ChatActions, modifier: Modifier) = BoxWithConstraints(modifier.fillMaxWidth()) {
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val rows = remember(state.history.messages, state.outbox, state.chat.members) { rows(state) }
    val bubble = minOf((maxWidth.value * 0.82f).toInt(), 480)
    val newest = rows.firstOrNull()
    // Своё сообщение показываем всегда; чужое — если человек и так у конца ленты.
    LaunchedEffect(newest?.key) {
        val mine = (newest as? Row.Item)?.data?.let { it.mine && it.message == null } == true
        if (list.firstVisibleItemIndex <= 2 || mine) list.animateScrollToItem(0)
    }
    LaunchedEffect(list, state.history.complete) {
        if (!state.history.complete) snapshotFlow { list.layoutInfo.run { (visibleItemsInfo.lastOrNull()?.index ?: 0) >= totalItemsCount - 10 } to list.layoutInfo.totalItemsCount }
            .distinctUntilChanged().collect { (near, _) -> if (near) act.loadOlder() }
    }
    if (rows.isEmpty()) Centered {
        when {
            state.history.loading && state.connected -> CircularProgressIndicator(Modifier.size(32.dp), colors.accent, 3.dp)
            state.history.error != null || !state.connected -> Hint("Сообщения появятся, когда будет связь", center = true)
            state.chat.type == "saved" -> Hint("Пишите сюда заметки и сохраняйте фото. Их видите только вы.", center = true)
            state.chat.isEncrypted -> Hint("Сообщений пока нет. Чат зашифрован: прочитать его можете только вы и собеседник.", center = true)
            else -> Hint("Сообщений пока нет", center = true)
        }
    }
    LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(vertical = 8.dp), reverseLayout = true) {
        items(rows, { it.key }, { if (it is Row.Day) "day" else "bubble" }) { row ->
            when (row) {
                is Row.Day -> Box(Modifier.fillMaxWidth().padding(vertical = 12.dp), Alignment.Center) {
                    Text(Dates.day(row.date), Modifier.background(colors.surface, CircleShape).padding(horizontal = 12.dp, vertical = 5.dp), colors.muted, fontSize = 13.sp)
                }
                is Row.Item -> Bubble(
                    row.data, state.chat.id, state.myId, bubble, { act.menu(row.data) }, act::photo,
                    onReaction = { emoji -> row.data.message?.let { act.react(it, emoji) } },
                    onReplyClick = {
                        val target = rows.indexOfFirst { it.key == row.data.message?.replyTo?.id }
                        if (target >= 0) scope.launch { list.animateScrollToItem(target) }
                    },
                )
            }
        }
        if (state.history.loading && rows.isNotEmpty() && !state.history.complete) item("loading") {
            Box(Modifier.fillMaxWidth().padding(12.dp), Alignment.Center) { CircularProgressIndicator(Modifier.size(22.dp), colors.dim, 2.dp) }
        }
    }
    val away by remember { derivedStateOf { list.firstVisibleItemIndex > 4 } }
    if (away) Box(
        Modifier.align(Alignment.BottomEnd).padding(14.dp).size(46.dp).clip(CircleShape).background(colors.surface).border(1.dp, colors.line, CircleShape)
            .clickable(onClickLabel = "К последним сообщениям") { scope.launch { list.scrollToItem(0) } },
        Alignment.Center,
    ) { Icon(Icons.Down, "К последним сообщениям", tint = colors.text) }
}

@Composable
private fun Bottom(state: ChatState, act: ChatActions) = Column(Modifier.fillMaxWidth().background(colors.background).navigationBarsPadding()) {
    state.upload?.let { upload ->
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
            if (upload.error == null) {
                CircularProgressIndicator(Modifier.size(18.dp), colors.accent, 2.dp)
                Text("Отправляем фото…", Modifier.padding(vertical = 10.dp), colors.muted, fontSize = 14.sp)
            } else {
                Text("Фото не отправлено: ${upload.error}", Modifier.weight(1f), colors.danger, fontSize = 14.sp)
                LinkButton("Повторить", act::retryUpload)
                IconAction(Icons.Close, "Не отправлять", act::dropUpload, tint = colors.muted)
            }
        }
    }
    when {
        state.chat.type == "news" -> return@Column
        state.chat.type == "direct" && state.chat.peer(state.myId) == null -> { Hint("Собеседник удалил аккаунт. Написать ему нельзя.", Modifier.fillMaxWidth().padding(16.dp), center = true); return@Column }
        state.chat.isEncrypted && state.keys is KeyStatus.NeedsKeys -> { Box(Modifier.padding(12.dp)) { MainButton("Открыть переписку на этом телефоне", act::keys) }; return@Column }
    }
    val extra = state.editing ?: state.replyTo
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(extra?.id) { if (extra != null) { focus.requestFocus(); keyboard?.show() } }
    if (extra != null) Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        val author = when { state.editing != null -> "Изменить сообщение"; extra.senderId == state.myId -> "Ответ себе"; else -> "Ответ: ${state.chat.members.firstOrNull { it.user.id == extra.senderId }?.user?.title ?: state.chat.title(state.myId)}" }
        Quoted(author, extra.payload, colors.text, colors.muted, Modifier.weight(1f))
        IconAction(Icons.Close, "Отменить", act::cancelExtra, tint = colors.muted)
    }
    Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 6.dp), verticalAlignment = Alignment.Bottom) {
        if (state.editing == null) IconAction(Icons.Photo, "Прикрепить фото", act::pickPhoto, tint = colors.muted, enabled = state.upload?.let { it.error != null } ?: true)
        val shape = RoundedCornerShape(24.dp)
        BasicTextField(
            state.draft, act::type, Modifier.weight(1f).padding(horizontal = 2.dp).focusRequester(focus),
            textStyle = TextStyle(colors.text, fontSize = 16.sp, lineHeight = 21.sp), cursorBrush = SolidColor(colors.accent), maxLines = 6,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            decorationBox = { inner ->
                Box(Modifier.clip(shape).background(colors.surface).border(1.dp, colors.line, shape).heightIn(min = 48.dp).padding(horizontal = 16.dp, vertical = 12.dp), Alignment.CenterStart) {
                    if (state.draft.text.isEmpty()) Text("Сообщение", color = colors.dim, fontSize = 16.sp)
                    inner()
                }
            },
        )
        val ready = state.draft.text.isNotBlank()
        Box(
            Modifier.padding(start = 4.dp).size(48.dp).clip(CircleShape).then(if (ready) Modifier.background(colors.button) else Modifier)
                .clickable(ready, role = Role.Button, onClickLabel = "Отправить", onClick = act::send),
            Alignment.Center,
        ) { Icon(if (state.editing != null) Icons.Check else Icons.Send, if (state.editing != null) "Сохранить" else "Отправить", tint = if (ready) colors.buttonText else colors.dim) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MessageMenu(
    data: BubbleData, chat: Chat, myId: String, onClose: () -> Unit, onReact: (String) -> Unit, onReply: () -> Unit, onCopy: (String) -> Unit,
    onEdit: () -> Unit, onDelete: () -> Unit, onHide: () -> Unit, onRetry: () -> Unit, onDiscard: () -> Unit,
) {
    var confirm by remember { mutableStateOf(false) }
    if (confirm) {
        AlertDialog(
            onDismissRequest = onClose, title = { Text("Удалить у всех?") }, text = { Text("Сообщение пропадёт и у собеседника. Вернуть его нельзя.") },
            confirmButton = { TextButton({ onDelete(); onClose() }) { Text("Удалить", color = colors.danger) } },
            dismissButton = { TextButton(onClose) { Text("Отмена", color = colors.accentText) } },
        )
        return
    }
    ModalBottomSheet(onClose, containerColor = colors.surface) {
        MenuBody(data, chat, myId, { action -> action(); onClose() }, onReact, onReply, onCopy, onEdit, { confirm = true }, onHide, onRetry, onDiscard)
    }
}

@Composable
fun MenuBody(
    data: BubbleData, chat: Chat, myId: String, run: (() -> Unit) -> Unit, onReact: (String) -> Unit, onReply: () -> Unit, onCopy: (String) -> Unit,
    onEdit: () -> Unit, onDelete: () -> Unit, onHide: () -> Unit, onRetry: () -> Unit, onDiscard: () -> Unit,
) = Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(bottom = 8.dp)) {
    val content = remember(data.payload) { Payloads.open(data.payload).content }
    val text = when (content) { is Content.Text -> content.text; is Content.Photos -> content.caption.takeIf { it.isNotBlank() }; else -> null }
    val message = data.message
    if (message == null) {
        if (data.error != null) MenuItem(Icons.Send, "Отправить ещё раз") { run(onRetry) }
        if (text != null) MenuItem(Icons.Copy, "Скопировать текст") { run { onCopy(text) } }
        MenuItem(Icons.Delete, "Не отправлять", danger = true) { run(onDiscard) }
        return@Column
    }
    val readable = content != Content.Locked
    val writable = chat.type != "news"
    if (readable && writable) Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp), Arrangement.SpaceBetween) {

        REACTIONS.forEach { emoji ->
            val chosen = message.reactions.any { it.payload == emoji && it.userId == myId }
            Box(Modifier.weight(1f).heightIn(min = 48.dp).clip(CircleShape).background(if (chosen) colors.accent.copy(alpha = 0.3f) else colors.surface).clickable { run { onReact(emoji) } }, Alignment.Center) { Text(emoji, fontSize = 24.sp) }
        }
    }
    if (readable && writable) MenuItem(Icons.Reply, "Ответить") { run(onReply) }
    if (text != null) MenuItem(Icons.Copy, "Скопировать текст") { run { onCopy(text) } }
    if (data.mine && content is Content.Text && chat.type != "support") MenuItem(Icons.Edit, "Изменить") { run(onEdit) }
    if (writable) MenuItem(Icons.Hide, "Удалить у себя") { run(onHide) }
    if (data.mine && writable && chat.type != "saved") MenuItem(Icons.Delete, "Удалить у всех", danger = true, onClick = onDelete)
}

@Composable
private fun MenuItem(icon: ImageVector, text: String, danger: Boolean = false, onClick: () -> Unit) =
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).heightIn(min = 52.dp).padding(horizontal = 20.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
        val tint = if (danger) colors.danger else colors.text
        Icon(icon, null, Modifier.size(22.dp), tint)
        Text(text, color = tint, fontSize = 16.sp)
    }
