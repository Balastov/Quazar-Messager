package ru.quazarmsg.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ru.quazarmsg.next.Invite
import ru.quazarmsg.next.Lookup
import ru.quazarmsg.next.Update
import ru.quazarmsg.next.Updates

/** Окно или плашка с новой версией; null — звать сейчас не нужно. */
@Composable
fun invite(updates: Updates): Invite? {
    val update by updates.available.collectAsStateWithLifecycle()
    val later by updates.later.collectAsStateWithLifecycle()
    // Сутки проходят, пока приложение свёрнуто: пересчитываем при возвращении.
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LifecycleResumeEffect(updates) { now = System.currentTimeMillis(); onPauseOrDispose {} }
    return update?.let { Invite.of(it.version, later, maxOf(now, later?.at ?: 0)) }
}

@Composable
fun UpdateRoute(updates: Updates, invite: Invite, modifier: Modifier = Modifier) {
    val update by updates.available.collectAsStateWithLifecycle()
    val allowed = allowed(updates)
    val context = LocalContext.current
    val go = { if (allowed) updates.install() else updates.allow(context) }
    update?.let {
        when (invite) {
            Invite.Window -> Dialog({ updates.later() }, DialogProperties(dismissOnClickOutside = false)) { UpdateWindow(it, allowed, go, updates::later) }
            Invite.Strip -> UpdateStrip(it, allowed, go, updates::later, modifier)
        }
    }
}

/** Вернулись на экран, в том числе из настроек Android с разрешением. */
@Composable
private fun allowed(updates: Updates): Boolean {
    var allowed by remember { mutableStateOf(updates.allowed) }
    LifecycleResumeEffect(updates) { allowed = updates.allowed; updates.look(); onPauseOrDispose {} }
    return allowed
}

/** Строка в настройках: видна всегда, даже если нажали «Позже» или проверка не удалась. */
@Composable
fun updateSetting(updates: Updates): NoticeSetting {
    val update by updates.available.collectAsStateWithLifecycle()
    val lookup by updates.lookup.collectAsStateWithLifecycle()
    val allowed = allowed(updates)
    val context = LocalContext.current
    return updateSetting(update, lookup, allowed) { if (update == null) updates.look(asked = true) else if (allowed) updates.install() else updates.allow(context) }
}

fun updateSetting(update: Update?, lookup: Lookup, allowed: Boolean, onClick: () -> Unit) = when {
    update == null -> NoticeSetting(if (lookup == Lookup.Asking) "Проверяем…" else "Проверить обновления", when (lookup) {
        Lookup.Done -> "У вас последняя версия."
        Lookup.Failed -> "Не удалось узнать о новой версии. Проверьте интернет и нажмите ещё раз."
        else -> "Новые версии приходят с сайта Quazar."
    }, onClick)
    update.percent != null -> NoticeSetting("Скачиваем: ${update.percent}%", "Версия ${update.version}. Чаты и вход сохранятся.", onClick)
    !allowed -> NoticeSetting("Разрешить обновления", "Есть версия ${update.version}. Один раз разрешите Quazar устанавливать приложения.", onClick)
    else -> NoticeSetting("Обновить до ${update.version}", update.error ?: "Чаты и вход сохранятся.", onClick)
}

private fun action(update: Update, allowed: Boolean) =
    when { update.percent != null -> "Скачиваем: ${update.percent}%"; !allowed -> "Разрешить"; update.error != null -> "Повторить"; else -> "Обновить" }

private fun details(update: Update, allowed: Boolean) = update.error
    ?: if (allowed) "Quazar ${update.version}. Чаты и вход сохранятся." else "Quazar ${update.version}. Один раз разрешите Quazar устанавливать приложения: Android откроет нужную страницу."

private const val TITLE = "Вышла новая версия"
private const val CALL = "Вся галактика уже пользуется, пора и вам."

@Composable
fun UpdateWindow(update: Update, allowed: Boolean, onAction: () -> Unit, onLater: () -> Unit) = Column(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(28.dp)).background(colors.surface).border(1.dp, colors.accent.copy(alpha = 0.5f), RoundedCornerShape(28.dp))
        .padding(24.dp),
    Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally,
) {
    // Крупный шрифт на маленьком телефоне: прокручиваются слова, кнопки остаются на виду.
    Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
        QuazarMark(72.dp)
        Text(TITLE, color = colors.text, fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
        Text(CALL.replace(", ", ",\n"), color = colors.text, lineHeight = 22.sp, textAlign = TextAlign.Center)
        Text(details(update, allowed), color = if (update.error != null) colors.danger else colors.muted, fontSize = 14.sp, lineHeight = 19.sp, textAlign = TextAlign.Center)
    }
    Box(
        Modifier.padding(top = 4.dp).fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(colors.button).clickable(update.percent == null, role = Role.Button, onClick = onAction).heightIn(min = 52.dp),
        Alignment.Center,
    ) { Text(action(update, allowed), color = colors.buttonText, fontWeight = FontWeight.SemiBold) }
    // Скачивание продолжится и без окна.
    LinkButton(if (update.percent == null) "Позже" else "Свернуть", onLater)
}

@Composable
fun UpdateStrip(update: Update, allowed: Boolean, onAction: () -> Unit, onLater: () -> Unit, modifier: Modifier = Modifier) = Column(
    modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp).clip(RoundedCornerShape(20.dp)).background(colors.surfaceHigh).border(1.dp, colors.accent.copy(alpha = 0.5f), RoundedCornerShape(20.dp))
        .padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 4.dp),
) {
    Text(TITLE, color = colors.text, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold)
    Text(if (update.error == null && allowed) CALL else details(update, allowed), color = if (update.error != null) colors.danger else colors.muted, fontSize = 13.sp, lineHeight = 18.sp)
    Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        LinkButton(action(update, allowed), { if (update.percent == null) onAction() })
        LinkButton(if (update.percent == null) "Позже" else "Свернуть", onLater)
    }
}
