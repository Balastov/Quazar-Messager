package ru.quazarmsg.next.ui

import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.Contact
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
    /** null — не ищем. */
    val query: String? = null, val filter: ChatFilter = ChatFilter.All, val found: Found = Found(),
) {
    val unread: Int get() = chats.sumOf { it.unreadCount }
}

interface ChatListActions {
    fun open(chat: Chat)
    fun openPerson(user: User)
    fun newChat()
    fun tab(tab: Tab)
    fun keys()
    fun report()
    fun dismissReport()
}

enum class ChatFilter(val title: String, val empty: String, val match: (Chat) -> Boolean) {
    All("Все", "", { true }),
    Unread("Непрочитанные", "Всё прочитано", { it.unreadCount > 0 }),
    Direct("Личные", "Личных чатов пока нет", { it.type == "direct" }),
    Groups("Группы", "Групп пока нет", { it.type == "group" }),
}

@Composable
fun ChatListRoute(account: Account, crashed: Boolean, act: ChatListActions, live: @Composable () -> Unit = {}) {
    val chats by account.chats.collectAsStateWithLifecycle()
    val loaded by account.chatsLoaded.collectAsStateWithLifecycle()
    val connected by account.connected.collectAsStateWithLifecycle()
    val keys by account.keys.collectAsStateWithLifecycle()
    val presence by account.presence.collectAsStateWithLifecycle()
    val typing by account.typing.collectAsStateWithLifecycle()
    val outbox by account.outbox.collectAsStateWithLifecycle()
    var query by rememberSaveable { mutableStateOf<String?>(null) }
    var filter by rememberSaveable { mutableStateOf(ChatFilter.All) }
    val found = search(account, query.orEmpty())
    BackHandler(query != null) { query = null }
    val leaving = object : ChatListActions by act {
        override fun open(chat: Chat) { query = null; act.open(chat) }
        override fun openPerson(user: User) { query = null; act.openPerson(user) }
        override fun newChat() { query = null; act.newChat() }
        override fun tab(tab: Tab) { query = null; act.tab(tab) }
    }
    ChatListScreen(ChatListState(account.user, chats, loaded, connected, keys, presence, typing, outbox, crashed, query, filter, found), leaving, { query = it }, { filter = it }, live)
}

/** Итог поиска людей на сервере; people — null, пока искать нечего или ответа ещё нет. */
data class Found(val people: List<User>? = null, val error: String? = null)

@Composable
private fun search(account: Account, query: String): Found {
    var found by remember { mutableStateOf(Found()) }
    LaunchedEffect(query) {
        if (query.trim().length < 2) { found = Found(); return@LaunchedEffect }
        found = found.copy(error = null)
        delay(300)
        found = try { Found(account.search(query)) } catch (e: CancellationException) { throw e } catch (e: Exception) { Found(error = e.message) }
    }
    return found
}

