package ru.quazarmsg.core.chat

import io.ktor.client.engine.HttpClientEngine
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.decodeFromJsonElement
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.ClientInfo
import ru.quazarmsg.core.api.QuazarApi
import ru.quazarmsg.core.api.QuazarJson
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.call.CallLines
import ru.quazarmsg.core.room.RoomLines
import ru.quazarmsg.core.crypto.AccountKey
import ru.quazarmsg.core.crypto.PasskeyBackup
import ru.quazarmsg.core.crypto.PlatformCrypto

sealed interface SessionState {
    data object Loading : SessionState
    /** notice — почему вышли, если не сами. */
    data class SignedOut(val notice: String? = null) : SessionState
    data class SignedIn(val account: Account) : SessionState
}

/** Точка входа в ядро: сохранённый вход, вход и выход. */
class Messenger(
    private val engine: HttpClientEngine,
    private val server: String,
    private val client: ClientInfo,
    private val store: SecretStore,
    private val blobs: BlobCache,
    private val platform: PlatformCrypto,
    private val scope: CoroutineScope,
    /** Держать ли живое соединение: в фоне, разбуженное уведомлением, приложение обходится запросами. */
    private var awake: Boolean = true,
    /** Звук звонков; без него звонить нельзя. */
    private val lines: CallLines? = null,
    private val roomLines: RoomLines? = null,
) {
    @Serializable internal data class Saved(val token: String, val user: User)

    private val _session = MutableStateFlow<SessionState>(SessionState.Loading)
    val session: StateFlow<SessionState> = _session
    /** Запросы до входа. */
    val login: QuazarApi = QuazarApi(engine, server, client)
    private val lock = Mutex()
    private var api: QuazarApi? = null
    private var accountScope: CoroutineScope? = null

    /**
     * Забрать вход и ключи прежнего приложения; звать до restore(). Связь не нужна: ключи сверим с сервером, как всегда,
     * при первом соединении. Вернулись без ошибки — всё лежит в нашем хранилище, прежнее можно стирать.
     * Повторить безопасно; то, что в новом приложении уже есть, не заменяем.
     */
    suspend fun takeOver(old: OldApp) = lock.withLock {
        val keys = old.keys.mapNotNull { saved -> saved.open()?.let { saved to it } }
        for ((account, mine) in keys.groupBy { it.first.account }) {
            if (account == null) { Keyring.addStrays(store, mine.map { it.second }); continue }
            val current = mine.firstOrNull { it.first.current }?.second
            Keyring(account, login, store, platform).adopt(current, mine.map { it.second })
        }
        val user = old.user?.let { try { QuazarJson.decodeFromJsonElement<User>(it) } catch (_: IllegalArgumentException) { null } }
        // Без профиля не войти, пока нет связи: тогда человек войдёт сам, а ключи его уже ждут.
        if (old.token != null && user != null) {
            old.trusted?.let { PeerTrust.adopt(store, user.id, it) }
            if (store.read(SESSION) == null) store.write(SESSION, QuazarJson.encodeToString(Saved(old.token, user)).encodeToByteArray())
        }
    }

    /** Поднять сохранённый вход. Связь для этого не нужна. */
    suspend fun restore() = lock.withLock {
        if (_session.value != SessionState.Loading) return@withLock
        val saved = try { store.read(SESSION)?.let { QuazarJson.decodeFromString<Saved>(it.decodeToString()) } }
            catch (e: CancellationException) { throw e } catch (_: Exception) { null }
        if (saved == null) _session.value = SessionState.SignedOut() else open(saved)
    }

    /** Войти с токеном, который выдал один из способов входа. */
    suspend fun signIn(token: String) = signIn(token, null)

    /** Войти ключом доступа. Если он хранит и ключ переписки, она откроется сразу. */
    suspend fun signIn(device: PasskeyDevice) {
        val backup = PasskeyBackup(platform)
        val ask = login.passkeyLoginOptions()
        val answer = PasskeyAnswer.signed(device, ask.options, backup.salt())
        val done = login.passkeyLogin(ask.challengeId, answer.json)
        signIn(done.accessToken, answer.prf?.let { prf -> done.keyBackup?.let { backup.open(it, prf, done.userId) } })
    }

    private suspend fun signIn(token: String, key: AccountKey?) = lock.withLock {
        if (_session.value is SessionState.SignedIn) return@withLock
        val fresh = QuazarApi(engine, server, client).also { it.token = token }
        val user = fresh.me()
        // Кладём до входа, чтобы экран «Откройте переписку» не мелькал. Не вышло — войдём и без него.
        if (key != null) try { Keyring(user.id, fresh, store, platform).acceptIfCurrent(key) }
            catch (e: CancellationException) { throw e } catch (_: Exception) {}
        val saved = Saved(token, user)
        store.write(SESSION, QuazarJson.encodeToString(saved).encodeToByteArray())
        open(saved)
    }

    private suspend fun open(saved: Saved) {
        val live = QuazarApi(engine, server, client).also { it.token = saved.token }
        live.onRejected = { reason ->
            val ejected = reason == EJECTED
            scope.launch { leave(live, SessionState.SignedOut(if (ejected) reason else "Вход на этом устройстве завершён. Войдите снова"), forgetKeys = ejected) }
        }
        val inner = CoroutineScope(scope.coroutineContext + SupervisorJob(scope.coroutineContext.job))
        val account = Account(saved.user, live, store, blobs, platform, inner, lines, roomLines)
        api = live
        accountScope = inner
        account.start()
        if (awake) account.wake()
        _session.value = SessionState.SignedIn(account)
    }

    /** Приложение на экране или появилась сеть. */
    suspend fun wake() = lock.withLock { awake = true; account?.wake(); Unit }
    /** Приложение надолго ушло в фон. */
    suspend fun sleep() = lock.withLock { awake = false; account?.sleep(); Unit }
    private val account get() = (_session.value as? SessionState.SignedIn)?.account

    /** forgetKeys — стереть и ключи переписки: без другого устройства или копии её будет не прочитать. */
    suspend fun signOut(forgetKeys: Boolean) {
        val live = api ?: return
        live.onRejected = {}
        account?.calls?.quit()
        account?.rooms?.quit()
        try { live.endSession() } catch (_: ApiException) { /* Без связи выходим здесь; сеанс можно завершить с другого устройства. */ }
        leave(live, SessionState.SignedOut(), forgetKeys)
    }

    /** Выйти на всех устройствах и стереть ключи на них. Не получилось — ничего не изменилось. */
    suspend fun eject() = quit { it.eject() }

    /** Удалить аккаунт насовсем. Не получилось — ничего не изменилось. */
    suspend fun deleteAccount(proof: String?) = quit { it.deleteAccount(proof) }

    private suspend fun quit(ask: suspend (QuazarApi) -> Unit) {
        val live = api ?: return
        // Свой же отказ после выхода — не новость; без ответа сервера всё остаётся как было.
        val rejected = live.onRejected
        live.onRejected = {}
        try { ask(live) } catch (e: Throwable) {
            live.onRejected = rejected
            if (e is ApiException && e.status == 401) rejected(e.message.orEmpty())
            throw e
        }
        leave(live, SessionState.SignedOut(), forgetKeys = true)
    }

    private suspend fun leave(which: QuazarApi, next: SessionState, forgetKeys: Boolean) = lock.withLock {
        // Запоздавший отказ по прежнему входу нового не касается.
        if (api !== which) return@withLock
        val leaving = account
        store.delete(SESSION)
        _session.value = next
        leaving?.close(forgetKeys)
        accountScope?.cancel()
        api = null
        accountScope = null
    }

    internal companion object {
        const val SESSION = "session"
        /** backend/app/core/security.py, EJECTED_DETAIL. */
        const val EJECTED = "Катапультирование: ключи на устройстве удалены. Войдите снова"
    }
}
