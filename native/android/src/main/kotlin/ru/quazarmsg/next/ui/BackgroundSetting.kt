package ru.quazarmsg.next.ui

import android.content.Context
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.edit
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ru.quazarmsg.next.QuazarApp

/** «Связь в фоне»: есть только на телефонах без сервисов Google. fix — что ещё разрешить в настройках телефона. */
class BackgroundSetting(val on: Boolean, val onTurn: (Boolean) -> Unit, val fix: NoticeSetting?)

@Composable
fun backgroundSetting(app: QuazarApp): BackgroundSetting? {
    val context = LocalContext.current
    val google by app.pushes.google.collectAsStateWithLifecycle()
    val on by app.background.on.collectAsStateWithLifecycle()
    val unrestricted = unrestricted(app)
    if (google) return null
    return BackgroundSetting(on, app.background::turn, fixOf(on, unrestricted, app.background.hasStartList, { app.background.askUnrestricted(context) }) { app.background.openStartList(context) })
}

/** Сначала разрешение Android, потом свой список Huawei: о нём приложение узнать не может, поэтому подсказка остаётся. */
internal fun fixOf(on: Boolean, unrestricted: Boolean, startList: Boolean, onAsk: () -> Unit, onStartList: () -> Unit): NoticeSetting? = when {
    !on -> null
    !unrestricted -> NoticeSetting("Разрешить работу в фоне", "Сейчас телефон усыпляет Quazar, и звонки могут не дойти.", onAsk)
    startList -> NoticeSetting("Открыть «Запуск приложений»", "Выключите для Quazar автоматическое управление и разрешите автозапуск, косвенный запуск и работу в фоне.", onStartList)
    else -> null
}

@Composable
private fun unrestricted(app: QuazarApp): Boolean {
    var now by remember { mutableStateOf(app.background.unrestricted) }
    // Человек мог сходить в настройки телефона и вернуться.
    LifecycleResumeEffect(Unit) { now = app.background.unrestricted; onPauseOrDispose {} }
    return now
}

/** Один раз, когда переписка уже открыта: без этого разрешения в свёрнутом приложении не будет ни звонков, ни сообщений. */
@Composable
fun AskForBackground(app: QuazarApp, ready: Boolean) {
    val context = LocalContext.current
    val google by app.pushes.google.collectAsStateWithLifecycle()
    val on by app.background.on.collectAsStateWithLifecycle()
    val unrestricted = unrestricted(app)
    val prefs = remember { app.getSharedPreferences("background", Context.MODE_PRIVATE) }
    var asked by remember { mutableStateOf(prefs.getBoolean("asked", false)) }
    if (google || !on || unrestricted || !ready || asked) return
    fun done() { asked = true; prefs.edit { putBoolean("asked", true) } }
    BackgroundDialog(::done) { done(); app.background.askUnrestricted(context) }
}

@Composable
internal fun BackgroundDialog(onClose: () -> Unit, onYes: () -> Unit) = AlertDialog(
    onDismissRequest = onClose,
    title = { Text("Чтобы звонки доходили") },
    text = { Text("На этом телефоне нет сервисов Google, поэтому Quazar сам держит связь с сервером. Разрешите ему работать в фоне, иначе звонки и сообщения будут приходить, только пока он открыт.") },
    confirmButton = { TextButton(onYes) { Text("Разрешить", color = colors.accentText) } },
    dismissButton = { TextButton(onClose) { Text("Не сейчас", color = colors.accentText) } },
)
