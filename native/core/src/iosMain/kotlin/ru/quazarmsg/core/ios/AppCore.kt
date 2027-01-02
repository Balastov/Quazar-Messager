package ru.quazarmsg.core.ios

import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.engine.darwin.Darwin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import platform.Foundation.NSLog
import ru.quazarmsg.core.api.ClientInfo
import ru.quazarmsg.core.chat.Messenger
import ru.quazarmsg.core.chat.SessionState
import ru.quazarmsg.core.crypto.PlatformCrypto
import ru.quazarmsg.core.login.Login
import ru.quazarmsg.core.login.LoginState
import ru.quazarmsg.core.login.VerifierKeeper

/** Сеть на iPhone и iPad. Ни cookies, ни ответов сервера система на диск не кладёт. */
internal fun darwinEngine(): HttpClientEngine = Darwin.create {
    configureSession { setHTTPCookieStorage(null); setURLCache(null); setWaitsForConnectivity(false) }
}

/** Подписка экрана: пока не остановили, он получает новые состояния. */
class Watch internal constructor(private val job: Job) { fun stop() = job.cancel() }

/** Ядро глазами Swift: одно на приложение. Всё, что зовут экраны, не бросает исключений и не требует ждать. */
class AppCore(server: String, client: ClientInfo, crypto: PlatformCrypto, storeDir: String, cacheDir: String, key: StoreKey, sound: SoundMaker) {
    private val quiet = CoroutineExceptionHandler { _, e -> NSLog("Quazar: сбой в фоне: ${e.stackTraceToString().replace("%", "%%")}") }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default + quiet)
    // immediate: набранная буква возвращается на экран сразу. Иначе поле, перерисованное чуть раньше, стёрло бы её.
    private val screens = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + quiet)

    private val messenger = Messenger(
        darwinEngine(), server, client, DeviceStore(storeDir, crypto, key), FileBlobs(cacheDir), crypto, scope,
        // Соединяемся, только когда приложение на экране.
        awake = false, lines = AppleCalls(sound), roomLines = AppleRooms(sound),
    )

    // Страница Яндекса или Битрикс24 открывается поверх приложения, и оно остаётся в памяти: секрету хватит её.
    val login = Login(messenger, crypto, screens, object : VerifierKeeper { override var verifier: String? = null })

    /** Войти ключом доступа: окно Face ID показывает Swift. */
    fun signIn(keys: FaceKeys) { login.signIn(keys.device()) }

    fun start() { scope.launch { messenger.restore() }; pushes.follow() }
    fun wake() { scope.launch { messenger.wake() } }
    fun sleep() { scope.launch { messenger.sleep() } }
    /** Уведомления и звонки через Apple. */
    val pushes = Pushes(messenger, scope, screens, client.name.substringAfter('/'))
    fun talks(signedIn: SessionState.SignedIn) = Talks(signedIn.account, scope, screens)
    /** Выйти везде и стереть ключи. done(null) — вышли, иначе почему не получилось. */
    fun eject(done: (String?) -> Unit) = quit(done) { messenger.eject() }
    /** Удалить аккаунт насовсем; proof — подтверждение звонком. */
    fun deleteAccount(proof: String?, done: (String?) -> Unit) = quit(done) { messenger.deleteAccount(proof) }

    private fun quit(done: (String?) -> Unit, ask: suspend () -> Unit) {
        screens.launch { done(try { ask(); null } catch (e: CancellationException) { throw e } catch (e: Exception) { e.message ?: "Не получилось. Попробуйте ещё раз" }) }
    }
    fun signOut(forgetKeys: Boolean) { scope.launch { messenger.signOut(forgetKeys) } }

    // Состояния приходят в главном потоке.
    fun watchSession(onEach: (SessionState) -> Unit): Watch = messenger.session.watch(onEach)
    fun watchLogin(onEach: (LoginState) -> Unit): Watch = login.state.watch(onEach)
    /** Страница входа, которую надо открыть. */
    fun watchPages(onEach: (String) -> Unit): Watch = login.browser.watch(onEach)

    private fun <T> Flow<T>.watch(onEach: (T) -> Unit) = Watch(screens.launch { collect { onEach(it) } })
}
