package ru.quazarmsg.core.ios

import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.convert
import kotlinx.cinterop.refTo
import kotlinx.cinterop.usePinned
import platform.CoreCrypto.CCKeyDerivationPBKDF
import platform.CoreCrypto.CC_SHA256
import platform.CoreCrypto.kCCPBKDF2
import platform.CoreCrypto.kCCPRFHmacAlgSHA256
import platform.CoreCrypto.kCCSuccess
import platform.Foundation.NSData
import platform.Security.SecRandomCopyBytes
import platform.Security.errSecSuccess
import platform.Security.kSecRandomDefault
import ru.quazarmsg.core.crypto.PlatformCrypto

/** AES-256-GCM из CryptoKit: она доступна только из Swift, поэтому её передаёт приложение. Метка 16 байт — в конце. */
interface AesGcm {
    /** null — не зашифровалось: так бывает только с ключом или IV неверной длины. */
    fun seal(key: NSData, iv: NSData, plain: NSData, bound: NSData): NSData?
    /** null — неверный ключ или порча. */
    fun open(key: NSData, iv: NSData, sealed: NSData, bound: NSData): NSData?
}

/** Системная криптография iPhone и iPad. */
@OptIn(ExperimentalForeignApi::class)
class AppleCrypto(private val aes: AesGcm) : PlatformCrypto {
    override fun random(size: Int): ByteArray {
        val out = ByteArray(size)
        if (size > 0) check(SecRandomCopyBytes(kSecRandomDefault, size.convert(), out.refTo(0)) == errSecSuccess) { "Система не дала случайных чисел" }
        return out
    }

    override fun sha256(data: ByteArray): ByteArray {
        val out = UByteArray(32)
        // У пустого массива нет первого байта, на который можно показать.
        (if (data.isEmpty()) ByteArray(1) else data).usePinned { CC_SHA256(it.addressOf(0), data.size.convert(), out.refTo(0)) }
        return out.asByteArray()
    }

    override fun pbkdf2Sha256(password: String, salt: ByteArray, iterations: Int, keyBytes: Int): ByteArray {
        val out = UByteArray(keyBytes)
        val done = CCKeyDerivationPBKDF(
            kCCPBKDF2, password, password.encodeToByteArray().size.convert(), salt.asUByteArray().refTo(0), salt.size.convert(),
            kCCPRFHmacAlgSHA256, iterations.convert(), out.refTo(0), keyBytes.convert(),
        )
        check(done == kCCSuccess) { "Ключ из пароля не получился: $done" }
        return out.asByteArray()
    }

    override fun aesGcmEncrypt(key: ByteArray, iv: ByteArray, plain: ByteArray, bound: ByteArray): ByteArray =
        checkNotNull(aes.seal(key.toData(), iv.toData(), plain.toData(), bound.toData())) { "Не зашифровалось" }.toBytes()

    override fun aesGcmDecrypt(key: ByteArray, iv: ByteArray, sealed: ByteArray, bound: ByteArray): ByteArray? =
        aes.open(key.toData(), iv.toData(), sealed.toData(), bound.toData())?.toBytes()
}
