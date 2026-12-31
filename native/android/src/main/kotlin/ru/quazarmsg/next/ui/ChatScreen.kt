package ru.quazarmsg.next.ui

import android.Manifest
import android.content.ClipData
import android.content.pm.PackageManager
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ru.quazarmsg.next.Movie
import java.time.Duration
import java.time.LocalDate
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.Presence
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.FileRef
import ru.quazarmsg.core.chat.History
import ru.quazarmsg.core.chat.ImageRef
import ru.quazarmsg.core.chat.KeyStatus
import ru.quazarmsg.core.chat.OutboxItem
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.chat.PeerKey
import ru.quazarmsg.core.chat.Search
import ru.quazarmsg.core.star.GatheringStep

/** Порядок и набор — web/src/chat/reactions.ts. */
val REACTIONS = listOf(
    "👍", "❤️", "🔥", "😂", "😮", "😢", "🎉", "👎",
    "🙏", "👏", "🤝", "💪", "💯", "🚀", "✅", "👀",
    "😍", "🥰", "😎", "🤔", "🤯", "😱", "😡", "😴",
)

/** Столько видно сразу, на восьмом месте — «Все реакции». */
private const val REACTIONS_SHORT = 7

data class ChatState(
    val chat: Chat, val myId: String, val history: History, val outbox: List<OutboxItem> = emptyList(), val connected: Boolean = true,
    val keys: KeyStatus = KeyStatus.Ready, val presence: Presence? = null, val typing: Set<String> = emptySet(),
    val draft: TextFieldValue = TextFieldValue(), val replyTo: Message? = null, val editing: Message? = null, val upload: Upload? = null,
    val recording: Recording? = null, val preparing: Boolean = false,
    /** Кружок, который сейчас открыт в ленте. */
    val round: Movie? = null,
    val search: ChatSearch? = null,
    /** Сообщение, к которому нужно перейти. */
    val target: String? = null,
    /** Это Спутник Звезды или чат Комнаты. */
    val satellite: Satellite? = null,
    /** Что знаем о ключе собеседника. */
    val trust: PeerKey.State? = null,
) {
    fun nameOf(id: String?): String? = if (id == myId) "Вы" else chat.members.firstOrNull { it.user.id == id }?.user?.title ?: chat.peer(myId)?.title
}

/** Пустые — то, что есть только в чатах или только в Спутниках. */
interface ChatActions {
    fun back()
    fun call() {}
    fun keys() {}
    /** Сверка кода безопасности с собеседником. */
    fun safety() {}
    fun dismissRekey() {}
    fun type(value: TextFieldValue)
    fun send()
    fun pickPhoto() {}
    fun pickFile() {}
    fun recordRound() {}
    fun record() {}
    fun sendRecording() {}
    fun dropRecording() {}
    fun cancelExtra()
    fun menu(data: BubbleData)
    fun react(message: Message, emoji: String)
    fun photos(images: List<ImageRef>, index: Int) {}
    fun video(file: FileRef)
    fun loadOlder()
    fun retryUpload() {}
    fun dropUpload() {}
    fun stickers() {}
    /** null — закончить поиск. */
    fun search(query: String?) {}
    fun deeper() {}
    /** Искать во всей Звезде, а не только здесь. */
    fun everywhere(on: Boolean) {}
    /** О чём уведомлять в этом Спутнике. */
    fun notices() {}
    fun jump(message: Message) {}
    /** Перешли к target. */
    fun arrived() {}
    fun acceptRules() {}
    /** Открыть ветку под сообщением. */
    fun thread(message: Message) {}
    fun follow(on: Boolean) {}
    fun newPoll() {}
    fun vote(message: Message, options: List<Int>) {}
    fun closePoll(message: Message) {}
    fun gathering(message: Message, step: GatheringStep) {}
    /** Когда напомнить о сборе. */
    fun remind(message: Message) {}
}

