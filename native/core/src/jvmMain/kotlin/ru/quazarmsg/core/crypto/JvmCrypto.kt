package ru.quazarmsg.core.crypto

import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/** Системная криптография JVM и Android. */
object JvmCrypto : PlatformCrypto {
    private val random = SecureRandom()

    override fun random(size: Int) = ByteArray(size).also(random::nextBytes)
    override fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

    override fun pbkdf2Sha256(password: String, salt: ByteArray, iterations: Int, keyBytes: Int): ByteArray {
        val spec = PBEKeySpec(password.toCharArray(), salt, iterations, keyBytes * 8)
        try {
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
        } finally { spec.clearPassword() }
    }

    override fun aesGcmEncrypt(key: ByteArray, iv: ByteArray, plain: ByteArray, bound: ByteArray): ByteArray = cipher(Cipher.ENCRYPT_MODE, key, iv, bound).doFinal(plain)

    override fun aesGcmDecrypt(key: ByteArray, iv: ByteArray, sealed: ByteArray, bound: ByteArray): ByteArray? =
        try { cipher(Cipher.DECRYPT_MODE, key, iv, bound).doFinal(sealed) } catch (_: GeneralSecurityException) { null }

    private fun cipher(mode: Int, key: ByteArray, iv: ByteArray, bound: ByteArray): Cipher =
        Cipher.getInstance("AES/GCM/NoPadding").apply { init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv)); updateAAD(bound) }
}
