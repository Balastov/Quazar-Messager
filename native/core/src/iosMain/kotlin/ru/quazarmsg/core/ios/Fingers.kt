package ru.quazarmsg.core.ios

import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.Passkey
import ru.quazarmsg.core.chat.PasskeyCancelled
import ru.quazarmsg.core.chat.PasskeyDevice
import ru.quazarmsg.core.chat.PasskeyException

/** Окно «Face ID или Touch ID» рисует система по просьбе Swift. Запрос и ответ — WebAuthn JSON, как в браузере. */
interface FaceKeys {
    /** done(ответ, null) или done(null, почему нет); пусто оба — человек закрыл окно. */
    fun create(request: String, done: (String?, String?) -> Unit)
    fun get(request: String, done: (String?, String?) -> Unit)
}

internal fun FaceKeys.device() = object : PasskeyDevice {
    override suspend fun create(request: String) = wait { this@device.create(request, it) }
    override suspend fun get(request: String) = wait { this@device.get(request, it) }
    private suspend fun wait(ask: ((String?, String?) -> Unit) -> Unit): String = suspendCancellableCoroutine { waiting ->
        ask { answer, why -> if (waiting.isActive) { if (answer != null) waiting.resume(answer) else waiting.resumeWithException(if (why == null) PasskeyCancelled() else PasskeyException(why)) } }
    }
}

/** Что вышло: changed — список ключей новый; prove — вошли давно, сначала подтвердить, что это владелец; всё пусто — человек передумал. */
class KeyDeed(val passkey: Passkey? = null, val error: String? = null, val prove: Boolean = false)

/** Ключи доступа аккаунта для Swift. */
class PasskeyDesk internal constructor(private val talks: Talks) {
    private val account get() = talks.account

    fun list(done: (List<Passkey>?, String?) -> Unit) = talks.ask(done) { account.passkeys() }
    fun remove(passkey: Passkey, done: (Unit?, String?) -> Unit) = talks.ask(done) { account.removePasskey(passkey) }

    /** proof — токен подтверждения звонком, если сервер его просил. */
    fun add(keys: FaceKeys, name: String, proof: String?, done: (KeyDeed) -> Unit) = deed(done) {
        try { KeyDeed(account.addPasskey(keys.device(), name, proof)) } catch (e: ApiException) {
            // Номер не подтверждён звонком: сервер ждёт пароль, а его в приложении нет.
            if (e.status == 400 && e.message == "Неверное подтверждение аккаунта") KeyDeed(error = SIGN_IN_AGAIN)
            else if (e.status == 403) KeyDeed(prove = true) else throw e
        }
    }
    fun saveChats(keys: FaceKeys, passkey: Passkey, done: (KeyDeed) -> Unit) = deed(done) { KeyDeed(account.saveChatKey(keys.device(), passkey)) }
    /** Открыть переписку ключом, который хранит её копию. */
    fun open(keys: FaceKeys, passkeys: List<Passkey>, done: (KeyDeed) -> Unit) = deed(done) { account.openWithPasskey(keys.device(), passkeys); KeyDeed() }

    private fun deed(done: (KeyDeed) -> Unit, work: suspend () -> KeyDeed) = talks.ask(done = { deed: KeyDeed?, error -> done(deed ?: KeyDeed(error = error ?: "Не получилось. Попробуйте ещё раз")) }) {
        try { work() } catch (_: PasskeyCancelled) { KeyDeed() }
    }

    companion object { const val SIGN_IN_AGAIN = "Вы вошли давно. Выйдите и войдите снова: сразу после входа ключ добавляется без подтверждения" }
}