@Composable
fun ChatRoute(account: Account, chatId: String, model: ChatModel, app: CoroutineScope, onBack: () -> Unit, onCall: (Chat) -> Unit, onSafety: (String) -> Unit, onKeys: () -> Unit) {
    val chats by account.chats.collectAsStateWithLifecycle()
    val chat = chats.firstOrNull { it.id == chatId }
    // Чат видно — его сообщения прочитаны; свернули приложение — уже нет.
    LifecycleStartEffect(chatId) {
        // Начинаем сразу, а не «когда-нибудь в фоне»: иначе быстро закрытый чат так и считался бы открытым.
        val opening = app.launch(start = CoroutineStart.UNDISPATCHED) { account.setActive(chatId) }
        onStopOrDispose { opening.cancel(); account.leave(chatId) }
    }
    if (chat == null) {
        val loaded by account.chatsLoaded.collectAsStateWithLifecycle()
        if (loaded) LaunchedEffect(Unit) { onBack() }
        return
    }
    val history by remember(model) { account.history(chatId) }.collectAsStateWithLifecycle()
    val outbox by account.outbox.collectAsStateWithLifecycle()
    val connected by account.connected.collectAsStateWithLifecycle()
    val keys by account.keys.collectAsStateWithLifecycle()
    val presence by account.presence.collectAsStateWithLifecycle()
    val typing by account.typing.collectAsStateWithLifecycle()
    val peers by account.peers.collectAsStateWithLifecycle()
    val peerId = if (chat.type == "direct") chat.peer(account.myId)?.id else null
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf<BubbleData?>(null) }
    val attaching = rememberAttaching(model, chatId)
    val media = LocalMedia.current
    val microphone = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) model.record(context) else Toast.makeText(context, "Без микрофона голосовое не записать. Разрешить его можно в настройках Android", Toast.LENGTH_LONG).show()
    }
    var rounding by remember { mutableStateOf(false) }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        if (granted.isNotEmpty() && granted.values.all { it }) rounding = true
        else Toast.makeText(context, "Без камеры и микрофона кружок не записать. Разрешить их можно в настройках Android", Toast.LENGTH_LONG).show()
    }
    LifecycleStartEffect(model) { onStopOrDispose { model.pauseRecording() } }
    LaunchedEffect(model) { model.problems.collect { Toast.makeText(context, it, Toast.LENGTH_LONG).show() } }
    var stickering by remember { mutableStateOf(false) }
    val keyboard = LocalSoftwareKeyboardController.current
    val words = remember(model.query) { Search.words(model.query.orEmpty()) }
    val hits by produceState<List<Search.Hit>?>(null, history.messages, words) {
        value = if (Search.ready(words)) withContext(Dispatchers.Default) { Search.find(history.messages, words) } else null
    }
    BackHandler(model.query != null) { model.query = null }
    BackHandler(model.query == null && (model.editing != null || model.replyTo != null)) { model.cancelExtra() }

    ChatScreen(
        ChatState(
            chat, account.myId, history, outbox.filter { it.chatId == chat.id }, connected, keys, presence[chat.peer(account.myId)?.id], typing[chat.id].orEmpty(),
            model.draft, model.replyTo, model.editing, model.upload, model.recording, model.preparing, model.watching?.takeIf { it.file.video?.round == true },
            model.query?.let { ChatSearch(it, hits, model.deepening) }, model.target, trust = peers[peerId]?.state,
        ),
        object : ChatActions {
            override fun back() = onBack()
            override fun call() { model.pauseRecording(); media.stop(); model.closeMovie(); onCall(chat) }
            override fun keys() = onKeys()
            override fun safety() { peerId?.let(onSafety) }
            override fun dismissRekey() { peerId?.let { app.launch { account.dismissRekey(it) } } }
            override fun type(value: TextFieldValue) = model.type(value)
            override fun send() = model.send()
            override fun pickPhoto() = attaching.photo()
            override fun pickFile() = attaching.file()
            override fun recordRound() {
                media.stop()
                model.closeMovie()
                val missing = listOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO).filter { ContextCompat.checkSelfPermission(context, it) != PackageManager.PERMISSION_GRANTED }
                if (missing.isEmpty()) rounding = true else camera.launch(missing.toTypedArray())
            }
            override fun record() {
                media.stop()
                if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) model.record(context)
                else microphone.launch(Manifest.permission.RECORD_AUDIO)
            }
            override fun sendRecording() = model.sendRecording()
            override fun dropRecording() = model.dropRecording()
            override fun cancelExtra() = model.cancelExtra()
            override fun menu(data: BubbleData) { menu = data }
            override fun react(message: Message, emoji: String) = model.react(message, emoji)
            override fun photos(images: List<ImageRef>, index: Int) { model.viewing = Viewing(images, index) }
            override fun video(file: FileRef) { media.stop(); model.watch(file) }
            override fun loadOlder() = model.loadOlder()
            override fun retryUpload() = model.retryUpload()
            override fun dropUpload() = model.dropUpload()
            override fun stickers() { keyboard?.hide(); stickering = true }
            override fun search(query: String?) { model.query = query }
            override fun deeper() = model.deeper()
            override fun jump(message: Message) { keyboard?.hide(); model.query = null; model.target = message.id }
            override fun arrived() { model.target = null }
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
            onSave = { attaching.save(data.payload) },
        )
    }
    Opened(model, chat.id, attaching)
    if (stickering) StickerSheet({ stickering = false; model.sendSticker(it) }) { stickering = false }
    if (rounding) RoundScreen({ model.sendRound(context.contentResolver, it) }) { rounding = false }
}

