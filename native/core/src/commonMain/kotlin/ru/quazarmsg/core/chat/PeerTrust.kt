package ru.quazarmsg.core.chat

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import ru.quazarmsg.core.api.QuazarJson
import ru.quazarmsg.core.crypto.KeyException
import kotlin.time.Clock

/** Ключ собеседника, с которым сейчас имеем дело, и чего он стоит. */
data class PeerKey(val publicKey: String, val state: State) {
    enum class State {
        /** Код не сверяли: верим серверу. */
        Unverified,
        /** Ключ сменился, а код мы не сверяли: новый принят сам, человеку только сказали об этом. */
        Rekeyed,
        Verified,
        /** Сменился ключ, который человек сверил: пока он не подтвердит новый, не отправляем. */
        Changed,
    }
}

/**
 * Какие ключи собеседников мы видели и какие человек сверил. Правила и записи — те же, что на сайте
 * (web/src/crypto/trust.ts): по ним отметки переходят из прежнего приложения.
 */
internal class PeerTrust(private val myId: String, private val store: SecretStore) {
    @Serializable private data class Known(val publicKey: String, val trustedAt: String? = null, val verifiedAt: String? = null, val changedAt: String? = null) {
        val state get() = when { changedAt != null -> PeerKey.State.Rekeyed; verifiedAt != null -> PeerKey.State.Verified; else -> PeerKey.State.Unverified }
    }

    private val lock = Mutex()
    private var known: Map<String, Known>? = null
    private var closed = false
    private val _peers = MutableStateFlow<Map<String, PeerKey>>(emptyMap())
    val peers: StateFlow<Map<String, PeerKey>> = _peers

    /** Не прочиталось — ошибка, а не «никого не знаем»: иначе сверенный ключ можно было бы подменить молча. */
    private suspend fun load(): Map<String, Known> = known ?: read(store, myId).also { all ->
        known = all
        _peers.update { all.mapValues { (_, k) -> PeerKey(k.publicKey, k.state) } + it }
    }

    suspend fun start() { lock.withLock { try { load() } catch (e: CancellationException) { throw e } catch (_: Exception) { /* Скажем, когда человек будет писать. */ } } }

    /** Сервер назвал ключ собеседника. Changed — шифровать им нельзя. */
    suspend fun meet(peer: String, publicKey: String): PeerKey.State = lock.withLock {
        val before = load()[peer]
        val now = when {
            before == null -> Known(publicKey, now())
            before.publicKey == publicKey -> before
            before.verifiedAt != null -> { _peers.update { it + (peer to PeerKey(publicKey, PeerKey.State.Changed)) }; return@withLock PeerKey.State.Changed }
            else -> Known(publicKey, before.trustedAt, changedAt = now())
        }
        // Не записалось — в памяти запись всё равно есть; на диск она попадёт со следующей.
        put(peer, now, write = if (now == before) null else false)
        now.state
    }

    fun knows(peer: String) = peer in _peers.value

    /** Человек сверил код именно с этим ключом. */
    suspend fun verify(peer: String, publicKey: String) = lock.withLock {
        put(peer, Known(publicKey, load()[peer]?.trustedAt ?: now(), verifiedAt = now()), write = true)
    }

    /** Закрыли пометку о новом ключе: он остаётся принятым, но не сверенным. */
    suspend fun dismiss(peer: String) = lock.withLock {
        val record = load()[peer]?.takeIf { it.changedAt != null } ?: return@withLock
        put(peer, record.copy(changedAt = null), write = false)
    }

    /** write: null — не писать, false — ошибка записи терпима, true — о ней надо сказать. */
    private suspend fun put(peer: String, record: Known, write: Boolean?) {
        val all = load() + (peer to record)
        if (write != null && !closed) {
            try { withContext(NonCancellable) { store.write(trustName(myId), QuazarJson.encodeToString(all).encodeToByteArray()) } }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { if (write) throw KeyException("Не удалось сохранить отметку на телефоне. Попробуйте ещё раз") }
        }
        known = all
        _peers.update { it + (peer to PeerKey(record.publicKey, record.state)) }
    }

    suspend fun close(forget: Boolean) = lock.withLock { closed = true; if (forget) store.delete(trustName(myId)) }

    companion object {
        private fun now() = Clock.System.now().toString()

        private suspend fun read(store: SecretStore, myId: String): Map<String, Known> =
            store.read(trustName(myId))?.let { parse(QuazarJson.parseToJsonElement(it.decodeToString())) }.orEmpty()

        /** Записи прежнего приложения делал сайт: непонятные пропускаем. */
        private fun parse(all: JsonElement): Map<String, Known> = (all as? JsonObject).orEmpty().mapNotNull { (peer, record) ->
            try { peer to QuazarJson.decodeFromJsonElement<Known>(record) } catch (_: IllegalArgumentException) { null }
        }.toMap()

        /** Отметки прежнего приложения. Своё не заменяем, но сверенный там ключ важнее не сверенного здесь. */
        suspend fun adopt(store: SecretStore, myId: String, old: JsonElement) {
            val here = read(store, myId)
            val all = here + parse(old).filter { (peer, record) -> here[peer].let { it == null || it.verifiedAt == null && record.verifiedAt != null } }
            if (all != here) store.write(trustName(myId), QuazarJson.encodeToString(all).encodeToByteArray())
        }
    }
}

private fun trustName(userId: String) = "trust/$userId"
