package ru.quazarmsg.next.ui

import android.content.ClipData
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.ChatMember
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.FileRef
import ru.quazarmsg.core.chat.History
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.StarFeed

/** Чем Спутник отличается от чата. */
data class Satellite(
    val star: String,
    val kind: Kind = Kind.Talk,
    /** Почему здесь нельзя писать; null — можно. */
    val closed: String? = null,
    /** Правила Звезды, которые ещё не приняты. */
    val rules: String? = null,
    /** Может удалять чужие сообщения. */
    val moderator: Boolean = false,
    /** Служебные строки: «Вера теперь в Звезде». */
    val notes: Set<String> = emptySet(),
) {
    enum class Kind { Talk, News, Room }
}

/** Спутник для общего экрана чата: лента, цитаты, меню и строка ввода у них одни. */
fun satelliteState(star: Star, channel: Channel, feed: StarFeed, me: User): ChatState {
    // Кто ушёл из Звезды или пишет из другой, в списке участников нет: имя берём из самих сообщений.
    val people = LinkedHashMap<String, User>()
    for (m in feed.messages) { m.replyTo?.sender?.let { people[it.id] = it }; m.botName?.let { people["bot:$it"] = User("bot:$it", it) }; m.sender?.let { people[it.id] = it } }
    for (m in star.members) people[m.user.id] = m.user
    val admin = star.isAdmin && channel.sharedFrom == null
    return ChatState(
        Chat(channel.id, SATELLITE, channel.name, "", members = people.values.map { ChatMember(it) }), me.id,
        History(feed.messages.map { it.asMessage() }, feed.complete, feed.loading, feed.error),
        satellite = Satellite(
            star.name, when { channel.isRoom -> Satellite.Kind.Room; channel.announcement -> Satellite.Kind.News; else -> Satellite.Kind.Talk },
            if (channel.announcement && !admin) "Здесь пишут только владелец и админы" else null, star.rules?.takeIf { !star.rulesAccepted },
            "delete_messages" in star.permissions && channel.sharedFrom == null, feed.messages.filter { it.kind == "system" }.mapTo(HashSet()) { it.id },
        ),
    )
}

const val SATELLITE = "satellite"

@Composable
fun SatelliteRoute(account: Account, starId: String, channelId: String, app: CoroutineScope, onBack: () -> Unit) {
    val stars = account.stars
    val all by stars.stars.collectAsStateWithLifecycle()
    LifecycleStartEffect(channelId) {
        val opening = app.launch(start = CoroutineStart.UNDISPATCHED) { stars.setActive(starId, channelId) }
        onStopOrDispose { opening.cancel(); stars.leave(channelId) }
    }
    val list by stars.list.collectAsStateWithLifecycle()
    val star = all[starId]
    val channel = star?.channels?.firstOrNull { it.id == channelId }
    if (star == null || channel == null) {
        // Спутник удалили, этаж закрыли или из Звезды убрали.
        if (star != null || list?.none { it.id == starId } == true) LaunchedEffect(Unit) { onBack() }
        return
    }
    val feed by remember(channelId) { stars.feed(channelId) }.collectAsStateWithLifecycle()
    val pending by stars.pending.collectAsStateWithLifecycle()
    val connected by account.connected.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val media = LocalMedia.current
    var draft by rememberSaveable(stateSaver = TextFieldValue.Saver) { mutableStateOf(TextFieldValue()) }
    var reply by remember { mutableStateOf<Message?>(null) }
    var editing by remember { mutableStateOf<Message?>(null) }
    var menu by remember { mutableStateOf<BubbleData?>(null) }
    var saving by rememberSaveable { mutableStateOf<String?>(null) }
    val saver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { target ->
        val file = saving?.let { Payloads.open(it).content as? Content.File }
        saving = null
        if (target != null && file != null) media.save(channelId, file.ref, target)
    }
    val state = remember(star, channel, feed) { satelliteState(star, channel, feed, account.user) }
        .copy(outbox = pending.filter { it.chatId == channelId }.map { it.copy(text = Payloads.encodeText(it.text)) }, connected = connected, draft = draft, replyTo = reply, editing = editing)
    fun work(block: suspend () -> Unit) {
        app.launch { try { block() } catch (e: ApiException) { withContext(Dispatchers.Main) { Toast.makeText(context.applicationContext, e.message, Toast.LENGTH_LONG).show() } } }
    }
    fun original(message: Message) = feed.messages.firstOrNull { it.id == message.id }
    fun cancel() { if (editing != null) draft = TextFieldValue(); reply = null; editing = null }
    BackHandler(reply != null || editing != null) { cancel() }

    ChatScreen(state, object : ChatActions {
        override fun back() = onBack()
        override fun type(value: TextFieldValue) { draft = value }
        override fun send() {
            val text = draft.text
            val (to, changed) = reply to editing?.let(::original)
            draft = TextFieldValue(); reply = null; editing = null
            work { if (changed != null) stars.edit(changed, text) else stars.send(starId, channelId, text, to) }
        }
        override fun cancelExtra() = cancel()
        override fun menu(data: BubbleData) { menu = data }
        override fun react(message: Message, emoji: String) { original(message)?.let { work { stars.react(it, emoji) } } }
        override fun video(file: FileRef) = media.open(channelId, file)
        override fun loadOlder() { app.launch { stars.loadOlder(starId, channelId) } }
        override fun acceptRules() = work { stars.acceptRules(starId) }
    })

    val sent = menu?.let { open -> open.message == null && pending.none { it.clientId == open.key } } == true
    LaunchedEffect(sent) { if (sent) menu = null }
    menu?.takeUnless { sent }?.let { data ->
        MessageMenu(
            data, state.chat, account.myId, onClose = { menu = null },
            onReact = { emoji -> data.message?.let(::original)?.let { work { stars.react(it, emoji) } } },
            onReply = { cancel(); reply = data.message },
            onCopy = { text -> scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Сообщение Quazar", text))) } },
            onEdit = { data.message?.let(::original)?.let { reply = null; editing = data.message; draft = TextFieldValue(it.text, TextRange(it.text.length)) } },
            onDelete = { data.message?.let(::original)?.let { work { stars.delete(it) } } },
            onHide = {},
            onRetry = { work { stars.retry(starId, data.key) } },
            onDiscard = { stars.discard(data.key) },
            onSave = { (Payloads.open(data.payload).content as? Content.File)?.let { saving = data.payload; saver.launch(it.ref.name) } },
            moderator = state.satellite!!.moderator,
        )
    }
}