/** Лента снизу вверх: очередь отправки, затем сообщения от новых к старым; между днями — дата. */
private sealed interface Row {
    val key: String
    data class Item(val data: BubbleData) : Row { override val key get() = data.key }
    data class Note(val id: String, val text: String) : Row { override val key get() = id }
    data class Day(val date: LocalDate) : Row { override val key get() = "day-$date" }
}

private fun rows(state: ChatState): List<Row> {
    val me = state.myId
    val name = HashMap<String?, String?>().let { known -> { id: String? -> known.getOrPut(id) { state.nameOf(id) } } }
    val out = ArrayList<Row>()
    var day: LocalDate? = null
    var previous: Message? = null
    state.satellite?.note?.let { out += Row.Note("note", it) }
    for (m in state.history.messages) {
        val at = Dates.parse(m.createdAt)
        if (at != null && at.toLocalDate() != day) { day = at.toLocalDate(); out += Row.Day(day); previous = null }
        if (state.satellite != null && m.id in state.satellite.notes) { out += Row.Note(m.id, Payloads.open(m.payload).content.preview()); previous = null; continue }
        val joined = previous != null && previous.senderId == m.senderId && at != null && Dates.parse(previous.createdAt)?.let { Duration.between(it, at).toMinutes() < 5 } == true
        // Уголок-«хвост» — только у последнего из сообщений подряд.
        if (joined) (out.last() as Row.Item).let { out[out.lastIndex] = Row.Item(it.data.copy(tail = false)) }
        out += Row.Item(BubbleData(
            m.id, m.payload, m.senderId == me, m.createdAt, m, poll = state.satellite?.polls?.get(m.id), gathering = state.satellite?.gatherings?.get(m.id), replies = state.satellite?.replies?.get(m.id),
            author = if ((state.chat.type == "group" || state.satellite != null) && m.senderId != me && !joined) name(m.senderId) ?: "Удалённый аккаунт" else null,
            replyAuthor = m.replyTo?.let { name(it.senderId) }, replyPayload = m.replyTo?.payload, joined = joined, showStatus = state.chat.type != "saved" && state.satellite == null,
        ))
        previous = m
        state.satellite?.thread?.takeIf { m === state.history.messages.first() }?.let { out += Row.Note("replies", it.title); previous = null }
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
    if (state.search != null) {
        val focus = remember { FocusRequester() }
        // Вернулись к найденному: клавиатура его только закроет.
        LaunchedEffect(Unit) { if (state.search.query.isEmpty()) focus.requestFocus() }
        Box(Modifier.background(colors.background).statusBarsPadding().padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 8.dp)) {
            SearchField(state.search.query, act::search, if (state.satellite == null || state.satellite.kind == Satellite.Kind.Room) "Поиск в этом чате" else "Поиск в Спутнике", Modifier.focusRequester(focus), { act.search(null) })
        }
    } else TopBar(act::back, {
        if (state.satellite?.kind == Satellite.Kind.Room) Planet(state.chat.id, 44.dp, true)
        else if (state.satellite != null) Box(Modifier.size(40.dp).background(colors.surfaceHigh, CircleShape), Alignment.Center) { Icon(when (state.satellite.kind) { Satellite.Kind.News -> Icons.Megaphone; Satellite.Kind.Thread -> Icons.Chats; else -> Icons.Hash }, null, Modifier.size(21.dp), colors.accentText) }
        else ChatAvatar(state.chat, state.myId, 40, state.connected && state.presence?.online == true, colors.surface)
        val title = Modifier.weight(1f)
        Column(if (peer != null) title.clip(RoundedCornerShape(12.dp)).clickable(onClickLabel = "Проверка шифрования", role = Role.Button, onClick = act::safety).padding(vertical = 4.dp) else title) {
            Text(if (state.satellite?.thread != null) "Ветка" else state.chat.title(state.myId), fontSize = 17.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val live = state.typing.isNotEmpty() && state.connected
            val subtitle = when {
                !state.connected -> "соединяемся…"
                state.satellite != null -> if (state.satellite.thread != null) "в «${state.chat.title(state.myId)}»" else state.satellite.star
                live -> if (state.chat.type == "group") "${state.chat.members.firstOrNull { it.user.id in state.typing }?.user?.title ?: "Кто-то"} печатает…" else "печатает…"
                state.chat.type == "saved" -> "видите только вы"
                state.chat.type == "group" -> "участников: ${state.chat.members.size}"
                state.trust == PeerKey.State.Changed -> "ключ изменился"
                peer != null -> Dates.presence(state.presence)
                else -> ""
            }
            if (subtitle.isNotEmpty()) Text(subtitle, color = if (state.trust == PeerKey.State.Changed && state.connected && !live) colors.danger else if (live || (state.connected && state.presence?.online == true)) colors.online else colors.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }, colors.surface) {
        if (peer != null) IconAction(Icons.Phone, "Позвонить", act::call, tint = colors.muted)
        state.satellite?.thread?.followed?.let { on -> IconAction(if (on) Icons.BellOff else Icons.Bell, if (on) "Отписаться от ветки" else "Следить за веткой", { act.follow(!on) }, tint = if (on) colors.accentText else colors.muted) }
        state.satellite?.silent?.let { on -> IconAction(if (on) Icons.BellOff else Icons.Bell, "О чём уведомлять", act::notices, tint = if (on) colors.accentText else colors.muted) }
        if (state.satellite?.thread == null && state.chat.type != VISIT) IconAction(Icons.Search, "Поиск в чате", { act.search("") }, tint = colors.muted)
    }
    Column(Modifier.weight(1f).sky()) {
        if (state.trust == PeerKey.State.Rekeyed && state.search == null) Notice("Собеседник сменил ключ шифрования. Так бывает, когда человек переустановил приложение или потерял телефон.", "Подробнее", act::safety, act::dismissRekey)
        Box(Modifier.weight(1f)) {
            // Лента остаётся под найденным: закончил искать — она на том же месте.
            Feed(state, act, if (state.search == null) Modifier else Modifier.clearAndSetSemantics {})
            if (state.search != null) SearchResults(state.search, state.history.complete, { state.nameOf(it) ?: "Удалённый аккаунт" }, act::jump, act::deeper, act::everywhere)
        }
        if (state.search == null) Bottom(state, act)
    }
}

@Composable
private fun Feed(state: ChatState, act: ChatActions, modifier: Modifier) = BoxWithConstraints(modifier.fillMaxWidth()) {
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val rows = remember(state.history.messages, state.outbox, state.chat.members, state.satellite) { rows(state) }
    val bubble = minOf((maxWidth.value * 0.8f).toInt(), 480)
    val newest = rows.firstOrNull()
    // Своё сообщение показываем всегда; чужое — если человек и так у конца ленты. Отправленное меняет ключ,
    // когда приходит ответ сервера, и прокрутка начинается заново: одной очередью отправки судить нельзя.
    var seen by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(newest?.key) {
        val fresh = seen != null && seen != newest?.key
        seen = newest?.key
        if (list.firstVisibleItemIndex <= 2 || fresh && (newest as? Row.Item)?.data?.mine == true) list.animateScrollToItem(0)
    }
    var flash by remember { mutableStateOf<String?>(null) }
    suspend fun show(key: String?, scroll: suspend (Int) -> Unit) {
        val index = rows.indexOfFirst { it.key == key }
        if (index < 0) return
        scroll(index)
        // Подсветка гаснет сама: видно, какое сообщение искали.
        scope.launch { flash = key; delay(1_200); if (flash == key) flash = null }
    }
    LaunchedEffect(state.target) {
        if (state.target == null) return@LaunchedEffect
        // Не у самого края: видно и то, что было рядом.
        show(state.target) { list.scrollToItem(it, -list.layoutInfo.viewportSize.height / 3) }
        act.arrived()
    }
    LaunchedEffect(list, state.history.complete) {
        if (!state.history.complete) snapshotFlow { list.layoutInfo.run { (visibleItemsInfo.lastOrNull()?.index ?: 0) >= totalItemsCount - 10 } to list.layoutInfo.totalItemsCount }
            .distinctUntilChanged().collect { (near, _) -> if (near) act.loadOlder() }
    }
    if (rows.isEmpty()) Centered {
        when {
            state.history.loading && state.connected -> CircularProgressIndicator(Modifier.size(32.dp), colors.accent, 3.dp)
            state.satellite != null && state.history.error != null && state.connected -> Hint(state.history.error!!, center = true)
            state.history.error != null || !state.connected -> Hint("Сообщения появятся, когда будет связь", center = true)
            state.chat.type == "saved" -> Hint("Пишите сюда заметки и сохраняйте фото. Их видите только вы.", center = true)
            state.chat.isEncrypted -> Hint("Сообщений пока нет. Чат зашифрован: прочитать его можете только вы и собеседник.", center = true)
            else -> Hint("Сообщений пока нет", center = true)
        }
    }
    LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(vertical = 8.dp), reverseLayout = true) {
        items(rows, { it.key }, { if (it is Row.Item) "bubble" else "day" }) { row ->
            when (row) {
                is Row.Day -> Box(Modifier.fillMaxWidth().padding(vertical = 12.dp), Alignment.Center) {
                    Text(Dates.day(row.date), Modifier.background(colors.surfaceHigh, CircleShape).padding(horizontal = 14.dp, vertical = 5.dp), colors.muted, fontSize = 13.sp)
                }
                is Row.Note -> Box(Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 6.dp), Alignment.Center) {
                    Text(row.text, color = colors.muted, fontSize = 13.sp, lineHeight = 18.sp, textAlign = TextAlign.Center)
                }
                is Row.Item -> Bubble(
                    row.data, state.chat.id, state.myId, bubble, { act.menu(row.data) }, act::photos, act::video,
                    onReaction = { emoji -> row.data.message?.let { act.react(it, emoji) } },
                    onReplyClick = {
                        scope.launch { show(row.data.message?.replyTo?.id, list::animateScrollToItem) }
                    },
                    movie = state.round, flash = flash == row.key,
                    onThread = { row.data.message?.let(act::thread) }, onVote = { chosen -> row.data.message?.let { act.vote(it, chosen) } }, onClosePoll = { row.data.message?.let(act::closePoll) },
                    onGathering = { step -> row.data.message?.let { act.gathering(it, step) } }, onRemind = { row.data.message?.let(act::remind) },
                )
            }
        }
        if (state.history.loading && rows.isNotEmpty() && !state.history.complete) item("loading") {
            Box(Modifier.fillMaxWidth().padding(12.dp), Alignment.Center) { CircularProgressIndicator(Modifier.size(22.dp), colors.muted, 2.dp) }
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
private fun Bottom(state: ChatState, act: ChatActions) = Column(Modifier.fillMaxWidth().navigationBarsPadding()) {
    if (state.preparing) Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
        CircularProgressIndicator(Modifier.size(18.dp), colors.accent, 2.dp)
        Text("Готовим к отправке…", Modifier.padding(vertical = 10.dp), colors.muted, fontSize = 14.sp)
    }
    state.upload?.let { upload ->
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
            if (upload.error == null) {
                CircularProgressIndicator(Modifier.size(18.dp), colors.accent, 2.dp)
                Text(when (upload.what.first()) { is Outgoing.Photos -> "Отправляем фото…"; is Outgoing.Video -> "Отправляем видео…"; is Outgoing.Round -> "Отправляем кружок…"; is Outgoing.File -> "Отправляем файл…"; is Outgoing.Voice -> "Отправляем голосовое…" }, Modifier.padding(vertical = 10.dp), colors.muted, fontSize = 14.sp)
            } else {
                val failed = when (upload.what.first()) { is Outgoing.Photos -> "Фото не отправлено"; is Outgoing.Video -> "Видео не отправлено"; is Outgoing.Round -> "Кружок не отправлен"; is Outgoing.File -> "Файл не отправлен"; is Outgoing.Voice -> "Голосовое не отправлено" }
                Text("$failed: ${upload.error}", Modifier.weight(1f), colors.danger, fontSize = 14.sp)
                LinkButton("Повторить", act::retryUpload)
                IconAction(Icons.Close, "Не отправлять", act::dropUpload, tint = colors.muted)
            }
        }
    }
    when {
        state.chat.type == "news" -> return@Column
        state.satellite?.rules != null -> { RulesBar(state.satellite.rules, act::acceptRules); return@Column }
        state.satellite?.closed != null -> { Hint(state.satellite.closed, Modifier.fillMaxWidth().padding(16.dp), center = true); return@Column }
        state.chat.type == "direct" && state.chat.peer(state.myId) == null -> { Hint("Собеседник удалил аккаунт. Написать ему нельзя.", Modifier.fillMaxWidth().padding(16.dp), center = true); return@Column }
        state.chat.isEncrypted && state.keys is KeyStatus.NeedsKeys -> { Box(Modifier.padding(12.dp)) { MainButton("Открыть переписку на этом телефоне", act::keys) }; return@Column }
        // Черновик остаётся: подтвердит ключ — допишет.
        state.trust == PeerKey.State.Changed -> { Notice("Изменился ключ, который вы проверяли. Отправка остановлена, пока вы не сверите код.", "Что делать?", act::safety); return@Column }
    }
    val extra = state.editing ?: state.replyTo
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(extra?.id) { if (extra != null) { focus.requestFocus(); keyboard?.show() } }
    if (extra != null) Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 8.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        val author = when { state.editing != null -> "Изменить сообщение"; extra.senderId == state.myId -> "Ответ себе"; else -> "Ответ: ${state.chat.members.firstOrNull { it.user.id == extra.senderId }?.user?.title ?: state.chat.title(state.myId)}" }
        Quoted(author, extra.payload, colors.text, colors.accentText, Modifier.weight(1f).background(colors.surfaceHigh, RoundedCornerShape(14.dp)))
        IconAction(Icons.Close, "Отменить", act::cancelExtra, tint = colors.muted)
    }
    if (state.recording != null) { RecordingBar(state.recording, act); return@Column }
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), Arrangement.spacedBy(8.dp), Alignment.Bottom) {
        val free = !state.preparing && state.upload?.let { it.error != null } ?: true
        Row(Modifier.weight(1f).background(colors.surfaceHigh, RoundedCornerShape(28.dp)).heightIn(min = 56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.Bottom) {
            val extras = state.editing == null
            val stickers = extras && state.satellite == null
            if (extras) Box(Modifier.padding(vertical = 4.dp)) {
                var choosing by remember { mutableStateOf(false) }
                IconAction(Icons.Attach, "Прикрепить", { choosing = true }, tint = colors.muted, enabled = free)
                DropdownMenu(choosing, { choosing = false }, shape = RoundedCornerShape(20.dp), containerColor = colors.surface) {
                    DropdownMenuItem({ Text("Фото или видео", color = colors.text) }, { choosing = false; act.pickPhoto() }, leadingIcon = { Icon(Icons.Photo, null, tint = colors.accentText) })
                    if (state.satellite == null) DropdownMenuItem({ Text("Кружок", color = colors.text) }, { choosing = false; act.recordRound() }, leadingIcon = { Icon(Icons.Circle, null, tint = colors.accentText) })
                    DropdownMenuItem({ Text("Файл", color = colors.text) }, { choosing = false; act.pickFile() }, leadingIcon = { Icon(Icons.File, null, tint = colors.accentText) })
                    if (state.satellite?.pollable == true) DropdownMenuItem({ Text("Опрос", color = colors.text) }, { choosing = false; act.newPoll() }, leadingIcon = { Icon(Icons.Poll, null, tint = colors.accentText) })
                }
            }
            BasicTextField(
                state.draft, act::type, Modifier.weight(1f).focusRequester(focus),
                textStyle = LocalTextStyle.current.merge(TextStyle(colors.text, fontSize = 16.sp, lineHeight = 21.sp)), cursorBrush = SolidColor(colors.accent), maxLines = 6,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                decorationBox = { inner ->
                    Box(Modifier.heightIn(min = 56.dp).padding(start = if (extras) 4.dp else 14.dp, end = 14.dp, top = 12.dp, bottom = 12.dp), Alignment.CenterStart) {
                        if (state.draft.text.isEmpty()) Text(if (state.satellite?.thread != null) "Ответить в ветке" else "Сообщение", color = colors.muted)
                        inner()
                    }
                },
            )
            if (stickers) IconAction(Icons.Smile, "Стикеры", act::stickers, Modifier.padding(vertical = 4.dp), colors.muted)
        }
        val ready = state.draft.text.isNotBlank()
        if (!ready && state.editing == null && state.satellite == null) Round(Icons.Mic, "Записать голосовое", free, act::record)
        else Round(if (state.editing != null) Icons.Check else Icons.Send, if (state.editing != null) "Сохранить" else "Отправить", ready, act::send)
    }
}

