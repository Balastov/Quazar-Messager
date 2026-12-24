package ru.quazarmsg.next

import android.Manifest
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import ru.quazarmsg.core.call.CallPhase
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.SessionState
import ru.quazarmsg.next.ui.CallActs
import ru.quazarmsg.next.ui.CallScreen
import ru.quazarmsg.next.ui.CallView
import ru.quazarmsg.next.ui.QuazarTheme
import ru.quazarmsg.next.ui.WithAvatars
import ru.quazarmsg.next.ui.colors

/** Экран звонка. Открывается и поверх блокировки: ответить и говорить можно, не разблокируя телефон. */
class CallActivity : ComponentActivity() {
    private val app get() = application as QuazarApp
    private val microphone = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) app.account?.calls?.accept()
        else Toast.makeText(this, "Без микрофона не ответить. Разрешить его можно в настройках Android", Toast.LENGTH_LONG).show()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT < 27) @Suppress("DEPRECATION") window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        val clear = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
        enableEdgeToEdge(clear, clear)
        if (savedInstanceState == null) take(intent)
        setContent {
            QuazarTheme(true) {
                Box(Modifier.fillMaxSize().background(colors.background)) {
                    val session by app.messenger.session.collectAsStateWithLifecycle()
                    when (val s = session) {
                        is SessionState.SignedIn -> Show(s.account)
                        is SessionState.SignedOut -> LaunchedEffect(Unit) { finish() }
                        SessionState.Loading -> {}
                    }
                }
            }
        }
    }

    @androidx.compose.runtime.Composable
    private fun Show(account: Account) {
        val call by account.calls.now.collectAsStateWithLifecycle()
        var seen by remember { mutableStateOf(false) }
        LaunchedEffect(call == null) {
            if (call != null) { seen = true; return@LaunchedEffect }
            // Экран открывается одновременно со звонком и может его опередить.
            if (!seen) delay(2_000)
            finish()
        }
        val now = call ?: return
        LaunchedEffect(now.phase) {
            val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            if (now.phase == CallPhase.Incoming) window.addFlags(flag) else window.clearFlags(flag)
        }
        val chats by account.chats.collectAsStateWithLifecycle()
        val speaker by app.center.audio.speaker.collectAsStateWithLifecycle()
        val person = remember(chats, now.chatId, now.peerId) { app.center.person(now) }
        BackHandler { leave() }
        WithAvatars(app, account) {
            CallScreen(CallView(now, person?.title ?: now.name ?: "Собеседник", person?.avatarUrl, account.user, speaker), account.calls.voices, object : CallActs {
                override fun accept() = answer()
                override fun hangUp() = account.calls.hangUp()
                override fun reply(text: String) {
                    account.calls.hangUp()
                    app.scope.launch { account.sendText(now.chatId, text) }
                }
                override fun mute(on: Boolean) = account.calls.mute(on)
                override fun speaker(on: Boolean) = app.center.audio.speaker(on)
                override fun chat() = unlocked { startActivity(app.notices.openIntent(now.chatId)); finish() }
                override fun again() = account.calls.start(now.chatId, now.peerId)
                override fun minimize() = leave()
            })
        }
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent); take(intent) }

    private fun take(intent: Intent) {
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        lifecycleScope.launch {
            app.center.restore(intent)
            if (intent.action == ANSWER) answer()
        }
    }

    private fun answer() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) app.account?.calls?.accept()
        else unlocked { microphone.launch(Manifest.permission.RECORD_AUDIO) }
    }

    private val locked get() = getSystemService(KeyguardManager::class.java).isKeyguardLocked

    /** Переписку и вопросы системы на заблокированном телефоне не показываем. */
    private fun unlocked(then: () -> Unit) {
        if (!locked) return then()
        getSystemService(KeyguardManager::class.java).requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = then()
        })
    }

    /** Свернуть: разговор продолжается, в Quazar он виден полоской сверху. */
    private fun leave() {
        val call = app.account?.calls?.now?.value
        if (call?.phase == CallPhase.Ended) app.account?.calls?.dismiss()
        if (isTaskRoot && !locked) startActivity(Intent(this, MainActivity::class.java))
        finish()
    }

    companion object { const val ANSWER = "ru.quazarmsg.next.ANSWER" }
}
