package ru.quazarmsg.core.chat

import kotlinx.coroutines.CancellationException
import ru.quazarmsg.core.crypto.KeyException

/**
 * Зашифрованное хранилище устройства: вход, ключи переписки, снимки чатов, очередь отправки.
 * Реализация обязана шифровать содержимое ключом, который не покидает устройство (Android Keystore, Keychain).
 */
interface SecretStore {
    /** null — такой записи нет; KeyException — запись есть, но не открывается. */
    @Throws(KeyException::class, CancellationException::class)
    suspend fun read(name: String): ByteArray?
    /** Целиком или никак: обрыв посередине оставляет прежнее содержимое. */
    @Throws(KeyException::class, CancellationException::class)
    suspend fun write(name: String, value: ByteArray)
    suspend fun delete(name: String)
    /** Удалить всё, что начинается с prefix. */
    suspend fun deleteAll(prefix: String)
}

/** Кэш вложений: лежат зашифрованными, как на сервере; ключ — в самом сообщении. */
interface BlobCache {
    suspend fun read(id: String): ByteArray?
    suspend fun write(id: String, blob: ByteArray)
    suspend fun clear()
}
