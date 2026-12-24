package ru.quazarmsg.core.crypto

/**
 * Ключ переписки внутри ключа доступа (web/src/crypto/passkeyBackup.ts). Секрет PRF телефон отдаёт только
 * после отпечатка, и он свой у каждого ключа доступа; сервер хранит лишь шифротекст «PKB1:…».
 */
class PasskeyBackup(private val platform: PlatformCrypto) {
    /** Соль для PRF — одна на всех. */
    fun salt(): ByteArray = platform.sha256("quazar-e2e-backup-v1".encodeToByteArray())

    /** Копия привязана к аккаунту: чужой её не примет. */
    fun seal(key: AccountKey, prf: ByteArray, userId: String): String {
        val iv = platform.random(IV)
        return PREFIX + (iv + platform.aesGcmEncrypt(aesKey(prf), iv, key.seed, userId.encodeToByteArray())).toBase64()
    }

    /** null — копия от другого ключа доступа или аккаунта либо повреждена. */
    fun open(blob: String, prf: ByteArray, userId: String): AccountKey? {
        val raw = blob.takeIf { it.startsWith(PREFIX) }?.removePrefix(PREFIX)?.fromBase64()?.takeIf { it.size > IV } ?: return null
        return platform.aesGcmDecrypt(aesKey(prf), raw.copyOf(IV), raw.copyOfRange(IV, raw.size), userId.encodeToByteArray())?.takeIf { it.size == 32 }?.let(::AccountKey)
    }

    /** HKDF-SHA256 без соли; 32 байта — ровно один блок. */
    private fun aesKey(prf: ByteArray) = hmac(hmac(ByteArray(32), prf), INFO + 1)

    private fun hmac(key: ByteArray, data: ByteArray): ByteArray {
        val block = key.copyOf(64)
        fun pad(with: Int) = ByteArray(64) { (block[it].toInt() xor with).toByte() }
        return platform.sha256(pad(0x5c) + platform.sha256(pad(0x36) + data))
    }

    private companion object {
        const val PREFIX = "PKB1:"
        const val IV = 12
        val INFO = "quazar passkey backup v1".encodeToByteArray()
    }
}
