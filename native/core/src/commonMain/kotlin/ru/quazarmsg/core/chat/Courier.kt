package ru.quazarmsg.core.chat

import io.ktor.client.engine.HttpClientEngine
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import ru.quazarmsg.core.api.ClientInfo
import ru.quazarmsg.core.crypto.KeyException
import ru.quazarmsg.core.crypto.PlatformCrypto

/**
 * «Поделиться» из другого приложения: отдельная маленькая программа рядом с Quazar отправляет в чат сама, само приложение
 * может быть закрыто. Общее хранилище только читает: всё, что аккаунт хочет сохранить, остаётся в памяти.
 */
class Courier(engine: HttpClientEngine, server: String, client: ClientInfo, private val store: SecretStore, platform: PlatformCrypto, scope: CoroutineScope) {
    private val messenger = Messenger(engine, server, client, Copy(store), NoBlobs, platform, scope, awake = false)

    /** Вошедший аккаунт, готовый отправлять. Бросает KeyException, если отправить отсюда нельзя. */
    suspend fun open(): Account {
        messenger.restore()
        val account = (messenger.session.value as? SessionState.SignedIn)?.account ?: throw KeyException("Сначала откройте Quazar и войдите")
        // Ключа ещё нет — заведёт его только само приложение: наш пропал бы вместе с этой программой.
        if (store.read(Keyring.name(account.myId)) == null) throw KeyException("Сначала откройте Quazar: он подготовит ключи переписки")
        account.refreshChats()
        account.syncKeys()
        return account
    }

    private class Copy(private val store: SecretStore) : SecretStore {
        private val own = mutableMapOf<String, ByteArray?>()
        private val lock = Mutex()
        // Очередь отправки — забота приложения: иначе написанное без связи ушло бы дважды.
        override suspend fun read(name: String): ByteArray? = lock.withLock { if (name in own) own[name] else if (name.endsWith("/outbox")) null else store.read(name) }
        override suspend fun write(name: String, value: ByteArray) = lock.withLock { own[name] = value }
        override suspend fun delete(name: String) = lock.withLock { own[name] = null }
        override suspend fun deleteAll(prefix: String) = lock.withLock { own.keys.filter { it.startsWith(prefix) }.forEach { own[it] = null } }
    }

    private object NoBlobs : BlobCache {
        override suspend fun read(id: String): ByteArray? = null
        override suspend fun write(id: String, blob: ByteArray) {}
        override suspend fun clear() {}
    }
}
