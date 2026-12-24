package ru.quazarmsg.next

import android.content.Context
import androidx.core.content.edit
import com.google.android.gms.tasks.Task
import com.google.firebase.FirebaseApp
import com.google.firebase.installations.FirebaseInstallations
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.SessionState
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Адрес этого телефона для уведомлений: сообщаем серверу после входа, забираем после выхода. */
class Pushes(private val app: QuazarApp) {
    /** Без res/values/firebase.xml приложение работает, но уведомлений не получает. */
    val available: Boolean get() = FirebaseApp.getApps(app).isNotEmpty()

    /** Сервер знает адрес этого телефона: после выхода его надо забрать. */
    private val prefs = app.getSharedPreferences("pushes", Context.MODE_PRIVATE)

    suspend fun follow(): Unit = app.messenger.session.collectLatest { session ->
        if (session is SessionState.SignedOut) app.notices.cancelAll()
        if (!available) return@collectLatest
        when (session) {
            SessionState.Loading -> {}
            is SessionState.SignedIn -> while (true) {
                session.account.connected.first { it }
                if (register(session.account) == null) break
                delay(RETRY_MS)
            }
            // Даже если тут же входят снова: сначала прежний адрес перестаёт действовать.
            is SessionState.SignedOut -> if (prefs.getBoolean(KNOWN, false)) withContext(NonCancellable) { withTimeoutOrNull(FORGET_MS) { forget() } }
        }
    }

    /** null — сервер знает адрес, иначе почему нет. */
    suspend fun register(account: Account): String? = try {
        prefs.edit { putBoolean(KNOWN, true) }
        account.registerPush(address(), BuildConfig.VERSION_NAME)
        null
    } catch (e: CancellationException) { throw e } catch (e: Exception) { e.message ?: "Firebase не ответил" }

    /** Пробное уведомление; ответ — словами для человека. */
    suspend fun test(account: Account): String {
        if (!available) return "В этой сборке уведомлений ещё нет"
        register(account)?.let { return "Не получилось: $it" }
        return try {
            val result = account.testPush(address())
            if (result.ok) "Отправили. Уведомление придёт через несколько секунд" else "Не получилось: ${result.error}"
        } catch (e: CancellationException) { throw e } catch (e: Exception) { "Не получилось: ${e.message}" }
    }

    /**
     * Номер установки (FID): пришёл на смену прежним токенам Firebase. Сервер шлёт на него так же,
     * полем token: Google принимает там и то и другое, пока идёт переход.
     */
    internal suspend fun address(): String {
        FirebaseMessaging.getInstance().register().await()
        return FirebaseInstallations.getInstance().id.await()
    }

    private suspend fun forget() {
        try {
            app.messenger.login.unregisterPush(FirebaseInstallations.getInstance().id.await())
            FirebaseMessaging.getInstance().unregister().await()
            prefs.edit { clear() }
        } catch (e: CancellationException) { throw e } catch (_: Exception) {}
    }

    private companion object { const val KNOWN = "known"; const val RETRY_MS = 60_000L; const val FORGET_MS = 20_000L }
}

private suspend fun <T> Task<T>.await(): T = suspendCancellableCoroutine { waiting ->
    addOnCompleteListener { done ->
        val error = done.exception
        if (error != null) waiting.resumeWithException(error) else if (done.isCanceled) waiting.cancel() else waiting.resume(done.result)
    }
}

class PushService : FirebaseMessagingService() {
    private val app get() = application as QuazarApp

    /** Пока метод не вернулся, Android не даст приложению уснуть. */
    override fun onMessageReceived(message: RemoteMessage) = runBlocking {
        val ready = message.notification
        if (ready != null) app.notices.plain(ready.title, ready.body) else app.notices.receive(message.data)
    }

    /** Номер сменился без нас. После нашего же register() серверу он уже известен, повтор не вредит. */
    override fun onRegistered(installationId: String) { app.scope.launch { app.signedIn()?.let { app.pushes.register(it) } } }
}
