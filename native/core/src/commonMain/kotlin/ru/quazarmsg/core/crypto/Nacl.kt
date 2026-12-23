package ru.quazarmsg.core.crypto

/**
 * NaCl crypto_box / crypto_secretbox (X25519 + XSalsa20-Poly1305) — перенос эталонного TweetNaCl
 * (public domain), байт в байт как tweetnacl на сайте. Совпадение проверяет NaclTest на векторах,
 * которые выдаёт сам tweetnacl.
 */
object Nacl {
    const val KEY_BYTES = 32
    const val NONCE_BYTES = 24
    const val MAC_BYTES = 16

    private val ZERO16 = ByteArray(16)
    private val SIGMA = "expand 32-byte k".encodeToByteArray()
    private val BASE_POINT = ByteArray(32).also { it[0] = 9 }
    private val D121665 = LongArray(16).also { it[0] = 0xDB41; it[1] = 1 }

    // --- crypto_box ---

    fun publicKey(secretKey: ByteArray): ByteArray = scalarMult(secretKey, BASE_POINT)

    /** Общий ключ пары (nacl.box.before): один X25519 на собеседника вместо одного на сообщение. */
    fun sharedKey(theirPublicKey: ByteArray, mySecretKey: ByteArray): ByteArray {
        val shared = scalarMult(mySecretKey, theirPublicKey)
        return ByteArray(32).also { core(it, ZERO16, shared, hsalsa = true) }
    }

    fun box(message: ByteArray, nonce: ByteArray, theirPublicKey: ByteArray, mySecretKey: ByteArray): ByteArray =
        secretbox(message, nonce, sharedKey(theirPublicKey, mySecretKey))

    /** null — подделка, порча или чужой ключ. */
    fun boxOpen(boxed: ByteArray, nonce: ByteArray, theirPublicKey: ByteArray, mySecretKey: ByteArray): ByteArray? =
        secretboxOpen(boxed, nonce, sharedKey(theirPublicKey, mySecretKey))

    // --- crypto_secretbox: MAC[16] || шифротекст ---

    fun secretbox(message: ByteArray, nonce: ByteArray, key: ByteArray): ByteArray {
        require(nonce.size == NONCE_BYTES && key.size == KEY_BYTES)
        val stream = ByteArray(32 + message.size)
        message.copyInto(stream, 32)
        xsalsa20Xor(stream, nonce, key)
        val mac = poly1305(stream, 32, message.size, stream.copyOf(32))
        val out = ByteArray(MAC_BYTES + message.size)
        mac.copyInto(out)
        stream.copyInto(out, MAC_BYTES, 32)
        return out
    }

    fun secretboxOpen(boxed: ByteArray, nonce: ByteArray, key: ByteArray): ByteArray? {
        if (boxed.size < MAC_BYTES || nonce.size != NONCE_BYTES || key.size != KEY_BYTES) return null
        val size = boxed.size - MAC_BYTES
        val stream = ByteArray(32 + size)
        boxed.copyInto(stream, 32, MAC_BYTES)
        xsalsa20Xor(stream, nonce, key)
        val mac = poly1305(boxed, MAC_BYTES, size, stream.copyOf(32))
        // Сравнение за постоянное время.
        var diff = 0
        for (i in 0 until MAC_BYTES) diff = diff or (mac[i].toInt() xor boxed[i].toInt())
        return if (diff == 0) stream.copyOfRange(32, stream.size) else null
    }

    // --- Salsa20 ---

    private fun ld32(x: ByteArray, off: Int): Int =
        (x[off].toInt() and 0xff) or ((x[off + 1].toInt() and 0xff) shl 8) or
            ((x[off + 2].toInt() and 0xff) shl 16) or ((x[off + 3].toInt() and 0xff) shl 24)

    private fun st32(x: ByteArray, off: Int, u: Int) {
        x[off] = u.toByte()
        x[off + 1] = (u ushr 8).toByte()
        x[off + 2] = (u ushr 16).toByte()
        x[off + 3] = (u ushr 24).toByte()
    }

    /** Ядро Salsa20 (64 байта) или HSalsa20 (32 байта); input — 16 байт. */
    private fun core(out: ByteArray, input: ByteArray, k: ByteArray, hsalsa: Boolean) {
        val x = IntArray(16)
        for (i in 0 until 4) {
            x[5 * i] = ld32(SIGMA, 4 * i)
            x[1 + i] = ld32(k, 4 * i)
            x[6 + i] = ld32(input, 4 * i)
            x[11 + i] = ld32(k, 16 + 4 * i)
        }
        val start = x.copyOf()
        repeat(10) {
            quarter(x, 0, 4, 8, 12)
            quarter(x, 5, 9, 13, 1)
            quarter(x, 10, 14, 2, 6)
            quarter(x, 15, 3, 7, 11)
            quarter(x, 0, 1, 2, 3)
            quarter(x, 5, 6, 7, 4)
            quarter(x, 10, 11, 8, 9)
            quarter(x, 15, 12, 13, 14)
        }
        if (hsalsa) {
            for (i in 0 until 4) {
                st32(out, 4 * i, x[5 * i])
                st32(out, 16 + 4 * i, x[6 + i])
            }
        } else {
            for (i in 0 until 16) st32(out, 4 * i, x[i] + start[i])
        }
    }

