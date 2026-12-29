package ru.quazarmsg.next.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ru.quazarmsg.next.Lookup
import ru.quazarmsg.next.Update
import ru.quazarmsg.next.Updates

@Composable
fun UpdateRoute(updates: Updates) {
    val update by updates.available.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val allowed = allowed(updates)
    update?.takeIf { !it.hidden }?.let { UpdateNotice(it, allowed, { if (allowed) updates.install() else updates.allow(context) }, updates::hide) }
}

/** Вернулись на экран, в том числе из настроек Android с разрешением. */
@Composable
private fun allowed(updates: Updates): Boolean {
    var allowed by remember { mutableStateOf(updates.allowed) }
    LifecycleResumeEffect(updates) { allowed = updates.allowed; updates.look(); onPauseOrDispose {} }
    return allowed
}

/** Строка в настройках: видна всегда, даже если полоску над чатами закрыли или проверка не удалась. */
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

@Composable
fun UpdateNotice(update: Update, allowed: Boolean, onAction: () -> Unit, onClose: () -> Unit) {
    val text = when {
        update.error != null -> update.error
        !allowed -> "Есть версия ${update.version}. Чтобы ставить обновления, один раз разрешите Quazar устанавливать приложения."
        else -> "Есть версия ${update.version}. Чаты и вход сохранятся."
    }
    Notice(text, when { update.percent != null -> "Скачиваем: ${update.percent}%"; !allowed -> "Разрешить"; update.error != null -> "Повторить"; else -> "Обновить" }, onAction, onClose.takeIf { update.percent == null })
}
