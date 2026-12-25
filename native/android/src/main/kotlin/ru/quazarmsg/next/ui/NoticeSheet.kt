package ru.quazarmsg.next.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.NoticeLevel
import ru.quazarmsg.core.chat.NoticeRule
import ru.quazarmsg.core.chat.NoticeScope
import ru.quazarmsg.core.chat.inherited
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.Star
import kotlin.time.Clock
import kotlin.time.Duration
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.hours
import kotlin.time.Instant

/** Подписи те же, что на сайте (web/src/notifications/levels.ts). */
val NoticeLevel.label get() = when (this) {
    NoticeLevel.All -> "Все сообщения"
    NoticeLevel.MentionsOnly -> "Только упоминания"
    NoticeLevel.Replies -> "Только ответы мне"
    NoticeLevel.Mentions -> "Упоминания и ответы мне"
    NoticeLevel.None -> "Ничего"
}

private val QUIET = listOf("На 1 час" to 1.hours, "На 8 часов" to 8.hours, "На сутки" to 1.days, "На неделю" to 7.days)

/** О чём уведомлять: в Спутнике или, если channel нет, во всей Звезде. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NoticeSheet(account: Account, star: Star, channel: Channel?, onClose: () -> Unit) = ModalBottomSheet(onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = colors.surface) {
    val scope = rememberCoroutineScope()
    val rules by account.noticeRules.all.collectAsStateWithLifecycle()
    var error by remember { mutableStateOf<String?>(null) }
    val kind = if (channel == null) NoticeScope.Star else NoticeScope.Channel
    val id = channel?.id ?: star.id
    fun save(level: NoticeLevel?, quiet: Duration?, until: Instant? = null) {
        scope.launch {
            error = null
            try { account.noticeRules.set(kind, id, level, if (quiet != null) Clock.System.now() + quiet else until); onClose() } catch (e: ApiException) { error = e.message }
        }
    }
    val known = rules
    if (known == null) Hint("Настройки появятся, когда будет связь", Modifier.navigationBarsPadding().padding(24.dp))
    else NoticeBody(
        if (channel == null) star.name else channel.name, known[kind to id], channel?.let { known.inherited(star.id, it.isRoom) }, channel?.isRoom == true, error,
        // Тишину, которая ещё идёт, выбор уровня не прерывает.
        { level -> save(level, null, known[kind to id]?.takeIf { it.muted() }?.mutedUntil?.let(Instant::parse)) },
        { quiet -> save(known[kind to id]?.level, quiet) },
    )
}

/** inherited — что будет без своей настройки; null — это сама Звезда, выше ничего нет. */
@Composable
fun NoticeBody(name: String, rule: NoticeRule?, inherited: NoticeLevel?, room: Boolean, error: String?, onLevel: (NoticeLevel?) -> Unit, onQuiet: (Duration?) -> Unit) =
    Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding().padding(bottom = 16.dp)) {
        Text("О чём уведомлять", Modifier.padding(horizontal = 24.dp), fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold)
        Hint("$name. Настройка общая для всех ваших устройств.", Modifier.padding(horizontal = 24.dp).padding(top = 2.dp, bottom = 8.dp))
        val muted = rule?.muted() == true
        Column(Modifier.selectableGroup()) {
            if (inherited != null) Choice(if (room) "По умолчанию" else "Как во всей Звезде", inherited.label, rule?.level == null) { onLevel(null) }
            NoticeLevel.entries.forEach { level -> Choice(level.label, null, (rule?.level ?: NoticeLevel.All.takeIf { inherited == null }) == level) { onLevel(level) } }
        }
        Subtitle("Тишина на время", Modifier.padding(horizontal = 8.dp))
        if (muted) Row(Modifier.fillMaxWidth().padding(start = 24.dp, end = 12.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
            Text("Включатся ${Dates.ahead(rule.mutedUntil!!)}", Modifier.weight(1f), fontSize = 16.sp)
            LinkButton("Включить сейчас", { onQuiet(null) })
        } else Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp)) { QUIET.forEach { (label, time) -> LinkButton(label, { onQuiet(time) }) } }
        if (error != null) Hint(error, Modifier.padding(horizontal = 24.dp, vertical = 8.dp), color = colors.danger)
    }

@Composable
private fun Choice(title: String, hint: String?, chosen: Boolean, onClick: () -> Unit) = Row(
    Modifier.fillMaxWidth().selectable(chosen, role = Role.RadioButton, onClick = onClick).heightIn(min = 52.dp).padding(horizontal = 24.dp, vertical = 6.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    Column(Modifier.weight(1f)) {
        Text(title, color = if (chosen) colors.accentText else colors.text, fontSize = 16.sp, lineHeight = 21.sp, fontWeight = if (chosen) FontWeight.SemiBold else FontWeight.Normal)
        if (hint != null) Text(hint, color = colors.muted, fontSize = 13.sp, lineHeight = 17.sp)
    }
    if (chosen) Icon(Icons.Check, null, Modifier.size(22.dp), colors.accentText)
}