    private fun quarter(x: IntArray, a: Int, b: Int, c: Int, d: Int) {
        x[b] = x[b] xor (x[a] + x[d]).rotateLeft(7)
        x[c] = x[c] xor (x[b] + x[a]).rotateLeft(9)
        x[d] = x[d] xor (x[c] + x[b]).rotateLeft(13)
        x[a] = x[a] xor (x[d] + x[c]).rotateLeft(18)
    }

    /** XSalsa20 на месте: ключ потока = HSalsa20(k, n[0..16]), дальше Salsa20 с n[16..24]. */
    private fun xsalsa20Xor(data: ByteArray, nonce: ByteArray, key: ByteArray) {
        val subkey = ByteArray(32)
        core(subkey, nonce.copyOf(16), key, hsalsa = true)
        val counter = ByteArray(16)
        nonce.copyInto(counter, 0, 16, 24)
        val block = ByteArray(64)
        var pos = 0
        while (pos < data.size) {
            core(block, counter, subkey, hsalsa = false)
            val n = minOf(64, data.size - pos)
            for (i in 0 until n) data[pos + i] = (data[pos + i].toInt() xor block[i].toInt()).toByte()
            pos += n
            var carry = 1
            for (i in 8 until 16) {
                carry += counter[i].toInt() and 0xff
                counter[i] = carry.toByte()
                carry = carry ushr 8
            }
        }
    }

    // --- Poly1305: 5 разрядов по 26 бит ---

    private fun u32(x: ByteArray, off: Int): Long = ld32(x, off).toLong() and 0xffffffffL

    private fun poly1305(m: ByteArray, from: Int, size: Int, key: ByteArray): ByteArray {
        val mask = 0x3ffffffL
        val r0 = u32(key, 0) and 0x3ffffff
        val r1 = (u32(key, 3) ushr 2) and 0x3ffff03
        val r2 = (u32(key, 6) ushr 4) and 0x3ffc0ff
        val r3 = (u32(key, 9) ushr 6) and 0x3f03fff
        val r4 = (u32(key, 12) ushr 8) and 0x00fffff
        val s1 = r1 * 5
        val s2 = r2 * 5
        val s3 = r3 * 5
        val s4 = r4 * 5
        var h0 = 0L
        var h1 = 0L
        var h2 = 0L
        var h3 = 0L
        var h4 = 0L
        val last = ByteArray(17)
        var pos = from
        var left = size
        while (left > 0) {
            val block: ByteArray
            val at: Int
            val high: Long
            if (left >= 16) {
                block = m
                at = pos
                high = 1L shl 24
            } else {
                last.fill(0)
                m.copyInto(last, 0, pos, pos + left)
                last[left] = 1
                block = last
                at = 0
                high = 0
            }
            h0 += u32(block, at) and mask
            h1 += (u32(block, at + 3) ushr 2) and mask
            h2 += (u32(block, at + 6) ushr 4) and mask
            h3 += (u32(block, at + 9) ushr 6) and mask
            h4 += (u32(block, at + 12) ushr 8) or high
            val d0 = h0 * r0 + h1 * s4 + h2 * s3 + h3 * s2 + h4 * s1
            var d1 = h0 * r1 + h1 * r0 + h2 * s4 + h3 * s3 + h4 * s2
            var d2 = h0 * r2 + h1 * r1 + h2 * r0 + h3 * s4 + h4 * s3
            var d3 = h0 * r3 + h1 * r2 + h2 * r1 + h3 * r0 + h4 * s4
            var d4 = h0 * r4 + h1 * r3 + h2 * r2 + h3 * r1 + h4 * r0
            d1 += d0 ushr 26
            h0 = d0 and mask
            d2 += d1 ushr 26
            h1 = d1 and mask
            d3 += d2 ushr 26
            h2 = d2 and mask
            d4 += d3 ushr 26
            h3 = d3 and mask
            h0 += (d4 ushr 26) * 5
            h4 = d4 and mask
            h1 += h0 ushr 26
            h0 = h0 and mask
            pos += 16
            left -= 16
        }
        // Полный перенос и приведение по модулю 2^130 - 5.
        h2 += h1 ushr 26; h1 = h1 and mask
        h3 += h2 ushr 26; h2 = h2 and mask
        h4 += h3 ushr 26; h3 = h3 and mask
        h0 += (h4 ushr 26) * 5; h4 = h4 and mask
        h1 += h0 ushr 26; h0 = h0 and mask
        var g0 = h0 + 5
        var g1 = h1 + (g0 ushr 26); g0 = g0 and mask
        var g2 = h2 + (g1 ushr 26); g1 = g1 and mask
        var g3 = h3 + (g2 ushr 26); g2 = g2 and mask
        val g4 = h4 + (g3 ushr 26) - (1L shl 26); g3 = g3 and mask
        val useG = (g4 shr 63).inv()
        h0 = (h0 and useG.inv()) or (g0 and useG)
        h1 = (h1 and useG.inv()) or (g1 and useG)
        h2 = (h2 and useG.inv()) or (g2 and useG)
        h3 = (h3 and useG.inv()) or (g3 and useG)
        h4 = (h4 and useG.inv()) or (g4 and useG)
        val word = 0xffffffffL
        var f = ((h0 or (h1 shl 26)) and word) + u32(key, 16)
        val out = ByteArray(16)
        st32(out, 0, f.toInt())
        f = (((h1 ushr 6) or (h2 shl 20)) and word) + u32(key, 20) + (f ushr 32)
        st32(out, 4, f.toInt())
        f = (((h2 ushr 12) or (h3 shl 14)) and word) + u32(key, 24) + (f ushr 32)
        st32(out, 8, f.toInt())
        f = (((h3 ushr 18) or (h4 shl 8)) and word) + u32(key, 28) + (f ushr 32)
        st32(out, 12, f.toInt())
        return out
    }

