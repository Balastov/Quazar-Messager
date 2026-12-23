package ru.quazarmsg.next

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import ru.quazarmsg.core.chat.BlobCache
import ru.quazarmsg.core.chat.SecretStore
import ru.quazarmsg.core.crypto.KeyException
import java.io.File
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Файлы, зашифрованные AES-256-GCM: 12 байт IV, затем шифротекст. Имя записи входит в проверку
 * подлинности, поэтому подменить один файл другим нельзя.
 */
class DeviceStore(private val dir: File, private val key: () -> SecretKey = ::deviceKey) : SecretStore {
    private val lock = Mutex()

    override suspend fun read(name: String): ByteArray? = locked {
        val file = AtomicFile(file(name))
        // Заодно AtomicFile вернёт прежнюю копию, если запись оборвалась.
        if (!file.baseFile.exists() && !File(file.baseFile.path + ".bak").exists()) return@locked null
        val sealed = file.readFully()
        try {
            if (sealed.size <= IV) throw GeneralSecurityException("short record")
            Cipher.getInstance(AES).run {
                init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, IV))
                updateAAD(name.encodeToByteArray())
                doFinal(sealed, IV, sealed.size - IV)
            }
        } catch (_: GeneralSecurityException) {
            throw KeyException("Хранилище на устройстве не открывается")
        }
    }

    override suspend fun write(name: String, value: ByteArray): Unit = locked {
        val cipher = Cipher.getInstance(AES).apply { init(Cipher.ENCRYPT_MODE, key()); updateAAD(name.encodeToByteArray()) }
        val sealed = cipher.iv + cipher.doFinal(value)
        dir.mkdirs()
        val file = AtomicFile(file(name))
        val out = file.startWrite()
        try { out.write(sealed); file.finishWrite(out) } catch (e: Exception) { file.failWrite(out); throw e }
    }

    override suspend fun delete(name: String): Unit = locked { AtomicFile(file(name)).delete() }

    override suspend fun deleteAll(prefix: String): Unit = locked {
        dir.listFiles().orEmpty().filter { URLDecoder.decode(it.name, "UTF-8").startsWith(prefix) }.forEach(File::delete)
    }

    private fun file(name: String) = File(dir, URLEncoder.encode(name, "UTF-8"))
    private suspend fun <T> locked(block: () -> T): T = withContext(Dispatchers.IO) { lock.withLock { block() } }

    private companion object {
        const val AES = "AES/GCM/NoPadding"
        const val IV = 12
    }
}

private const val KEY_ALIAS = "quazar-store"

/** Ключ создаётся внутри Android Keystore и оттуда не выходит. */
@Synchronized
private fun deviceKey(): SecretKey {
    val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (keys.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    val spec = KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
}

/** Вложения в кэше: лежат зашифрованными, как на сервере. Место система освобождает сама. */
class FileBlobs(private val dir: File) : BlobCache {
    override suspend fun read(id: String): ByteArray? = withContext(Dispatchers.IO) { File(dir, id).takeIf(File::exists)?.readBytes() }

    override suspend fun write(id: String, blob: ByteArray): Unit = withContext(Dispatchers.IO) {
        dir.mkdirs()
        val part = File.createTempFile("part", null, dir)
        part.writeBytes(blob)
        part.renameTo(File(dir, id))
    }

    override suspend fun clear(): Unit = withContext(Dispatchers.IO) { dir.deleteRecursively() }
}
