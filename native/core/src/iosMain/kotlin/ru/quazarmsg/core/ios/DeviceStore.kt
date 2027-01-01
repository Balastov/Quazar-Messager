package ru.quazarmsg.core.ios

import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import platform.Foundation.NSData
import platform.Foundation.NSDataWritingAtomic
import platform.Foundation.NSDataWritingFileProtectionCompleteUntilFirstUserAuthentication
import platform.Foundation.NSFileManager
import platform.Foundation.NSURL
import platform.Foundation.NSURLIsExcludedFromBackupKey
import platform.Foundation.dataWithContentsOfFile
import platform.Foundation.writeToFile
import ru.quazarmsg.core.chat.BlobCache
import ru.quazarmsg.core.chat.SecretStore
import ru.quazarmsg.core.crypto.KeyException
import ru.quazarmsg.core.crypto.PlatformCrypto
import ru.quazarmsg.core.crypto.toHex

/** Ключ хранилища из Keychain. null — сейчас недоступен: телефон после перезагрузки ещё не разблокировали. */
fun interface StoreKey { fun get(): NSData? }

/**
 * Файлы, зашифрованные AES-256-GCM: 12 байт IV, затем шифротекст. Ключ лежит в Keychain и не покидает устройство.
 * Имя записи входит в проверку подлинности, поэтому подменить один файл другим нельзя.
 */
@OptIn(ExperimentalForeignApi::class)
class DeviceStore(private val dir: String, private val crypto: PlatformCrypto, private val key: StoreKey) : SecretStore {
    private val lock = Mutex()
    private val files get() = NSFileManager.defaultManager

    override suspend fun read(name: String): ByteArray? = locked {
        val path = path(name)
        if (!files.fileExistsAtPath(path)) return@locked null
        val sealed = NSData.dataWithContentsOfFile(path)?.toBytes() ?: throw KeyException("Хранилище на устройстве не открывается")
        if (sealed.size <= IV) throw KeyException("Хранилище на устройстве не открывается")
        crypto.aesGcmDecrypt(secret(), sealed.copyOf(IV), sealed.copyOfRange(IV, sealed.size), name.encodeToByteArray())
            ?: throw KeyException("Хранилище на устройстве не открывается")
    }

    override suspend fun write(name: String, value: ByteArray): Unit = locked {
        prepare()
        val iv = crypto.random(IV)
        val sealed = iv + crypto.aesGcmEncrypt(secret(), iv, value, name.encodeToByteArray())
        // Atomic: обрыв посередине оставляет прежний файл.
        val done = sealed.toData().writeToFile(path(name), NSDataWritingAtomic or NSDataWritingFileProtectionCompleteUntilFirstUserAuthentication, null)
        if (!done) throw KeyException("Не удалось сохранить данные на устройстве. Проверьте, есть ли на нём место")
    }

    override suspend fun delete(name: String): Unit = locked { files.removeItemAtPath(path(name), null) }

    override suspend fun deleteAll(prefix: String): Unit = locked {
        // Имя записано шестнадцатеричными парами, поэтому начало имени остаётся началом и в файле.
        val start = prefix.encodeToByteArray().toHex()
        files.contentsOfDirectoryAtPath(dir, null).orEmpty().filterIsInstance<String>().filter { it.startsWith(start) }.forEach { files.removeItemAtPath("$dir/$it", null) }
    }

    private fun prepare() {
        if (files.fileExistsAtPath(dir)) return
        files.createDirectoryAtPath(dir, true, null, null)
        // Без ключа из Keychain копия в iCloud бесполезна.
        NSURL.fileURLWithPath(dir, true).setResourceValue(true, NSURLIsExcludedFromBackupKey, null)
    }

    private fun secret() = key.get()?.toBytes() ?: throw KeyException("Разблокируйте устройство и откройте Quazar ещё раз")
    private fun path(name: String) = "$dir/${name.encodeToByteArray().toHex()}"
    private suspend fun <T> locked(block: () -> T): T = withContext(Dispatchers.IO) { lock.withLock { block() } }

    private companion object { const val IV = 12 }
}

/** Вложения: уже зашифрованы сервером и отправителем. Лежат в Caches, систему не просим их беречь. */
@OptIn(ExperimentalForeignApi::class)
class FileBlobs(private val dir: String) : BlobCache {
    private val files get() = NSFileManager.defaultManager

    override suspend fun read(id: String): ByteArray? = withContext(Dispatchers.IO) { NSData.dataWithContentsOfFile(path(id))?.toBytes() }

    override suspend fun write(id: String, blob: ByteArray): Unit = withContext(Dispatchers.IO) {
        files.createDirectoryAtPath(dir, true, null, null)
        blob.toData().writeToFile(path(id), NSDataWritingAtomic, null)
    }

    override suspend fun clear(): Unit = withContext(Dispatchers.IO) { files.removeItemAtPath(dir, null) }

    private fun path(id: String) = "$dir/${id.encodeToByteArray().toHex()}"
}
