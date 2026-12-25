package ru.quazarmsg.core.crypto

/**
 * Код безопасности: одинаков у обоих собеседников, пока сервер не подменил ключ одному из них.
 * Те же 60 цифр и тот же QR, что на сайте (web/src/crypto/fingerprint.ts).
 */
class SafetyCode private constructor(val digits: String) {
    /** 12 чисел по 5 цифр. */
    val groups: List<String> get() = digits.chunked(5)
    val qr: String get() = PREFIX + digits
    override fun equals(other: Any?) = other is SafetyCode && other.digits == digits
    override fun hashCode() = digits.hashCode()
    override fun toString() = groups.joinToString(" ")

    companion object {
        private const val PREFIX = "QZV1:"
        private const val LENGTH = 60

        /** null — это не ключ. */
        fun of(mine: String, theirs: String, platform: PlatformCrypto): SafetyCode? {
            val keys = listOf(mine, theirs).sorted().map { key -> key.fromBase64()?.takeIf { it.size == Nacl.KEY_BYTES } ?: return null }
            val first = platform.sha256(keys[0] + keys[1])
            val bytes = first + platform.sha256(first)
            return SafetyCode((0 until LENGTH / 5).joinToString("") { group ->
                val value = (0 until 5).fold(0L) { sum, i -> (sum shl 8) or (bytes[group * 5 + i].toLong() and 0xff) }
                (value % 100_000).toString().padStart(5, '0')
            })
        }

        /** Код из чужого QR; null — это QR о чём-то другом. */
        fun parse(text: String): SafetyCode? {
            val digits = text.trim().takeIf { it.startsWith(PREFIX) }?.removePrefix(PREFIX) ?: return null
            return if (digits.length == LENGTH && digits.all { it in '0'..'9' }) SafetyCode(digits) else null
        }
    }
}
