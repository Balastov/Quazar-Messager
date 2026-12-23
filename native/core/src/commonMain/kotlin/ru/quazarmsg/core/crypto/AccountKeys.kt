package ru.quazarmsg.core.crypto

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Ключ переписки: seed — секретный ключ X25519, publicKey — открытый в base64, как на сервере. */
class AccountKey(val seed: ByteArray) {
    init { require(seed.size == Nacl.KEY_BYTES) }
    val publicKeyBytes: ByteArray = Nacl.publicKey(seed)
    val publicKey: String = publicKeyBytes.toBase64()
}

/** Ошибка с текстом для человека. */
class KeyException(message: String) : Exception(message)

private val json = Json { ignoreUnknownKeys = true }

/**
 * Прежние ключи аккаунта, запечатанные на текущий: «KAR1:» + base64(nonce || box(сам себе)).
 * Формат — web/src/crypto/keyArchive.ts.
 */
class KeyArchive(private val platform: PlatformCrypto) {
    @Serializable private data class Entry(@SerialName("public_key") val publicKey: String, val seed: String)
    @Serializable private data class Body(val v: Int, @SerialName("user_id") val userId: String, val keys: List<Entry>)

    fun seal(userId: String, account: AccountKey, keys: List<AccountKey>): String {
        val nonce = platform.random(Nacl.NONCE_BYTES)
        val plain = json.encodeToString(Body(1, userId, keys.map { Entry(it.publicKey, it.seed.toBase64()) })).encodeToByteArray()
        try {
            return PREFIX + (nonce + Nacl.box(plain, nonce, account.publicKeyBytes, account.seed)).toBase64()
        } finally { plain.fill(0) }
    }

    /** null — чужой, повреждённый или поддельный. */
    fun open(blob: String, userId: String, key: AccountKey): List<AccountKey>? {
        if (!blob.startsWith(PREFIX)) return null
        val raw = blob.substring(PREFIX.length).fromBase64() ?: return null
        if (raw.size < Nacl.NONCE_BYTES) return null
        val plain = Nacl.boxOpen(raw.copyOfRange(Nacl.NONCE_BYTES, raw.size), raw.copyOf(Nacl.NONCE_BYTES), key.publicKeyBytes, key.seed)
            ?: return null
        try {
            val body = runCatching { json.decodeFromString<Body>(plain.decodeToString()) }.getOrNull() ?: return null
            if (body.v != 1 || body.userId != userId || body.keys.size > MAX_KEYS) return null
            return body.keys.map { entry -> checkedKey(entry.seed, entry.publicKey) ?: return null }
        } finally { plain.fill(0) }
    }

    companion object {
        private const val PREFIX = "KAR1:"
        const val MAX_KEYS = 200
    }
}

internal fun checkedKey(seedB64: String, publicKey: String): AccountKey? {
    val seed = seedB64.fromBase64()?.takeIf { it.size == Nacl.KEY_BYTES } ?: return null
    return AccountKey(seed).takeIf { it.publicKey == publicKey }
}

/**
 * Резервная копия под паролем: «ENC_BACKUP:v1:» + base64(salt[16] || iv[12] || AES-GCM).
 * Формат — web/src/crypto/backup.ts.
 */
class KeyBackup(private val platform: PlatformCrypto) {
    @Serializable private data class Body(val version: Int, val publicKey: String, val seed: String)

    fun open(backup: String, password: String): AccountKey {
        val raw = backup.trim().takeIf { it.startsWith(PREFIX) }?.substring(PREFIX.length)?.fromBase64()
            ?: throw KeyException("Неверный формат резервной копии")
        if (raw.size < 28 + 16) throw KeyException("Резервная копия повреждена")
        val aes = platform.pbkdf2Sha256(password, raw.copyOf(16), ITERATIONS, 32)
        val plain = platform.aesGcmDecrypt(aes, raw.copyOfRange(16, 28), raw.copyOfRange(28, raw.size))
            ?: throw KeyException("Не удалось открыть копию. Проверьте пароль")
        try {
            val body = runCatching { json.decodeFromString<Body>(plain.decodeToString()) }.getOrNull()
            if (body == null || body.version != 1) throw KeyException("Эта версия резервной копии не поддерживается")
            return checkedKey(body.seed, body.publicKey) ?: throw KeyException("Ключ в резервной копии повреждён")
        } finally { plain.fill(0) }
    }

    private companion object {
        const val PREFIX = "ENC_BACKUP:v1:"
        const val ITERATIONS = 210_000
    }
}
