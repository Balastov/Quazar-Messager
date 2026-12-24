package ru.quazarmsg.next.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.next.Shared

/** «Поделиться» из другого приложения: кому отправить. Сама отправка — уже в чате, после последнего взгляда. */
@Composable
fun ShareRoute(account: Account, shared: Shared, onChat: (Chat) -> Unit, onSaved: () -> Unit, onCancel: () -> Unit) {
    val chats by account.chats.collectAsStateWithLifecycle()
    var query by rememberSaveable { mutableStateOf("") }
    BackHandler(onBack = onCancel)
    ShareScreen(shared, chats, account.myId, query, { query = it }, onChat, onSaved, onCancel)
}

@Composable
fun ShareScreen(shared: Shared, chats: List<Chat>, myId: String, query: String, onQuery: (String) -> Unit, onChat: (Chat) -> Unit, onSaved: () -> Unit, onCancel: () -> Unit) =
    Column(Modifier.fillMaxSize().imePadding()) {
        TopBar(null, {
            Column {
                Title("Кому отправить?")
                Text(about(shared), color = colors.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }) { IconAction(Icons.Close, "Не отправлять", onCancel, tint = colors.muted) }
        SearchField(query, onQuery, "Поиск чата", Modifier.padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 12.dp))
        val text = query.trim()
        // Писать в новости и удалившему аккаунт нельзя.
        val shown = chats.filter { it.type != "news" && (it.type != "direct" || it.peer(myId) != null) && it.title(myId).contains(text, ignoreCase = true) }
        LazyColumn(Modifier.fillMaxSize(), contentPadding = WindowInsets.navigationBars.asPaddingValues()) {
            if (chats.none { it.type == "saved" } && text.isEmpty()) item("saved") { Target("Записная книжка", onSaved) { Avatar("Записная книжка", "saved", null, 44.dp, icon = Icons.Notes) } }
            items(shown, { it.id }) { chat -> Target(chat.title(myId), { onChat(chat) }) { ChatAvatar(chat, myId, 44) } }
            if (shown.isEmpty() && text.isNotEmpty()) item("none") { Hint("Такого чата нет.", Modifier.padding(16.dp)) }
        }
    }

private fun about(shared: Shared): String = when (shared.uris.size) {
    0 -> shared.text.replace('\n', ' ')
    1 -> "Один файл"
    else -> "Файлов: ${shared.uris.size}"
}

@Composable
private fun Target(title: String, onClick: () -> Unit, avatar: @Composable () -> Unit) =
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).heightIn(min = 60.dp).padding(horizontal = 16.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
        avatar()
        Text(title, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
