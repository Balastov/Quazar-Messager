package ru.quazarmsg.core.ios

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.ClientInfo
import ru.quazarmsg.core.call.CallPush
import ru.quazarmsg.core.chat.Glimpse
import ru.quazarmsg.core.chat.Messenger
import ru.quazarmsg.core.chat.SessionState
import ru.quazarmsg.core.crypto.PlatformCrypto
import kotlin.time.Clock
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant

/** Адреса этого устройства у Apple: сообщаем серверу после входа, забираем после выхода. */
class Pushes internal constructor(private val messenger: Messenger, private val scope: CoroutineScope, private val screens: CoroutineScope, private val version: String) {
    private data class Address(val token: String, val calls: String?, val sandbox: Boolean)
    private val address = MutableStateFlow<Address?>(null)

    /** calls — адрес для звонков; его Apple может дать позже. */
    fun address(token: String, calls: String?, sandbox: Boolean) { address.value = Address(token, calls, sandbox) }

    internal fun follow() { scope.launch {
        combine(messenger.session, address.filterNotNull(), ::Pair).collectLatest { (session, mine) ->
            when (session) {
                SessionState.Loading -> {}
                is SessionState.SignedIn -> insist {
                    session.account.connected.first { it }
                    session.account.registerApple(mine.token, mine.calls, mine.sandbox, version)
                }
                // Адрес знает только само приложение, поэтому забрать его можно и без входа, хоть при следующем запуске.
                is SessionState.SignedOut -> insist { messenger.login.unregisterApple(mine.token) }
            }
        }
    } }

    private suspend fun insist(say: suspend () -> Unit) {
        while (true) {
            try { return say() } catch (e: ApiException) { if (!e.isTemporary) return }
            delay(RETRY_MS)
        }
    }

    /** Пробное уведомление; ответ — словами для человека. */
    fun test(done: (String) -> Unit) { screens.launch {
        val mine = address.value
        val account = (messenger.session.value as? SessionState.SignedIn)?.account
        done(if (mine == null || account == null) "Apple ещё не дала адрес этому устройству. Проверьте интернет и попробуйте ещё раз" else try {
            account.registerApple(mine.token, mine.calls, mine.sandbox, version)
            val result = account.testApple(mine.token)
            if (result.ok) "Отправили. Уведомление придёт через несколько секунд" else "Не получилось: ${result.error}"
        } catch (e: CancellationException) { throw e } catch (e: Exception) { "Не получилось: ${e.message}" })
    } }

    /** Приложение разбудил звонок. done(false) — звонить уже незачем. */
    fun ring(id: String, chatId: String, callerId: String, name: String?, video: Boolean, endsAt: Double, token: String?, done: (Boolean) -> Unit) { screens.launch {
        val until = if (endsAt > 0) Instant.fromEpochMilliseconds(endsAt.toLong()) else Clock.System.now() + 45.seconds
        val session = messenger.session.first { it != SessionState.Loading }
        done((session as? SessionState.SignedIn)?.account?.calls?.ring(CallPush(id, chatId, callerId, name, video, until, token), confirm = true) == true)
    } }

    private companion object { const val RETRY_MS = 60_000L }
}

/** Ядро для расширения, которое дописывает в уведомление текст: только чтение и только одно сообщение. */
class NoticeReader(server: String, client: ClientInfo, crypto: PlatformCrypto, storeDir: String, key: StoreKey) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val glimpse = Glimpse(darwinEngine(), server, client, DeviceStore(storeDir, crypto, key), crypto)

    /** done(null) — остаётся «Новое сообщение». Времени у расширения около 30 секунд, за ним следит Swift. */
    fun words(chatId: String, messageId: String, done: (String?) -> Unit) { scope.launch {
        done(try { glimpse.words(chatId, messageId) } catch (e: CancellationException) { throw e } catch (_: Exception) { null })
    } }
}
