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
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Файлы, зашифрованные AES-256-GCM: 12 байт IV, затем шифротекст. Имя записи входит в проверку
 * подлинности, поэтому подменить один файл другим нельзя.
 */
class DeviceStore(private val dir: File, private val key: () -> SecretKey = DeviceKey(File(dir.path + ".key"))::get) : SecretStore {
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
}

private const val AES = "AES/GCM/NoPadding"
private const val IV = 12

/**
 * Ключ файлов: лежит рядом, завёрнутый ключом Android Keystore, который не покидает телефон. Сами файлы
 * через Keystore не шифруем: на Android 8 он не открывает большие записи, и это медленно.
 */
class DeviceKey(private val file: File) {
    private var ready: SecretKey? = null

    @Synchronized
    fun get(): SecretKey = ready ?: load().also { ready = it }

    private fun load(): SecretKey {
        val saved = AtomicFile(file)
        val master = master()
        if (master != null && (file.exists() || File(file.path + ".bak").exists())) {
            val wrapped = saved.readFully()
            try {
                val cipher = Cipher.getInstance(AES).apply { init(Cipher.DECRYPT_MODE, master, GCMParameterSpec(128, wrapped, 0, IV)) }
                return SecretKeySpec(cipher.doFinal(wrapped, IV, wrapped.size - IV), "AES")
            } catch (_: AEADBadTagException) {
                // Ключ Keystore другой: прежние записи уже не открыть никому, начинаем заново.
                // Остальные ошибки Keystore временные — на них ничего не стираем.
            }
        }
        val fresh = ByteArray(32).also(SecureRandom()::nextBytes)
        val cipher = Cipher.getInstance(AES).apply { init(Cipher.ENCRYPT_MODE, master ?: createMaster()) }
        val wrapped = cipher.iv + cipher.doFinal(fresh)
        file.parentFile?.mkdirs()
        val out = saved.startWrite()
        try { out.write(wrapped); saved.finishWrite(out) } catch (e: Exception) { saved.failWrite(out); throw e }
        return SecretKeySpec(fresh, "AES")
    }

    private fun master(): SecretKey? = KeyStore.getInstance(KEYSTORE).apply { load(null) }.getKey(ALIAS, null) as? SecretKey

    private fun createMaster(): SecretKey {
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).apply { init(spec) }.generateKey()
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "quazar-store"
    }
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
