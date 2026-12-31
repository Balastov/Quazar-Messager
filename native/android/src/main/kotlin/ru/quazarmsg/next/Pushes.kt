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
import java.util.concurrent.atomic.AtomicInteger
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
        if (session is SessionState.SignedIn && prefs.contains(OLD)) { session.account.connected.first { it }; forgetOld() }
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

    /** Адрес прежнего приложения: сервер должен его забыть, иначе каждое уведомление придёт дважды. */
    fun inherit(address: String?) { if (address != null) prefs.edit(commit = true) { putString(OLD, address) } }

    private suspend fun forgetOld() {
        val address = prefs.getString(OLD, null) ?: return
        try { app.messenger.login.unregisterPush(address); prefs.edit { remove(OLD) } }
        catch (e: CancellationException) { throw e } catch (_: Exception) { /* Повторим при следующем входе или запуске. */ }
    }

    /** null — сервер знает адрес, иначе почему нет. */
    suspend fun register(account: Account): String? = tell(account) { address() }

    /** Сообщить серверу готовый адрес, не спрашивая Firebase. */
    suspend fun tell(account: Account, address: suspend () -> String): String? = try {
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
        asked.incrementAndGet()
        FirebaseMessaging.getInstance().register().await()
        return FirebaseInstallations.getInstance().id.await()
    }

    /** Сколько раз спрашивали адрес у Firebase: проверка следит, чтобы это не повторялось по кругу. */
    internal val asked = AtomicInteger()

    private suspend fun forget() {
        try {
            app.messenger.login.unregisterPush(FirebaseInstallations.getInstance().id.await())
            FirebaseMessaging.getInstance().unregister().await()
            prefs.edit { remove(KNOWN) }
        } catch (e: CancellationException) { throw e } catch (_: Exception) {}
    }

    private companion object { const val KNOWN = "known"; const val OLD = "old_address"; const val RETRY_MS = 60_000L; const val FORGET_MS = 20_000L }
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
        when {
            // Приложение на экране и так показывает стук, приглашения в Комнату и Очередь.
            ready != null && (message.data["kind"] == "door" || message.data["queue"] != null) && app.account?.connected?.value == true -> {}
            ready != null -> app.notices.plain(ready.title, ready.body)
            message.data["kind"].orEmpty().startsWith("call") -> app.center.receive(message.data)
            else -> app.notices.receive(message.data)
        }
    }

    /**
     * Номер мог смениться без нас. Firebase зовёт сюда после каждого register(), даже если номер прежний,
     * поэтому просить register() отсюда нельзя: получится бесконечный круг. Берём номер, который дали.
     */
    override fun onRegistered(installationId: String) { app.scope.launch { app.signedIn()?.let { app.pushes.tell(it) { installationId } } } }
}
