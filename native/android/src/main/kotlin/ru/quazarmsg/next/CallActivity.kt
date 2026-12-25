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
import androidx.compose.runtime.key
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
import ru.quazarmsg.next.ui.FilmView
import ru.quazarmsg.next.ui.Fit
import ru.quazarmsg.next.ui.QuazarTheme
import ru.quazarmsg.next.ui.WithAvatars
import ru.quazarmsg.next.ui.colors

/** Экран звонка. Открывается и поверх блокировки: ответить и говорить можно, не разблокируя телефон. */
class CallActivity : ComponentActivity() {
    private val app get() = application as QuazarApp
    private val answering = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { answers ->
        if (!has(Manifest.permission.RECORD_AUDIO)) return@registerForActivityResult say("Без микрофона не ответить. Разрешить его можно в настройках Android")
        val asked = Manifest.permission.CAMERA in answers
        if (asked && !has(Manifest.permission.CAMERA)) say(NO_CAMERA)
        app.account?.calls?.accept(camera = asked && has(Manifest.permission.CAMERA))
    }
    private val filming = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) app.account?.calls?.camera(true) else say(NO_CAMERA)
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
        val watching = now.phase == CallPhase.Incoming || now.ours && (now.camera || now.seen)
        LaunchedEffect(watching) {
            val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            if (watching) window.addFlags(flag) else window.clearFlags(flag)
        }
        val chats by account.chats.collectAsStateWithLifecycle()
        val speaker by app.center.audio.speaker.collectAsStateWithLifecycle()
        val person = remember(chats, now.chatId, now.peerId) { app.center.person(now) }
        BackHandler { leave() }
        WithAvatars(app, account) {
            CallScreen(CallView(now, person?.title ?: now.name ?: "Собеседник", person?.avatarUrl, account.user, speaker), account.calls.voices, object : CallActs {
                override fun accept(camera: Boolean) = answer(camera)
                override fun hangUp() = account.calls.hangUp()
                override fun reply(text: String) {
                    account.calls.hangUp()
                    app.scope.launch { account.sendText(now.chatId, text) }
                }
                override fun mute(on: Boolean) = account.calls.mute(on)
                override fun camera(on: Boolean) = when {
                    !on || has(Manifest.permission.CAMERA) -> account.calls.camera(on)
                    else -> unlocked { filming.launch(Manifest.permission.CAMERA) }
                }
                override fun flip() = account.calls.flip()
                override fun speaker(on: Boolean) = app.center.audio.speaker(on)
                override fun chat() = unlocked { startActivity(app.notices.openIntent(Place.Chat(now.chatId))); finish() }
                override fun again() = account.calls.start(now.chatId, now.peerId)
                override fun minimize() = leave()
            }) { mine, fit, modifier -> Picture(mine, fit, modifier) }
        }
    }

    @androidx.compose.runtime.Composable
    private fun Picture(mine: Boolean, fit: Fit, modifier: Modifier) {
        val line = (app.lines as? WebRtc)?.shown?.collectAsStateWithLifecycle()?.value ?: return
        val front by line.mirror.collectAsStateWithLifecycle()
        // Новый звонок — новая связь: рисуем заново.
        key(line) { FilmView(if (mine) line.myFilm else line.theirFilm, line.graphics, fit, mine && front, modifier) }
    }

    override fun onStart() { super.onStart(); app.account?.calls?.hidden(false) }

    /** Камера снимает, только пока виден экран звонка: иначе легко забыть, что она включена. */
    override fun onStop() { super.onStop(); if (!isChangingConfigurations) app.account?.calls?.hidden(true) }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent); take(intent) }

    private fun take(intent: Intent) {
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        lifecycleScope.launch {
            app.center.restore(intent)
            if (intent.action == ANSWER) answer()
        }
    }

    private fun answer(camera: Boolean = false) {
        val need = listOfNotNull(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA.takeIf { camera })
        if (need.all(::has)) app.account?.calls?.accept(camera)
        else unlocked { answering.launch(need.toTypedArray()) }
    }

    private fun has(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun say(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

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

    companion object {
        const val ANSWER = "ru.quazarmsg.next.ANSWER"
        internal const val NO_CAMERA = "Камера не разрешена, вас не увидят. Разрешить её можно в настройках Android"
    }
}
