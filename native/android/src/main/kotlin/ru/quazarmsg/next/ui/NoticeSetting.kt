package ru.quazarmsg.next.ui

import android.Manifest
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.edit
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.next.QuazarApp

/** Строка настроек, у которой меняются слова: уведомления, обновление. */
class NoticeSetting(val button: String, val hint: String, val onClick: () -> Unit)

@Composable
fun noticeSetting(app: QuazarApp, account: Account): NoticeSetting {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var allowed by remember { mutableStateOf(app.notices.allowed) }
    // Человек мог сходить в настройки Android и вернуться.
    LifecycleResumeEffect(Unit) { allowed = app.notices.allowed; onPauseOrDispose {} }
    if (!allowed) return NoticeSetting("Включить уведомления", "Сейчас они выключены в настройках Android. Кнопка откроет нужную страницу.") {
        context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
    }
    val google by app.pushes.google.collectAsStateWithLifecycle()
    var checking by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<String?>(null) }
    return NoticeSetting(if (checking) "Проверяем…" else "Проверить уведомления", result ?: if (google) "Текст сообщений расшифровывает сам телефон: Google видит только то, что пришло что-то новое." else "Без Google: Quazar сам держит связь с сервером.") {
        if (!checking) { checking = true; scope.launch { try { result = app.pushes.test(account) } finally { checking = false } } }
    }
}

/** Android 13+ спрашивает разрешение. Просим один раз, когда переписка уже открыта и понятно зачем; дальше — в настройках. */
@Composable
fun AskForNotices(app: QuazarApp, ready: Boolean) {
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    LaunchedEffect(ready) {
        if (Build.VERSION.SDK_INT < 33 || !ready || !app.pushes.available || !app.notices.needsPermission) return@LaunchedEffect
        val prefs = app.getSharedPreferences("notices", Context.MODE_PRIVATE)
        if (prefs.getBoolean("asked", false)) return@LaunchedEffect
        prefs.edit { putBoolean("asked", true) }
        launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
}
