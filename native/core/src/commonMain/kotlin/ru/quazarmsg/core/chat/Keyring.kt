package ru.quazarmsg.core.chat

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.QuazarApi
import ru.quazarmsg.core.api.QuazarJson
import ru.quazarmsg.core.crypto.AccountKey
import ru.quazarmsg.core.crypto.KeyArchive
import ru.quazarmsg.core.crypto.KeyBackup
import ru.quazarmsg.core.crypto.KeyException
import ru.quazarmsg.core.crypto.PlatformCrypto
import ru.quazarmsg.core.crypto.fromBase64
import ru.quazarmsg.core.crypto.toBase64

sealed interface KeyStatus {
    data object Checking : KeyStatus
    /** Ключ устройства — ключ аккаунта: можно читать и писать. */
    data object Ready : KeyStatus
    /** Ключ аккаунта на другом устройстве; hasBackup — есть копия под паролем на сервере. */
    data class NeedsKeys(val hasBackup: Boolean) : KeyStatus
    data class Failed(val message: String) : KeyStatus
}

/**
 * Ключи переписки на этом устройстве. У аккаунта один ключ на все устройства; устройство никогда
 * не меняет его молча (web/src/crypto/keys.ts).
 */
internal class Keyring(private val userId: String, private val api: QuazarApi, private val store: SecretStore, private val platform: PlatformCrypto) {
    @Serializable private data class Saved(val current: String? = null, val old: List<String> = emptyList())

    private val lock = Mutex()
    private var loaded = false
    private var current: AccountKey? = null
    private var old: List<AccountKey> = emptyList()
    /** Ключи неизвестно чьи: только читаем ими, на сервер и другим устройствам не отдаём. */
    private var strays: List<AccountKey> = emptyList()
    private val archive = KeyArchive(platform)

    suspend fun load() = lock.withLock { loadLocked() }

    private suspend fun loadLocked() {
        if (loaded) return
        store.read(name(userId))?.let { bytes ->
            // Повреждённый файл ключей — ошибка, а не «ключей нет»: иначе его затёр бы новый ключ.
            val saved = try { QuazarJson.decodeFromString<Saved>(bytes.decodeToString()) }
                catch (e: IllegalArgumentException) { throw KeyException("Хранилище ключей на устройстве повреждено") }
            current = saved.current?.fromBase64()?.let(::AccountKey)
            old = saved.old.mapNotNull { it.fromBase64()?.let(::AccountKey) }
        }
        strays = strays(store)
        loaded = true
    }

    /** Ключ для отправки; только когда он совпал с ключом аккаунта. */
    fun account(): AccountKey? = current
    fun secrets(): List<ByteArray> = listOfNotNull(current?.seed) + (old + strays).map { it.seed }

    suspend fun sync(): KeyStatus = lock.withLock {
        loadLocked()
        val account = api.publicKey(userId)
        if (account == null) {
            // Первый вход в аккаунт. Сначала сохраняем, потом отправляем: если ответ потеряется, ключ не пропадёт.
            val mine = current ?: AccountKey(platform.random(32)).also { install(it, emptyList()) }
            try { api.uploadPublicKey(mine.publicKey) }
            catch (e: ApiException) { if (e.status == 409) return@withLock KeyStatus.NeedsKeys(api.keyBackup() != null) else throw e }
            return@withLock KeyStatus.Ready
        }
        // Ключ аккаунта мог лежать среди прежних: он перешёл с другого приложения или к нему вернулись на сайте.
        if (current?.publicKey != account) (old + strays).find { it.publicKey == account }?.let { install(it, emptyList()) }
        if (current?.publicKey == account) KeyStatus.Ready else KeyStatus.NeedsKeys(api.keyBackup() != null)
    }

    suspend fun restore(password: String) = lock.withLock {
        loadLocked()
        val blob = api.keyBackup() ?: throw KeyException("На сервере нет резервной копии")
        val key = KeyBackup(platform).open(blob, password)
        if (api.publicKey(userId) != key.publicKey) throw KeyException("Копия устарела: ключ аккаунта с тех пор сменился")
        install(key, emptyList())
    }

    suspend fun accept(key: AccountKey, archived: List<AccountKey>) = lock.withLock { loadLocked(); install(key, archived) }

    /** Чужой или устаревший ключ не ставим: false — ключ аккаунта другой. */
    suspend fun acceptIfCurrent(key: AccountKey): Boolean {
        if (api.publicKey(userId) != key.publicKey) return false
        accept(key, emptyList())
        return true
    }

    /** Ключи из прежнего приложения. Свой ключ, если он уже есть, остаётся текущим. */
    suspend fun adopt(key: AccountKey?, archived: List<AccountKey>) = lock.withLock {
        loadLocked()
        val now = current ?: key
        val rest = (listOfNotNull(key) + old + archived).filter { it.publicKey != now?.publicKey }.distinctBy { it.publicKey }
        save(now, rest)
    }

    private suspend fun install(key: AccountKey, archived: List<AccountKey>) {
        val rest = (listOfNotNull(current) + archived + old).filter { it.publicKey != key.publicKey }.distinctBy { it.publicKey }
        save(key, rest)
    }

    private suspend fun save(key: AccountKey?, rest: List<AccountKey>) {
        store.write(name(userId), QuazarJson.encodeToString(Saved(key?.seed?.toBase64(), rest.map { it.seed.toBase64() })).encodeToByteArray())
        current = key
        old = rest
    }

    /** Прежние ключи: забрать с сервера и положить недостающие. true — появились новые, историю пора открыть заново. */
    suspend fun syncArchive(): Boolean = lock.withLock {
        loadLocked()
        val now = current ?: return@withLock false
        val mine = (listOf(now) + old).associateBy { it.publicKey }.toMutableMap()
        val before = mine.size
        val known = mutableSetOf<String>()
        for (item in api.keyArchives()) {
            val key = mine[item.forKey] ?: continue
            for (found in archive.open(item.blob, userId, key).orEmpty()) {
                if (item.forKey == now.publicKey) known += found.publicKey
                if (found.publicKey !in mine) mine[found.publicKey] = found
            }
        }
        val rest = mine.values.filter { it.publicKey != now.publicKey }
        if (mine.size > before) save(now, rest)
        if (rest.any { it.publicKey !in known } && rest.size <= KeyArchive.MAX_KEYS) {
            api.uploadKeyArchive(now.publicKey, archive.seal(userId, now, rest))
        }
        mine.size > before
    }

    companion object {
        fun name(userId: String) = "keys/$userId"
        /** Общая запись для всех аккаунтов телефона. */
        const val STRAYS = "stray-keys"

        private suspend fun strays(store: SecretStore): List<AccountKey> =
            store.read(STRAYS)?.let { QuazarJson.decodeFromString<List<String>>(it.decodeToString()) }.orEmpty().mapNotNull { it.fromBase64()?.let(::AccountKey) }

        suspend fun addStrays(store: SecretStore, keys: List<AccountKey>) {
            val all = (strays(store) + keys).distinctBy { it.publicKey }
            store.write(STRAYS, QuazarJson.encodeToString(all.map { it.seed.toBase64() }).encodeToByteArray())
        }
    }
}
