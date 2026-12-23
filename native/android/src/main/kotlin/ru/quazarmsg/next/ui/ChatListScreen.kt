package ru.quazarmsg.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.Presence
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.KeyStatus
import ru.quazarmsg.core.chat.OutboxItem
import ru.quazarmsg.core.chat.Payloads

data class ChatListState(
    val me: User, val chats: List<Chat>, val loaded: Boolean, val connected: Boolean, val keys: KeyStatus,
    val presence: Map<String, Presence> = emptyMap(), val typing: Map<String, Set<String>> = emptyMap(), val outbox: List<OutboxItem> = emptyList(),
    /** Приложение в прошлый раз закрылось с ошибкой. */
    val crashed: Boolean = false,
)

interface ChatListActions {
    fun open(chat: Chat)
    fun newChat()
    fun settings()
    fun keys()
    fun report()
    fun dismissReport()
}

@Composable
fun ChatListRoute(account: Account, crashed: Boolean, act: ChatListActions) {
    val chats by account.chats.collectAsStateWithLifecycle()
    val loaded by account.chatsLoaded.collectAsStateWithLifecycle()
    val connected by account.connected.collectAsStateWithLifecycle()
    val keys by account.keys.collectAsStateWithLifecycle()
    val presence by account.presence.collectAsStateWithLifecycle()
    val typing by account.typing.collectAsStateWithLifecycle()
    val outbox by account.outbox.collectAsStateWithLifecycle()
    ChatListScreen(ChatListState(account.user, chats, loaded, connected, keys, presence, typing, outbox, crashed), act)
}

