package ru.quazarmsg.next.ui

import android.content.ClipData
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.focusTarget
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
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
    val polls: Map<String, PollView> = emptyMap(),
    val replies: Map<String, Replies> = emptyMap(),
    /** Открыта не вся лента, а ветка. */
    val thread: ThreadView? = null,
    /** Можно спросить всех. */
    val pollable: Boolean = false,
) {
    enum class Kind { Talk, News, Room, Thread }
}

/** title — строка под корнем: «3 ответа»; followed — слежу ли; null — пока не знаем. */
data class ThreadView(val title: String, val followed: Boolean?)

/** Спутник или ветка для общего экрана чата: лента, цитаты, меню и строка ввода у них одни. */
fun satelliteState(star: Star, channel: Channel, feed: StarFeed, me: User, thread: Boolean = false): ChatState {
    // Кто ушёл из Звезды или пишет из другой, в списке участников нет: имя берём из самих сообщений.
    val people = LinkedHashMap<String, User>()
    for (m in feed.messages) { m.replyTo?.sender?.let { people[it.id] = it }; m.botName?.let { people["bot:$it"] = User("bot:$it", it) }; m.sender?.let { people[it.id] = it } }
    for (m in star.members) people[m.user.id] = m.user
    val admin = star.isAdmin && channel.sharedFrom == null
    return ChatState(
        Chat(channel.id, SATELLITE, channel.name, "", members = people.values.map { ChatMember(it) }), me.id,
        History(feed.messages.map { it.asMessage() }, feed.complete, feed.loading, feed.error),
        satellite = Satellite(
            star.name, when { thread -> Satellite.Kind.Thread; channel.isRoom -> Satellite.Kind.Room; channel.announcement -> Satellite.Kind.News; else -> Satellite.Kind.Talk },
            if (channel.announcement && !admin && !thread) "Здесь пишут только владелец и админы" else null, star.rules?.takeIf { !star.rulesAccepted },
            "delete_messages" in star.permissions && channel.sharedFrom == null, feed.messages.filter { it.kind == "system" }.mapTo(HashSet()) { it.id },
            feed.messages.mapNotNull { m -> m.poll?.let { m.id to PollView(it, it.options.map { o -> o.voters.map { id -> people[id]?.title ?: "Бывший участник" } }, !it.closed && (it.createdBy == me.id || star.isStaff)) } }.toMap(),
            if (thread) emptyMap() else feed.messages.filter { it.threadCount > 0 }.associate { it.id to Replies(it.threadCount, it.threadUnread) },
            if (thread) ThreadView((feed.messages.size - 1).let { if (feed.loading && it <= 0) "Загружаем ответы…" else if (it <= 0) "Ответов пока нет. Начните обсуждение" else replies(it) }, feed.followed) else null,
            pollable = !thread && channel.sharedFrom == null,
        ),
    )
}

const val SATELLITE = "satellite"

