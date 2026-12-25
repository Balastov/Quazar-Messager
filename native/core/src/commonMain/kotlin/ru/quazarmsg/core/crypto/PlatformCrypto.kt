package ru.quazarmsg.core.crypto

import kotlin.io.encoding.Base64

/** То, что даёт система: случайность, SHA-256 и расшифровка резервной копии (на Apple — CryptoKit). */
interface PlatformCrypto {
    fun random(size: Int): ByteArray
    fun sha256(data: ByteArray): ByteArray
    fun pbkdf2Sha256(password: String, salt: ByteArray, iterations: Int, keyBytes: Int): ByteArray
    /** AES-256-GCM, метка 16 байт в конце. bound — к чему привязан шифротекст (AAD). */
    fun aesGcmEncrypt(key: ByteArray, iv: ByteArray, plain: ByteArray, bound: ByteArray = byteArrayOf()): ByteArray
    /** null — неверный ключ или порча. */
    fun aesGcmDecrypt(key: ByteArray, iv: ByteArray, sealed: ByteArray, bound: ByteArray = byteArrayOf()): ByteArray?
}

fun ByteArray.toBase64(): String = Base64.encode(this)
/** Строгий base64; null — не base64. */
fun String.fromBase64(): ByteArray? = try { Base64.decode(this) } catch (_: IllegalArgumentException) { null }
fun ByteArray.toHex(): String = joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
/** UTF-8 или null, если байты — не текст. */
internal fun ByteArray.utf8OrNull(): String? =
    try { decodeToString(throwOnInvalidSequence = true) } catch (_: CharacterCodingException) { null }