    // --- X25519 ---

    private fun carry(o: LongArray) {
        for (i in 0 until 16) {
            o[i] += 1L shl 16
            val c = o[i] shr 16
            if (i < 15) o[i + 1] += c - 1 else o[0] += 38 * (c - 1)
            o[i] -= c shl 16
        }
    }

    private fun swap(p: LongArray, q: LongArray, b: Int) {
        val c = (b.toLong() - 1).inv()
        for (i in 0 until 16) {
            val t = c and (p[i] xor q[i])
            p[i] = p[i] xor t
            q[i] = q[i] xor t
        }
    }

    private fun pack(n: LongArray): ByteArray {
        val m = LongArray(16)
        val t = n.copyOf()
        carry(t)
        carry(t)
        carry(t)
        repeat(2) {
            m[0] = t[0] - 0xffed
            for (i in 1 until 15) {
                m[i] = t[i] - 0xffff - ((m[i - 1] shr 16) and 1)
                m[i - 1] = m[i - 1] and 0xffff
            }
            m[15] = t[15] - 0x7fff - ((m[14] shr 16) and 1)
            val b = ((m[15] shr 16) and 1).toInt()
            m[14] = m[14] and 0xffff
            swap(t, m, 1 - b)
        }
        val o = ByteArray(32)
        for (i in 0 until 16) {
            o[2 * i] = t[i].toByte()
            o[2 * i + 1] = (t[i] shr 8).toByte()
        }
        return o
    }

    private fun add(o: LongArray, a: LongArray, b: LongArray) {
        for (i in 0 until 16) o[i] = a[i] + b[i]
    }

    private fun sub(o: LongArray, a: LongArray, b: LongArray) {
        for (i in 0 until 16) o[i] = a[i] - b[i]
    }

    /** t — рабочий буфер на 31 число: умножений тысячи на один ключ, не плодим мусор. */
    private fun mul(o: LongArray, a: LongArray, b: LongArray, t: LongArray) {
        t.fill(0)
        for (i in 0 until 16) {
            val ai = a[i]
            for (j in 0 until 16) t[i + j] += ai * b[j]
        }
        for (i in 0 until 15) t[i] += 38 * t[i + 16]
        t.copyInto(o, 0, 0, 16)
        carry(o)
        carry(o)
    }

    fun scalarMult(n: ByteArray, p: ByteArray): ByteArray {
        require(n.size == 32 && p.size == 32)
        val z = n.copyOf()
        z[31] = ((n[31].toInt() and 127) or 64).toByte()
        z[0] = (z[0].toInt() and 248).toByte()
        val x = LongArray(16) { (p[2 * it].toLong() and 0xff) or ((p[2 * it + 1].toLong() and 0xff) shl 8) }
        x[15] = x[15] and 0x7fff
        val a = LongArray(16)
        val b = x.copyOf()
        val c = LongArray(16)
        val d = LongArray(16)
        val e = LongArray(16)
        val f = LongArray(16)
        val t = LongArray(31)
        a[0] = 1
        d[0] = 1
        for (i in 254 downTo 0) {
            val r = ((z[i ushr 3].toInt() and 0xff) ushr (i and 7)) and 1
            swap(a, b, r)
            swap(c, d, r)
            add(e, a, c)
            sub(a, a, c)
            add(c, b, d)
            sub(b, b, d)
            mul(d, e, e, t)
            mul(f, a, a, t)
            mul(a, c, a, t)
            mul(c, b, e, t)
            add(e, a, c)
            sub(a, a, c)
            mul(b, a, a, t)
            sub(c, d, f)
            mul(a, c, D121665, t)
            add(a, a, d)
            mul(c, c, a, t)
            mul(a, d, f, t)
            mul(d, b, x, t)
            mul(b, e, e, t)
            swap(a, b, r)
            swap(c, d, r)
        }
        // Обратный элемент: c^(p-2).
        val inv = c.copyOf()
        for (i in 253 downTo 0) {
            mul(inv, inv, inv, t)
            if (i != 2 && i != 4) mul(inv, inv, c, t)
        }
        mul(a, a, inv, t)
        z.fill(0)
        return pack(a)
    }
}
