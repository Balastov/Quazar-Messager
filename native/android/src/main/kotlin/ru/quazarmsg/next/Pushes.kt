package ru.quazarmsg.next

import android.content.Context
import androidx.core.content.edit
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.android.gms.tasks.Task
import com.google.firebase.FirebaseApp
import com.google.firebase.installations.FirebaseInstallations
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.SessionState
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Адрес этого телефона для уведомлений: сообщаем серверу после входа, забираем после выхода. */
class Pushes(private val app: QuazarApp) {
    /** Есть ли сервисы Google. Без них Firebase не доставит ничего, и связь держим сами (Background). Проверки подменяют. */
    val google = MutableStateFlow(GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(app) !in
        setOf(ConnectionResult.SERVICE_MISSING, ConnectionResult.SERVICE_DISABLED, ConnectionResult.SERVICE_INVALID))

    /** Без res/values/firebase.xml приложение работает, но уведомлений не получает. */
    val available: Boolean get() = if (google.value) FirebaseApp.getApps(app).isNotEmpty() else app.background.on.value

    /** Сервер знает адрес этого телефона: после выхода его надо забрать. */
    private val prefs = app.getSharedPreferences("pushes", Context.MODE_PRIVATE)

    suspend fun follow(): Unit = combine(app.messenger.session, google, app.background.on, ::Triple).collectLatest { (session, google, on) ->
        if (session !is SessionState.Loading && (google || !on || session is SessionState.SignedOut)) app.background.rest()
        if (session is SessionState.SignedOut) app.notices.cancelAll()
        if (session is SessionState.SignedIn && prefs.contains(OLD)) { session.account.connected.first { it }; forgetOld() }
        if (!google && session is SessionState.SignedIn) {
            if (on) { prefs.edit { putBoolean(KNOWN, true) }; app.background.hold(session.account, ownAddress()) }
            // Связь выключили: пусть звонящий сразу увидит, что дозвониться нельзя.
            while (prefs.getBoolean(KNOWN, false)) { forget(); if (prefs.getBoolean(KNOWN, false)) delay(RETRY_MS) }
            return@collectLatest
        }
        if (google && !available) return@collectLatest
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
        if (!available) return if (google.value) "В этой сборке уведомлений ещё нет" else "Сначала включите «Связь в фоне»"
        register(account)?.let { return "Не получилось: $it" }
        return try {
            val result = account.testPush(address())
            if (result.ok && !google.value && app.background.line.value?.connected?.value != true) "Связи с сервером сейчас нет. Уведомление придёт, когда она появится"
            else if (result.ok) "Отправили. Уведомление придёт через несколько секунд" else "Не получилось: ${result.error}"
        } catch (e: CancellationException) { throw e } catch (e: Exception) { "Не получилось: ${e.message}" }
    }

    /**
     * Номер установки (FID): пришёл на смену прежним токенам Firebase. Сервер шлёт на него так же,
     * полем token: Google принимает там и то и другое, пока идёт переход.
     */
    internal suspend fun address(): String {
        if (!google.value) return ownAddress()
        asked.incrementAndGet()
        FirebaseMessaging.getInstance().register().await()
        return FirebaseInstallations.getInstance().id.await()
    }

    /** Адрес для своей линии: его придумывает сам телефон, а кроме него и сервера никто не знает. */
    private fun ownAddress(): String = prefs.getString(OWN, null)
        ?: ("live:" + ByteArray(16).also(SecureRandom()::nextBytes).toHexString()).also { prefs.edit(commit = true) { putString(OWN, it) } }

    /** Сколько раз спрашивали адрес у Firebase: проверка следит, чтобы это не повторялось по кругу. */
    internal val asked = AtomicInteger()

    private suspend fun forget() {
        try {
            if (!google.value) { app.messenger.login.unregisterPush(ownAddress()); prefs.edit { remove(KNOWN) }; return }
            app.messenger.login.unregisterPush(FirebaseInstallations.getInstance().id.await())
            FirebaseMessaging.getInstance().unregister().await()
            prefs.edit { remove(KNOWN) }
        } catch (e: CancellationException) { throw e } catch (_: Exception) {}
    }

    private companion object { const val KNOWN = "known"; const val OLD = "old_address"; const val OWN = "own_address"; const val RETRY_MS = 60_000L; const val FORGET_MS = 20_000L }
}

private suspend fun <T> Task<T>.await(): T = suspendCancellableCoroutine { waiting ->
    addOnCompleteListener { done ->
        val error = done.exception
        if (error != null) waiting.resumeWithException(error) else if (done.isCanceled) waiting.cancel() else waiting.resume(done.result)
    }
}

/** Уведомление от сервера, через Firebase или по своей линии. С title — готовое: его надо только показать. */
suspend fun QuazarApp.pushed(data: Map<String, String>, title: String?, text: String?, channel: String?, tag: String?) = when {
    // Приложение на экране и так показывает стук, приглашения в Комнату и Очередь.
    title != null && (data["kind"] == "door" || data["queue"] != null) && account?.connected?.value == true -> {}
    title != null -> notices.plain(title, text, channel, tag, data)
    data["kind"].orEmpty().startsWith("call") -> center.receive(data)
    else -> notices.receive(data)
}

class PushService : FirebaseMessagingService() {
    private val app get() = application as QuazarApp

    /** Пока метод не вернулся, Android не даст приложению уснуть. */
    override fun onMessageReceived(message: RemoteMessage) = runBlocking {
        val ready = message.notification
        app.pushed(message.data, ready?.title, ready?.body, ready?.channelId, ready?.tag)
    }

    /**
     * Номер мог смениться без нас. Firebase зовёт сюда после каждого register(), даже если номер прежний,
     * поэтому просить register() отсюда нельзя: получится бесконечный круг. Берём номер, который дали.
     */
    override fun onRegistered(installationId: String) { app.scope.launch { app.signedIn()?.let { app.pushes.tell(it) { installationId } } } }
}
