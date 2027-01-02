package ru.quazarmsg.next

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ru.quazarmsg.core.SiteLink
import ru.quazarmsg.core.chat.SessionState
import ru.quazarmsg.next.ui.QuazarTheme
import ru.quazarmsg.next.ui.Root
import ru.quazarmsg.next.ui.isDark

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        val app = application as QuazarApp
        installSplashScreen().setKeepOnScreenCondition { app.messenger.session.value == SessionState.Loading }
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) accept(intent)
        enableEdgeToEdge()
        setContent {
            val theme by app.appearance.theme.collectAsStateWithLifecycle()
            val session by app.messenger.session.collectAsStateWithLifecycle()
            val dark = isDark(theme) || session is SessionState.SignedOut
            // Значки в строке состояния — под тему приложения, а не системы.
            LaunchedEffect(dark) {
                val clear = android.graphics.Color.TRANSPARENT
                val style = if (dark) SystemBarStyle.dark(clear) else SystemBarStyle.light(clear, clear)
                enableEdgeToEdge(style, style)
            }
            QuazarTheme(dark) { Root(app) }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        accept(intent)
    }

    private fun accept(intent: Intent) {
        // Нажали на уведомление. Из списка недавних приходит то же намерение, но чат уже не просят.
        // Уведомление, которое показала сама система, приносит данные сервера как есть.
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) {
            val place = if (intent.action == Notices.OPEN) Place.of(intent.getStringExtra(Notices.PLACE)) else Place.of { intent.getStringExtra(it) }
            place?.let((application as QuazarApp)::open)
        }
        if (intent.action == ROOM) (application as QuazarApp).openRoom()
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) Shared.of(intent)?.let { (application as QuazarApp).shared.value = it }
        // Возврат из браузера: quazar://auth/yandex или quazar://auth/bitrix24.
        val link = intent.data ?: return
        // Приглашение или ссылка учителя с сайта. Из списка недавних то же намерение приходит снова, но ссылку уже открыли.
        if (intent.action == Intent.ACTION_VIEW && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) SiteLink.of(BuildConfig.SERVER, link.toString())?.let { (application as QuazarApp).link.value = it }
        if (intent.action == Intent.ACTION_VIEW && link.scheme == "quazar" && link.host == "auth") (application as QuazarApp).returned(link)
    }

    companion object { const val ROOM = "ru.quazarmsg.next.ROOM" }
}