/** Пока правила Звезды не приняты, сервер писать не даст. */
@Composable
private fun RulesBar(rules: String, onAccept: () -> Unit) = Column(Modifier.fillMaxWidth().padding(12.dp).background(colors.surface, RoundedCornerShape(24.dp)).padding(16.dp), Arrangement.spacedBy(10.dp)) {
    Text("Правила Звезды", fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
    Column(Modifier.heightIn(max = 180.dp).verticalScroll(rememberScrollState())) { MarkupText(rules, colors.text, colors.muted) }
    MainButton("Принимаю", onAccept)
}

/** Главная кнопка внизу чата. */
@Composable
private fun Round(icon: ImageVector, label: String, enabled: Boolean = true, onClick: () -> Unit) = Box(
    Modifier.size(56.dp).alpha(if (enabled) 1f else 0.45f).clip(CircleShape).background(colors.button).clickable(enabled, onClickLabel = label, role = Role.Button, onClick = onClick),
    Alignment.Center,
) { Icon(icon, label, tint = colors.buttonText) }

@Composable
private fun RecordingBar(recording: Recording, act: ChatActions) =
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
        IconAction(Icons.Delete, "Удалить запись", act::dropRecording, tint = colors.danger)
        // Точка дышит вместе с голосом: видно, что микрофон слышит.
        Box(Modifier.size(24.dp), Alignment.Center) { Box(Modifier.size((8 + 16 * kotlin.math.sqrt(recording.level)).dp).background(colors.danger, CircleShape)) }
        Text(Content.duration(recording.seconds), color = colors.text, fontSize = 17.sp)
        Text(if (recording.live) "Идёт запись" else "Запись остановлена", Modifier.weight(1f), colors.muted, fontSize = 14.sp, maxLines = 1)
        Round(Icons.Send, "Отправить голосовое", onClick = act::sendRecording)
    }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MessageMenu(
    data: BubbleData, chat: Chat, myId: String, onClose: () -> Unit, onReact: (String) -> Unit, onReply: (() -> Unit)?, onCopy: (String) -> Unit,
    onEdit: () -> Unit, onDelete: () -> Unit, onHide: () -> Unit, onRetry: () -> Unit, onDiscard: () -> Unit, onSave: () -> Unit,
    moderator: Boolean = false, onThread: (() -> Unit)? = null,
) {
    var confirm by remember { mutableStateOf(false) }
    if (confirm) {
        AlertDialog(
            onDismissRequest = onClose, title = { Text("Удалить у всех?") }, text = { Text(if (chat.type == SATELLITE) "Сообщение пропадёт у всех участников Звезды${if (data.replies != null) " вместе с веткой" else ""}. Вернуть его нельзя." else "Сообщение пропадёт и у собеседника. Вернуть его нельзя.") },
            confirmButton = { TextButton({ onDelete(); onClose() }) { Text("Удалить", color = colors.danger) } },
            dismissButton = { TextButton(onClose) { Text("Отмена", color = colors.accentText) } },
        )
        return
    }
    ModalBottomSheet(onClose, containerColor = colors.surface) {
        MenuBody(data, chat, myId, { action -> action(); onClose() }, onReact, onReply, onCopy, onEdit, { confirm = true }, onHide, onRetry, onDiscard, onSave, moderator, onThread)
    }
}

