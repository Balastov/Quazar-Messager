package ru.quazarmsg.core.crypto

/**
 * Личные сообщения — тот же формат, что на сайте (web/src/crypto/message.ts):
 *  ENC1: base64(eph_pub[32] || nonce[24] || box) — только для получателя, прежний;
 *  ENC2: base64(u32be(len_r) || box_r || u32be(len_s) || box_s) — получателю и самому отправителю.
 */
class Envelope(private val platform: PlatformCrypto) {
    fun encrypt(plaintext: String, recipientPublicKey: ByteArray, senderPublicKey: ByteArray): String {
        val plain = plaintext.encodeToByteArray()
        val forRecipient = seal(plain, recipientPublicKey)
        val forSender = seal(plain, senderPublicKey)
        val out = ByteArray(8 + forRecipient.size + forSender.size)
        writeU32(out, 0, forRecipient.size)
        forRecipient.copyInto(out, 4)
        writeU32(out, 4 + forRecipient.size, forSender.size)
        forSender.copyInto(out, 8 + forRecipient.size)
        return ENC2 + out.toBase64()
    }

    private fun seal(plain: ByteArray, publicKey: ByteArray): ByteArray {
        val secret = platform.random(Nacl.KEY_BYTES)
        val nonce = platform.random(Nacl.NONCE_BYTES)
        return Nacl.publicKey(secret) + nonce + Nacl.box(plain, nonce, publicKey, secret)
    }

    companion object {
        const val ENC1 = "ENC1:"
        const val ENC2 = "ENC2:"

        fun isEncrypted(payload: String) = payload.startsWith(ENC2) || payload.startsWith(ENC1)

        /** null — ни один из ключей не подошёл или сообщение повреждено. */
        fun decrypt(payload: String, secretKeys: List<ByteArray>): String? {
            val boxes = boxes(payload) ?: return null
            for (key in secretKeys) for (box in boxes) open(box, key)?.let { return it }
            return null
        }

        private fun boxes(payload: String): List<ByteArray>? {
            if (payload.startsWith(ENC1)) return payload.substring(ENC1.length).fromBase64()?.let(::listOf)
            if (!payload.startsWith(ENC2)) return null
            val raw = payload.substring(ENC2.length).fromBase64() ?: return null
            if (raw.size < 8) return null
            val sizeR = readU32(raw, 0)
            if (sizeR <= 0 || 8L + sizeR > raw.size) return null
            val sizeS = readU32(raw, 4 + sizeR.toInt())
            val startS = 8 + sizeR.toInt()
            if (sizeS <= 0 || startS + sizeS != raw.size.toLong()) return null
            return listOf(raw.copyOfRange(4, 4 + sizeR.toInt()), raw.copyOfRange(startS, raw.size))
        }

        private fun open(blob: ByteArray, secretKey: ByteArray): String? {
            if (blob.size < 56) return null
            return Nacl.boxOpen(blob.copyOfRange(56, blob.size), blob.copyOfRange(32, 56), blob.copyOf(32), secretKey)?.utf8OrNull()
        }

        private fun writeU32(out: ByteArray, at: Int, value: Int) {
            for (i in 0 until 4) out[at + i] = (value ushr (24 - 8 * i)).toByte()
        }

        private fun readU32(raw: ByteArray, at: Int): Long =
            (0 until 4).fold(0L) { acc, i -> (acc shl 8) or (raw[at + i].toLong() and 0xff) }
    }
}
