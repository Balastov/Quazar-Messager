package ru.quazarmsg.next

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ru.quazarmsg.core.chat.SessionState
import ru.quazarmsg.next.ui.QuazarTheme
import ru.quazarmsg.next.ui.Root
import ru.quazarmsg.next.ui.isDark

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        val app = application as QuazarApp
        installSplashScreen().setKeepOnScreenCondition { app.messenger.session.value == SessionState.Loading }
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            val theme by app.appearance.theme.collectAsStateWithLifecycle()
            val dark = isDark(theme)
            // Значки в строке состояния — под тему приложения, а не системы.
            LaunchedEffect(dark) {
                val clear = android.graphics.Color.TRANSPARENT
                val style = if (dark) SystemBarStyle.dark(clear) else SystemBarStyle.light(clear, clear)
                enableEdgeToEdge(style, style)
            }
            QuazarTheme(dark) { Root(app) }
        }
    }
}