@Composable
fun MenuBody(
    data: BubbleData, chat: Chat, myId: String, run: (() -> Unit) -> Unit, onReact: (String) -> Unit, onReply: (() -> Unit)?, onCopy: (String) -> Unit,
    onEdit: () -> Unit, onDelete: () -> Unit, onHide: () -> Unit, onRetry: () -> Unit, onDiscard: () -> Unit, onSave: () -> Unit = {}, moderator: Boolean = false,
    onThread: (() -> Unit)? = null,
) = Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(bottom = 8.dp)) {
    val content = remember(data.payload) { Payloads.open(data.payload).content }
    val text = when (content) { is Content.Text -> if (data.poll != null || data.gathering != null) null else content.text; is Content.Photos -> content.caption.takeIf { it.isNotBlank() }; else -> null }
    val message = data.message
    if (message == null) {
        if (data.error != null) MenuItem(Icons.Send, "Отправить ещё раз") { run(onRetry) }
        if (text != null) MenuItem(Icons.Copy, "Скопировать текст") { run { onCopy(text) } }
        MenuItem(Icons.Delete, "Не отправлять", danger = true) { run(onDiscard) }
        return@Column
    }
    val readable = content != Content.Locked
    val writable = chat.type != "news" && chat.type != VISIT
    if (readable && writable) {
        val chosen = message.reactions.filter { it.userId == myId }.map { it.payload }
        // Своя реакция из дальних рядов видна сразу: иначе её не снять, не зная, где она.
        var all by remember { mutableStateOf(REACTIONS.drop(REACTIONS_SHORT).any { it in chosen }) }
        Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 8.dp)) {
            (if (all) REACTIONS else REACTIONS.take(REACTIONS_SHORT)).chunked(REACTIONS_SHORT + 1).forEach { line ->
                Row(Modifier.fillMaxWidth()) {
                    line.forEach { emoji ->
                        ReactionPlace(emoji in chosen, { run { onReact(emoji) } }) { ReactionIcon(emoji, 26.dp) }
                    }
                    if (!all) ReactionPlace(false, { all = true }) { Icon(Icons.Down, "Все реакции", Modifier.size(22.dp), colors.muted) }
                }
            }
        }
    }
    if (readable && writable && onReply != null) MenuItem(Icons.Reply, "Ответить") { run(onReply) }
    if (onThread != null) MenuItem(Icons.Chats, "Ответить в ветке") { run(onThread) }
    if (text != null) MenuItem(Icons.Copy, "Скопировать текст") { run { onCopy(text) } }
    if (content is Content.File) MenuItem(Icons.Save, "Сохранить") { run(onSave) }
    if (data.mine && content is Content.Text && data.poll == null && data.gathering == null && chat.type != "support" && chat.type != VISIT) MenuItem(Icons.Edit, "Изменить") { run(onEdit) }
    if (writable && chat.type != SATELLITE) MenuItem(Icons.Hide, "Удалить у себя") { run(onHide) }
    val deletable = (data.mine || moderator) && writable && chat.type != "saved"
    if (deletable) Box(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 8.dp).height(1.dp).background(colors.line))
    if (deletable) MenuItem(Icons.Delete, "Удалить у всех", danger = true, onClick = onDelete)
}

@Composable
private fun RowScope.ReactionPlace(chosen: Boolean, onClick: () -> Unit, icon: @Composable () -> Unit) =
    Box(Modifier.weight(1f).heightIn(min = 48.dp).clickable(remember { MutableInteractionSource() }, null, role = Role.Button, onClick = onClick), Alignment.Center) {
        Box(Modifier.size(42.dp).background(if (chosen) colors.selected else colors.surfaceHigh, CircleShape), Alignment.Center) { icon() }
    }

@Composable
private fun MenuItem(icon: ImageVector, text: String, danger: Boolean = false, onClick: () -> Unit) =
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).heightIn(min = 52.dp).padding(horizontal = 24.dp), Arrangement.spacedBy(18.dp), Alignment.CenterVertically) {
        Icon(icon, null, Modifier.size(23.dp), if (danger) colors.danger else colors.accentText)
        Text(text, color = if (danger) colors.danger else colors.text, fontWeight = FontWeight.Medium)
    }
