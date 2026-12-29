package ru.quazarmsg.next.ui

import android.Manifest
import android.content.pm.PackageManager
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.CallRecord
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.next.QuazarApp
import kotlin.time.Duration.Companion.seconds

/** Кнопка «Позвонить» для любого экрана: сама спросит разрешение на микрофон. */
@Composable
fun rememberDialer(app: QuazarApp, account: Account): (Chat) -> Unit {
    val context = LocalContext.current
    // Строкой, чтобы пережить выгрузку, пока открыт вопрос Android.
    var waiting by rememberSaveable { mutableStateOf<String?>(null) }
    fun dial(chat: Chat) { chat.peer(account.myId)?.let { app.center.call(context, account, chat.id, it.id) } }
    val microphone = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val chat = account.chats.value.firstOrNull { it.id == waiting }
        waiting = null
        if (granted) chat?.let(::dial) else Toast.makeText(context, "Без микрофона не позвонить. Разрешить его можно в настройках Android", Toast.LENGTH_LONG).show()
    }
    return { chat ->
        when {
            // Уже говорим: возвращаемся к этому звонку.
            account.calls.now.value?.ours == true -> app.center.open(context)
            context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED -> dial(chat)
            else -> { waiting = chat.id; microphone.launch(Manifest.permission.RECORD_AUDIO) }
        }
    }
}

/** records — null, пока не загрузили. */
data class CallsState(val myId: String, val records: List<CallRecord>?, val chats: List<Chat>, val unread: Int, val error: String? = null, val missedOnly: Boolean = false)

interface CallsActs {
    fun call(chat: Chat)
    fun open(chat: Chat)
    fun pick()
    fun filter(missed: Boolean)
    fun tab(tab: Tab)
}

@Composable
fun CallsRoute(account: Account, onCall: (Chat) -> Unit, onOpen: (Chat) -> Unit, onPick: () -> Unit, onTab: (Tab) -> Unit) {
    val records by account.calls.history.collectAsStateWithLifecycle()
    val chats by account.chats.collectAsStateWithLifecycle()
    val connected by account.connected.collectAsStateWithLifecycle()
    var missedOnly by rememberSaveable { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(connected) { error = try { account.calls.refreshHistory(); null } catch (e: ApiException) { e.message } }
    CallsScreen(CallsState(account.myId, records, chats, chats.sumOf { it.unreadCount }, error, missedOnly), object : CallsActs {
        override fun call(chat: Chat) = onCall(chat)
        override fun open(chat: Chat) = onOpen(chat)
        override fun pick() = onPick()
        override fun filter(missed: Boolean) { missedOnly = missed }
        override fun tab(tab: Tab) = onTab(tab)
    })
}

@Composable
fun CallsScreen(state: CallsState, act: CallsActs) = Column(Modifier.fillMaxSize()) {
    Box(Modifier.weight(1f)) {
        Column(Modifier.fillMaxSize().statusBarsPadding()) {
            Text("Звонки", Modifier.padding(start = 16.dp, top = 16.dp, bottom = 10.dp), fontSize = 28.sp, lineHeight = 34.sp, fontWeight = FontWeight.SemiBold)
            Row(Modifier.selectableGroup().padding(horizontal = 16.dp), Arrangement.spacedBy(8.dp)) {
                Chip("Все", !state.missedOnly) { act.filter(false) }
                Chip("Пропущенные", state.missedOnly) { act.filter(true) }
            }
            val shown = state.records?.filter { !state.missedOnly || it.missed(state.myId) }
            when {
                shown == null -> Centered { if (state.error == null) CircularProgressIndicator(Modifier.size(32.dp), colors.accent, 3.dp) else Hint(state.error, center = true) }
                shown.isEmpty() -> Centered { Hint(if (state.missedOnly) "Пропущенных нет" else "Звонков пока не было. Позвоните кому-нибудь первым.", center = true) }
                else -> {
                    val days = remember(shown) { shown.groupBy { Dates.parse(it.startedAt)?.toLocalDate() } }
                    val list = rememberLazyListState()
                    Box(Modifier.fillMaxSize()) {
                        LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(bottom = 88.dp)) {
                            days.forEach { (day, calls) ->
                                if (day != null) item("day-$day", "day") { Subtitle(Dates.day(day)) }
                                items(calls, { it.id }, { "call" }) { RecordRow(it, state, act) }
                            }
                        }
                        TopFade(list::scrolled)
                    }
                }
            }
        }
        Row(
            Modifier.align(Alignment.BottomEnd).padding(16.dp).shadow(8.dp, RoundedCornerShape(18.dp)).background(colors.button).clickable(role = Role.Button, onClick = act::pick)
                .heightIn(min = 56.dp).padding(start = 16.dp, end = 20.dp),
            Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
        ) {
            Icon(Icons.PhoneCall, null, tint = colors.buttonText)
            Text("Позвонить", color = colors.buttonText, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
        }
    }
    BottomMenu(Tab.Calls, state.unread, act::tab)
}

@Composable
private fun RecordRow(record: CallRecord, state: CallsState, act: CallsActs) {
    val chat = state.chats.firstOrNull { it.id == record.chatId }
    val peer = chat?.peer(state.myId)
    val name = peer?.title ?: "Удалённый аккаунт"
    val missed = record.missed(state.myId)
    Row(
        Modifier.fillMaxWidth().clickable(peer != null, onClickLabel = "Открыть чат") { chat?.let(act::open) }.heightIn(min = 68.dp).padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
        Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
    ) {
        Avatar(name, peer?.id ?: record.id, peer?.avatarUrl, 48.dp)
        Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
            Text(name, color = if (missed) colors.danger else colors.text, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                val icon = if (missed) Icons.PhoneMissed else if (record.outgoing(state.myId)) Icons.PhoneOut else Icons.PhoneIn
                Icon(icon, null, Modifier.size(15.dp), if (missed) colors.danger else colors.online)
                Text(outcome(record, state.myId), color = colors.muted, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        Text(Dates.clock(record.startedAt), Modifier.padding(end = if (peer == null) 12.dp else 0.dp), color = colors.muted, fontSize = 13.sp)
        if (peer != null) IconAction(Icons.Phone, "Позвонить: $name", { chat.let(act::call) }, tint = colors.accentText)
    }
}

/** Чем кончился звонок: «Исходящий, 4 мин 7 с», «Пропущенный», «Не ответили». */
fun outcome(record: CallRecord, myId: String): String {
    val out = record.outgoing(myId)
    return when (record.status) {
        "ended", "active" -> (if (out) "Исходящий" else "Входящий") + (record.seconds?.let { ", ${spoken(it.seconds)}" } ?: "")
        "rejected" -> if (out) "Отклонили" else "Вы отклонили"
        "busy" -> if (out) "Было занято" else "Пропущенный"
        "missed" -> if (out) "Не ответили" else "Пропущенный"
        "ringing" -> "Звонит"
        else -> "Не соединилось"
    }
}