@Composable
fun ChatListScreen(state: ChatListState, act: ChatListActions) = Box(Modifier.fillMaxSize()) {
    Column(Modifier.fillMaxSize()) {
        TopBar(null, { QuazarMark(34.dp); Title(if (state.connected) "Чаты" else "Соединяемся…") }) {
            Box(Modifier.size(52.dp).clickable(onClickLabel = "Настройки", onClick = act::settings).semantics { contentDescription = "Настройки" }, Alignment.Center) {
                Avatar(state.me.title, state.me.id, state.me.avatarUrl, 36.dp)
            }
        }
        if (state.crashed) Notice("В прошлый раз приложение закрылось с ошибкой. В отчёте нет сообщений и номеров.", "Отправить отчёт", act::report, act::dismissReport)
        when (state.keys) {
            is KeyStatus.NeedsKeys -> Notice("Личные сообщения на этом телефоне пока не читаются.", "Открыть переписку", act::keys)
            is KeyStatus.Failed -> Notice("Не получилось проверить ключи переписки.", "Подробнее", act::keys)
            else -> {}
        }
        when {
            state.chats.isNotEmpty() -> LazyColumn(Modifier.fillMaxSize(), contentPadding = WindowInsets.navigationBars.asPaddingValues().plus(88)) {
                items(state.chats, { it.id }, { "chat" }) { chat -> ChatRow(chat, state, { act.open(chat) }) }
            }
            state.loaded -> Centered {
                QuazarMark(64.dp)
                Text("Чатов пока нет", fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
                Hint("Найдите человека по имени или никнейму и напишите первым.", center = true)
                MainButton("Начать чат", act::newChat, Modifier.widthIn(max = 280.dp))
            }
            else -> Centered {
                CircularProgressIndicator(Modifier.size(32.dp), colors.accent, 3.dp)
                if (!state.connected) Hint("Ждём связи с сервером Quazar", center = true)
            }
        }
    }
    if (state.chats.isNotEmpty()) Box(
        Modifier.align(Alignment.BottomEnd).padding(WindowInsets.navigationBars.asPaddingValues()).padding(20.dp).size(58.dp)
            .background(colors.button, CircleShape).clickable(onClickLabel = "Новый чат", onClick = act::newChat),
        Alignment.Center,
    ) { Icon(Icons.Compose, "Новый чат", tint = colors.buttonText) }
}

private fun PaddingValues.plus(bottom: Int) = PaddingValues(bottom = calculateBottomPadding() + bottom.dp)

@Composable
private fun ChatRow(chat: Chat, state: ChatListState, onClick: () -> Unit) {
    val title = chat.title(state.me.id)
    val peer = chat.peer(state.me.id)
    val pending = state.outbox.lastOrNull { it.chatId == chat.id }
    val last = chat.lastMessage
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 10.dp),
        Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
    ) {
        ChatAvatar(chat, state.me.id, 52, state.connected && state.presence[peer?.id]?.online == true)
        Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(title, Modifier.weight(1f), fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (pending != null) Icon(if (pending.error == null) Icons.Clock else Icons.Close, if (pending.error == null) "Ждёт отправки" else "Не отправлено", Modifier.size(15.dp), if (pending.error == null) colors.dim else colors.danger)
                else if (last != null && last.senderId == state.me.id && chat.type != "saved") StatusMark(last.status, colors.accentText)
                val time = pending?.createdAt ?: last?.createdAt
                if (time != null) Text(Dates.brief(time), color = colors.dim, fontSize = 12.sp)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                val typing = state.connected && !state.typing[chat.id].isNullOrEmpty()
                val preview = remember(chat, pending) { preview(chat, state.me.id, pending) }
                Text(
                    if (typing) "печатает…" else preview, Modifier.weight(1f), if (typing) colors.online else colors.muted,
                    fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
                if (chat.unreadCount > 0) Box(Modifier.heightIn(min = 22.dp).widthIn(min = 22.dp).background(colors.button, CircleShape).padding(horizontal = 7.dp), Alignment.Center) {
                    Text(if (chat.unreadCount > 999) "999+" else chat.unreadCount.toString(), color = colors.buttonText, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

private fun preview(chat: Chat, myId: String, pending: OutboxItem?): String {
    if (pending != null) return "Вы: ${Payloads.open(pending.text).content.preview()}"
    val last = chat.lastMessage ?: return "Сообщений пока нет"
    val text = Payloads.open(last.payload).content.preview()
    return when {
        chat.type == "saved" -> text
        last.senderId == myId -> "Вы: $text"
        chat.type == "group" -> chat.members.firstOrNull { it.user.id == last.senderId }?.let { "${it.user.title}: $text" } ?: text
        else -> text
    }
}

@Composable
fun ChatAvatar(chat: Chat, myId: String, size: Int, online: Boolean = false) {
    val peer = chat.peer(myId)
    Avatar(chat.title(myId), peer?.id ?: chat.id, peer?.avatarUrl, size.dp, icon = if (chat.type == "saved") Icons.Notes else null, online = online)
}

@Composable
fun StatusMark(status: String, readColor: Color) = when (status) {
    Message.READ -> Icon(Icons.Read, "Прочитано", Modifier.size(17.dp), readColor)
    Message.DELIVERED -> Icon(Icons.Read, "Доставлено", Modifier.size(17.dp), colors.dim)
    else -> Icon(Icons.Sent, "Отправлено", Modifier.size(17.dp), colors.dim)
}

/** Поиск человека и «Записная книжка». */
@Composable
fun NewChatRoute(account: Account, onBack: () -> Unit, onOpen: (Chat) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    var people by remember { mutableStateOf<List<User>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var opening by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(query) {
        error = null
        if (query.trim().length < 2) { people = null; return@LaunchedEffect }
        delay(300)
        try { people = account.search(query) } catch (e: CancellationException) { throw e } catch (e: Exception) { error = e.message }
    }
    fun open(find: suspend () -> Chat) {
        if (opening) return
        opening = true
        scope.launch {
            try { onOpen(find()) } catch (e: CancellationException) { throw e } catch (e: Exception) { error = e.message } finally { opening = false }
        }
    }
    NewChatScreen(query, { query = it }, people, error, onBack, { open { account.openDirect(it.id) } }, { open { account.openSaved() } })
}

@Composable
fun NewChatScreen(query: String, onQuery: (String) -> Unit, people: List<User>?, error: String?, onBack: () -> Unit, onPerson: (User) -> Unit, onSaved: () -> Unit) =
    Column(Modifier.fillMaxSize().imePadding()) {
        val focus = remember { FocusRequester() }
        LaunchedEffect(Unit) { focus.requestFocus() }
        TopBar(onBack, { Title("Новый чат") })
        Field(query, onQuery, "Имя, никнейм или номер", Modifier.padding(horizontal = 16.dp).focusRequester(focus), error = error, keyboard = KeyboardOptions(imeAction = ImeAction.Search))
        LazyColumn(Modifier.fillMaxSize(), contentPadding = WindowInsets.navigationBars.asPaddingValues()) {
            if (people == null) item {
                PersonRow("Записная книжка", "Заметки и файлы для себя", onSaved) { Avatar("Записная книжка", "saved", null, 46.dp, icon = Icons.Notes) }
                Hint("Введите хотя бы две буквы, чтобы найти человека.", Modifier.padding(horizontal = 16.dp, vertical = 12.dp))
            } else if (people.isEmpty()) item { Hint("Никого не нашли. Проверьте имя или попросите никнейм.", Modifier.padding(16.dp)) }
            else items(people, { it.id }) { user -> PersonRow(user.title, "@${user.username}", { onPerson(user) }) { Avatar(user.title, user.id, user.avatarUrl, 46.dp) } }
        }
    }

@Composable
private fun PersonRow(title: String, subtitle: String, onClick: () -> Unit, avatar: @Composable () -> Unit) =
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 10.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
        avatar()
        Column {
            Text(title, fontSize = 16.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(subtitle, color = colors.muted, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