@Composable
fun SatelliteRoute(account: Account, starId: String, channelId: String, root: String?, model: ChatModel, app: CoroutineScope, onBack: () -> Unit, onThread: (String) -> Unit) {
    val stars = account.stars
    val talk = remember(model) { StarTalk(account, starId, channelId, root) }
    val all by stars.stars.collectAsStateWithLifecycle()
    LifecycleStartEffect(channelId, root) {
        val opening = app.launch(start = CoroutineStart.UNDISPATCHED) { if (root == null) stars.setActive(starId, channelId) else stars.openThread(starId, channelId, root) }
        onStopOrDispose { opening.cancel(); if (root == null) stars.leave(channelId) else stars.leaveThread(root) }
    }
    val list by stars.list.collectAsStateWithLifecycle()
    val feed by remember(channelId, root) { if (root == null) stars.feed(channelId) else stars.thread(root) }.collectAsStateWithLifecycle()
    val star = all[starId]
    val channel = star?.channels?.firstOrNull { it.id == channelId }
    // Спутник удалили, этаж закрыли, из Звезды убрали или у ветки больше нет корня.
    val gone = if (star == null) list?.none { it.id == starId } == true else channel == null || root != null && feed.messages.isEmpty() && !feed.loading && feed.error == null
    LaunchedEffect(gone) { if (gone) onBack() }
    if (star == null || channel == null || gone) return
    val pending by stars.pending.collectAsStateWithLifecycle()
    val connected by account.connected.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val media = LocalMedia.current
    val attaching = rememberAttaching(model, channelId)
    var menu by remember { mutableStateOf<BubbleData?>(null) }
    var asking by rememberSaveable { mutableStateOf(false) }
    var publishing by remember { mutableStateOf(false) }
    LaunchedEffect(model) { model.problems.collect { Toast.makeText(context, it, Toast.LENGTH_LONG).show() } }
    val state = remember(star, channel, feed) { satelliteState(star, channel, feed, account.user, root != null) }.copy(
        outbox = pending.filter { it.chatId == (root ?: channelId) }.map { it.copy(text = Payloads.encodeText(it.text)) }, connected = connected,
        draft = model.draft, replyTo = model.replyTo, editing = model.editing, upload = model.upload, preparing = model.preparing,
    )
    BackHandler(model.replyTo != null || model.editing != null) { model.cancelExtra() }

    // Android 8 отдаёт фокус исчезнувшего поля первому же полю на экране, то есть строке сообщения, и клавиатура
    // закрывает опубликованный опрос. Поэтому, уходя, забираем фокус сюда.
    val aside = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    Box(Modifier.focusRequester(aside).focusTarget())
    fun asked() { asking = false; aside.requestFocus(); keyboard?.hide() }
    if (asking) return PollScreen(publishing, { poll ->
        publishing = true
        model.attempt {
            try { stars.createPoll(starId, channelId, poll.question, poll.options, poll.multiple, poll.anonymous, poll.minutes); asked() } finally { publishing = false }
        }
    }, ::asked)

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
        override fun react(message: Message, emoji: String) = model.react(message, emoji)
        override fun photos(images: List<ImageRef>, index: Int) { model.viewing = Viewing(images, index) }
        override fun video(file: FileRef) { media.stop(); model.watch(file) }
        override fun loadOlder() = model.loadOlder()
        override fun acceptRules() = model.attempt { stars.acceptRules(starId) }
        override fun thread(message: Message) = onThread(message.id)
        override fun follow(on: Boolean) = model.attempt { stars.follow(starId, channelId, root ?: return@attempt, on) }
        override fun newPoll() { asking = true }
        override fun vote(message: Message, options: List<Int>) = model.attempt { talk.original(message)?.let { stars.vote(it, options) } }
        override fun closePoll(message: Message) = model.attempt { talk.original(message)?.let { stars.closePoll(it) } }
    })

    val sent = menu?.let { open -> open.message == null && pending.none { it.clientId == open.key } } == true
    LaunchedEffect(sent) { if (sent) menu = null }
    menu?.takeUnless { sent }?.let { data ->
        MessageMenu(
            data, state.chat, account.myId, onClose = { menu = null },
            onReact = { emoji -> data.message?.let { model.react(it, emoji) } },
            // В ветке цитат нет: всё и так об одном.
            onReply = if (root == null) { { data.message?.let(model::reply) } } else null,
            onCopy = { text -> scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Сообщение Quazar", text))) } },
            onEdit = { data.message?.let(model::edit) },
            onDelete = { data.message?.let(model::delete) },
            onHide = {},
            onRetry = { model.retry(data.key) },
            onDiscard = { model.discard(data.key) },
            onSave = { attaching.save(data.payload) },
            moderator = state.satellite!!.moderator,
            onThread = data.message?.takeIf { root == null }?.let { { onThread(it.id) } },
        )
    }
    Opened(model, channelId, attaching)
}
