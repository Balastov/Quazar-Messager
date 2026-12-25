package ru.quazarmsg.next.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import ru.quazarmsg.next.Update
import ru.quazarmsg.next.Updates

@Composable
fun UpdateRoute(updates: Updates) {
    val update by updates.available.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var allowed by remember { mutableStateOf(updates.allowed) }
    // Вернулись, в том числе из настроек с разрешением.
    LifecycleResumeEffect(updates) {
        allowed = updates.allowed
        val check = scope.launch { updates.check() }
        onPauseOrDispose { check.cancel() }
    }
    update?.let { UpdateNotice(it, allowed, { if (allowed) updates.install() else updates.allow(context) }, updates::hide) }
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