@Composable
fun ChatListScreen(state: ChatListState, act: ChatListActions, onQuery: (String?) -> Unit, onFilter: (ChatFilter) -> Unit, live: @Composable () -> Unit = {}) = Column(Modifier.fillMaxSize()) {
    Box(Modifier.weight(1f)) {
        Column(Modifier.fillMaxSize().statusBarsPadding()) {
            val place = Modifier.padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 12.dp)
            val placeholder = if (state.connected) "Поиск в Quazar" else "Соединяемся…"
            // Поле появляется по нажатию. Android 8 сам отдаёт фокус первому полю на экране, и после
            // каждого закрытого чата здесь открывалась бы клавиатура.
            if (state.query == null) Row(
                place.fillMaxWidth().clip(RoundedCornerShape(28.dp)).background(colors.surfaceHigh).clickable(role = Role.Button) { onQuery("") }.heightIn(min = 56.dp).padding(horizontal = 16.dp),
                Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
            ) {
                QuazarMark(28.dp)
                Text(placeholder, color = colors.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            } else {
                val focus = remember { FocusRequester() }
                LaunchedEffect(Unit) { focus.requestFocus() }
                SearchField(state.query, onQuery, placeholder, place.focusRequester(focus), { onQuery(null) }) { QuazarMark(28.dp) }
            }
            if (state.query.isNullOrBlank()) Chats(state, act, onFilter, live) else Results(state, act)
        }
        if (state.query.isNullOrBlank()) Row(
            Modifier.align(Alignment.BottomEnd).padding(16.dp).shadow(8.dp, RoundedCornerShape(18.dp)).background(colors.button).clickable(role = Role.Button, onClick = act::newChat)
                .heightIn(min = 56.dp).padding(start = 16.dp, end = 20.dp),
            Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
        ) {
            Icon(Icons.Edit, null, tint = colors.buttonText)
            Text("Написать", color = colors.buttonText, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
        }
    }
    BottomMenu(Tab.Chats, state.unread, act::tab)
}

@Composable
private fun Chats(state: ChatListState, act: ChatListActions, onFilter: (ChatFilter) -> Unit, live: @Composable () -> Unit) {
    if (state.crashed) Notice("В прошлый раз приложение закрылось с ошибкой. В отчёте нет сообщений и номеров.", "Отправить отчёт", act::report, act::dismissReport)
    when (state.keys) {
        is KeyStatus.NeedsKeys -> Notice("Личные сообщения на этом телефоне пока не читаются.", "Открыть переписку", act::keys)
        is KeyStatus.Failed -> Notice("Не получилось проверить ключи переписки.", "Подробнее", act::keys)
        else -> {}
    }
    live()
    when {
        state.chats.isNotEmpty() -> {
            Row(Modifier.horizontalScroll(rememberScrollState()).selectableGroup().padding(horizontal = 16.dp), Arrangement.spacedBy(8.dp)) {
                ChatFilter.entries.forEach { Chip(it.title, it == state.filter) { onFilter(it) } }
            }
            val shown = state.chats.filter(state.filter.match)
            if (shown.isEmpty()) Centered { Hint(state.filter.empty, center = true) }
            else key(state.filter) {
                val list = rememberLazyListState()
                Box(Modifier.fillMaxSize()) {
                    LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(top = 4.dp, bottom = 88.dp)) {
                        items(shown, { it.id }, { "chat" }) { chat -> ChatRow(chat, state, { act.open(chat) }) }
                    }
                    TopFade(list::scrolled)
                }
            }
        }
        state.loaded -> Centered {
            QuazarMark(64.dp)
            Text("Чатов пока нет", fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
            Hint("Найдите человека по имени или никнейму и напишите первым.", center = true)
        }
        else -> Centered {
            CircularProgressIndicator(Modifier.size(32.dp), colors.accent, 3.dp)
            if (!state.connected) Hint("Ждём связи с сервером Quazar", center = true)
        }
    }
}

/** Поиск: свои чаты — сразу и без связи, остальные люди — с сервера. */
@Composable
private fun Results(state: ChatListState, act: ChatListActions) {
    val query = state.query.orEmpty().trim()
    val chats = state.chats.filter { chat ->
        chat.title(state.me.id).contains(query, ignoreCase = true) || chat.peer(state.me.id)?.username?.contains(query.removePrefix("@"), ignoreCase = true) == true
    }
    val known = chats.mapNotNull { it.peer(state.me.id)?.id }.toSet()
    val people = state.found.people?.filter { it.id !in known }
    LazyColumn(Modifier.fillMaxSize().imePadding(), contentPadding = PaddingValues(bottom = 16.dp)) {
        if (chats.isNotEmpty()) {
            item("chats") { Subtitle("Чаты", Modifier.padding(top = 0.dp)) }
            items(chats, { it.id }, { "chat" }) { chat -> ChatRow(chat, state, { act.open(chat) }) }
        }
        if (!people.isNullOrEmpty()) {
            item("people") { Subtitle("Люди") }
            items(people, { "person-${it.id}" }, { "person" }) { PersonRow(it, "@${it.username}") { act.openPerson(it) } }
        }
        item("rest") {
            val rest = when {
                state.found.error != null -> state.found.error
                query.length < 2 -> "Введите ещё букву, чтобы найти новых людей."
                people == null -> "Ищем людей…"
                people.isEmpty() && chats.isEmpty() -> "Никого не нашли. Проверьте имя или попросите никнейм."
                else -> null
            }
            if (rest != null) Hint(rest, Modifier.padding(16.dp))
        }
    }
}

@Composable
fun Chip(text: String, chosen: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(if (chosen) 18.dp else 10.dp)
    Box(Modifier.heightIn(min = 48.dp).selectable(chosen, remember { MutableInteractionSource() }, null, role = Role.RadioButton, onClick = onClick), Alignment.Center) {
        Text(
            text, Modifier.background(if (chosen) colors.selected else Color.Transparent, shape).border(1.dp, if (chosen) Color.Transparent else colors.line, shape).padding(horizontal = 14.dp, vertical = 8.dp),
            if (chosen) colors.onSelected else colors.muted, fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium, maxLines = 1,
        )
    }
}

@Composable
private fun ChatRow(chat: Chat, state: ChatListState, onClick: () -> Unit) {
    val title = chat.title(state.me.id)
    val peer = chat.peer(state.me.id)
    val pending = state.outbox.lastOrNull { it.chatId == chat.id }
    val last = chat.lastMessage
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).heightIn(min = 72.dp).padding(horizontal = 16.dp, vertical = 8.dp),
        Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
    ) {
        ChatAvatar(chat, state.me.id, 52, state.connected && state.presence[peer?.id]?.online == true)
        Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(title, Modifier.weight(1f), fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (pending != null) Icon(if (pending.error == null) Icons.Clock else Icons.Close, if (pending.error == null) "Ждёт отправки" else "Не отправлено", Modifier.size(15.dp), if (pending.error == null) colors.muted else colors.danger)
                else if (last != null && last.senderId == state.me.id && chat.type != "saved") StatusMark(last.status, colors.readTick)
                val time = pending?.createdAt ?: last?.createdAt
                if (time != null) Text(Dates.brief(time), color = if (chat.unreadCount > 0) colors.online else colors.muted, fontSize = 12.sp)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                val typing = state.connected && !state.typing[chat.id].isNullOrEmpty()
                val preview = remember(chat, pending) { preview(chat, state.me.id, pending) }
                Text(
                    if (typing) "печатает…" else preview, Modifier.weight(1f).heightIn(min = 22.dp).wrapContentHeight(), if (typing) colors.online else colors.muted,
                    fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
                if (chat.unreadCount > 0) Counter(chat.unreadCount)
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
fun ChatAvatar(chat: Chat, myId: String, size: Int, online: Boolean = false, behind: Color = colors.background) {
    val peer = chat.peer(myId)
    Avatar(chat.title(myId), peer?.id ?: chat.id, peer?.avatarUrl, size.dp, icon = if (chat.type == "saved") Icons.Notes else null, online = online, behind = behind)
}

@Composable
fun StatusMark(status: String, readColor: Color) = when (status) {
    Message.READ -> Icon(Icons.Read, "Прочитано", Modifier.size(17.dp), readColor)
    Message.DELIVERED -> Icon(Icons.Read, "Доставлено", Modifier.size(17.dp), colors.muted)
    else -> Icon(Icons.Sent, "Отправлено", Modifier.size(17.dp), colors.muted)
}

/** Кому написать: «Записная книжка», контакты и поиск по всему Quazar. */
@Composable
fun NewChatRoute(account: Account, onBack: () -> Unit, calling: Boolean = false, onOpen: (Chat) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    val found = search(account, query)
    val chats by account.chats.collectAsStateWithLifecycle()
    val presence by account.presence.collectAsStateWithLifecycle()
    // Телефонную книгу сверяют на сайте; без связи покажем тех, с кем уже переписывались.
    var book by remember { mutableStateOf<List<Contact>>(emptyList()) }
    LaunchedEffect(Unit) { try { book = account.contacts() } catch (e: CancellationException) { throw e } catch (_: Exception) {} }
    val contacts = remember(book, chats) {
        (book + chats.filter { it.type == "direct" }.mapNotNull { it.peer(account.myId) }.map { Contact(it) }).distinctBy { it.user.id }.sortedBy { it.title.lowercase() }
    }
    val context = LocalContext.current
    var opening by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    fun open(find: suspend () -> Chat) {
        if (opening) return
        opening = true
        scope.launch {
            try { onOpen(find()) } catch (e: CancellationException) { throw e } catch (e: Exception) { Toast.makeText(context, e.message ?: "Не получилось открыть чат", Toast.LENGTH_LONG).show() } finally { opening = false }
        }
    }
    NewChatScreen(query, { query = it }, contacts, presence, found, onBack, { open { account.openDirect(it.id) } }, { open { account.openSaved() } }.takeUnless { calling })
}

@Composable
fun NewChatScreen(
    query: String, onQuery: (String) -> Unit, contacts: List<Contact>, presence: Map<String, Presence>, found: Found,
    onBack: () -> Unit, onPerson: (User) -> Unit, onSaved: (() -> Unit)?,
) = Column(Modifier.fillMaxSize().imePadding()) {
    TopBar(onBack, { Title(if (onSaved == null) "Кому позвонить" else "Новый чат") })
    SearchField(query, onQuery, "Имя, никнейм или номер", Modifier.padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 12.dp))
    val text = query.trim()
    val known = contacts.filter { text.isEmpty() || it.title.contains(text, true) || it.user.title.contains(text, true) || it.user.username.contains(text.removePrefix("@"), true) }
    val people = found.people?.filter { person -> known.none { it.user.id == person.id } }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = WindowInsets.navigationBars.asPaddingValues()) {
        if (text.isEmpty() && onSaved != null) item("saved") {
            Row(Modifier.fillMaxWidth().clickable(onClick = onSaved).heightIn(min = 60.dp).padding(horizontal = 16.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
                Box(Modifier.size(44.dp).background(colors.selected, RoundedCornerShape(14.dp)), Alignment.Center) { Icon(Icons.Notes, null, Modifier.size(22.dp), colors.onSelected) }
                Column {
                    Text("Записная книжка", fontWeight = FontWeight.Medium)
                    Text("Заметки и файлы для себя", color = colors.muted, fontSize = 13.sp)
                }
            }
        }
        if (known.isNotEmpty()) {
            item("contacts") { Subtitle("Контакты") }
            items(known, { it.user.id }, { "person" }) { contact ->
                val seen = presence[contact.user.id]
                PersonRow(contact.user, Dates.presence(seen).ifEmpty { "@${contact.user.username}" }, contact.title, seen?.online == true) { onPerson(contact.user) }
            }
        }
        if (!people.isNullOrEmpty()) {
            item("people") { Subtitle("Люди в Quazar") }
            items(people, { it.id }, { "person" }) { PersonRow(it, "@${it.username}") { onPerson(it) } }
        }
        item("rest") {
            val rest = when {
                found.error != null -> found.error
                text.isEmpty() -> if (contacts.isEmpty()) "Введите хотя бы две буквы, чтобы найти человека." else null
                text.length < 2 -> "Введите ещё букву, чтобы искать по всему Quazar."
                people == null -> "Ищем людей…"
                people.isEmpty() && known.isEmpty() -> "Никого не нашли. Проверьте имя или попросите никнейм."
                else -> null
            }
            if (rest != null) Hint(rest, Modifier.padding(16.dp))
        }
    }
}

@Composable
private fun PersonRow(user: User, subtitle: String, title: String = user.title, online: Boolean = false, onClick: () -> Unit) =
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).heightIn(min = 68.dp).padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
        Avatar(title, user.id, user.avatarUrl, 48.dp, online = online)
        Column {
            Text(title, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(subtitle, color = if (online) colors.online else colors.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
