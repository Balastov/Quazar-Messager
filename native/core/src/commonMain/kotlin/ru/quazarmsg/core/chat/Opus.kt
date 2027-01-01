package ru.quazarmsg.core.chat

/**
 * Голосовые, записанные сайтом, — Opus в WebM (Chrome) или в Ogg (Firefox). iPhone играет Opus только в CAF, поэтому
 * перекладываем: сам звук не меняется, меняется обёртка.
 */
object Opus {
    /** null — внутри не Opus или файл повреждён: пусть система пробует сама. */
    fun toCaf(file: ByteArray): ByteArray? = try {
        when {
            file.starts(0x1a, 0x45, 0xdf, 0xa3) -> webm(file)
            file.starts('O'.code, 'g'.code, 'g'.code, 'S'.code) -> ogg(file)
            else -> null
        }?.takeIf { it.packets.isNotEmpty() && it.head.size >= 12 && it.head.decodeToString(0, 8) == "OpusHead" }?.caf()
    } catch (_: IndexOutOfBoundsException) { null } catch (_: IllegalArgumentException) { null }

    private class Sound(val head: ByteArray, val packets: List<ByteArray>)

    private fun ByteArray.starts(vararg bytes: Int) = size >= bytes.size && bytes.indices.all { at(it) == bytes[it] }
    private fun ByteArray.at(i: Int) = this[i].toInt() and 0xff

    // --- WebM ---

    /** Внутрь этих элементов заходим; длина у них бывает не указана. */
    private val INSIDE = setOf(0x18538067L, 0x1F43B675L, 0x1654AE6BL, 0xAEL, 0xA0L)

    private fun webm(f: ByteArray): Sound {
        var head = ByteArray(0)
        val packets = ArrayList<ByteArray>()
        var i = 0
        while (i < f.size) {
            val idLength = f.at(i).countLeadingZeroBits() - 23
            require(idLength in 1..4)
            var id = 0L
            repeat(idLength) { id = id shl 8 or f.at(i++).toLong() }
            val sizeLength = f.at(i).countLeadingZeroBits() - 23
            require(sizeLength in 1..8)
            var size = (f.at(i++) and (0xff shr sizeLength)).toLong()
            repeat(sizeLength - 1) { size = size shl 8 or f.at(i++).toLong() }
            if (id in INSIDE) continue
            // Запись оборвали на полуслове: играем то, что дошло целиком.
            if (size > f.size - i) break
            val end = i + size.toInt()
            when (id) {
                0x63A2L -> head = f.copyOfRange(i, end)
                0xA3L, 0xA1L -> {
                    val track = f.at(i).countLeadingZeroBits() - 23
                    // Несколько пакетов в одном блоке браузеры для звука не пишут.
                    require(f.at(i + track + 2) and 0x06 == 0)
                    if (end > i + track + 3) packets += f.copyOfRange(i + track + 3, end)
                }
            }
            i = end
        }
        return Sound(head, packets)
    }

    // --- Ogg ---

    private fun ogg(f: ByteArray): Sound {
        val packets = ArrayList<ByteArray>()
        var open = ByteArray(0)
        var i = 0
        while (i + 27 <= f.size && f[i] == 'O'.code.toByte()) {
            val segments = f.at(i + 26)
            var at = i + 27 + segments
            for (s in 0 until segments) {
                val length = f.at(i + 27 + s)
                if (at + length > f.size) break
                open += f.copyOfRange(at, at + length)
                at += length
                if (length < 255) { packets += open; open = ByteArray(0) }
            }
            i = at
        }
        // Первые два — заголовок и подписи.
        return Sound(packets.firstOrNull() ?: ByteArray(0), packets.drop(2).filter { it.isNotEmpty() })
    }

    // --- CAF ---

    /** Сколько отсчётов (48 кГц) в пакете: RFC 6716, раздел 3.1. */
    private fun frames(packet: ByteArray): Int {
        val config = packet.at(0) shr 3
        val one = when { config < 12 -> intArrayOf(480, 960, 1920, 2880)[config and 3]; config < 16 -> intArrayOf(480, 960)[config and 1]; else -> intArrayOf(120, 240, 480, 960)[config and 3] }
        return one * when (packet.at(0) and 3) { 0 -> 1; 3 -> packet.at(1) and 0x3f; else -> 2 }
    }

    private class Out {
        private var bytes = ByteArray(1024); private var size = 0
        fun byte(v: Int) { if (size == bytes.size) bytes = bytes.copyOf(size * 2); bytes[size++] = v.toByte() }
        fun all(v: ByteArray) { while (size + v.size > bytes.size) bytes = bytes.copyOf(bytes.size * 2); v.copyInto(bytes, size); size += v.size }
        fun name(v: String) = all(v.encodeToByteArray())
        fun int(v: Int) { for (s in 24 downTo 0 step 8) byte(v ushr s) }
        fun long(v: Long) { int((v ushr 32).toInt()); int(v.toInt()) }
        fun varint(v: Int) { for (s in 28 downTo 7 step 7) if (v ushr s != 0) byte(v ushr s and 0x7f or 0x80); byte(v and 0x7f) }
        fun done() = bytes.copyOf(size)
    }

    private fun Sound.caf(): ByteArray {
        val lengths = packets.map(::frames)
        val same = lengths.distinct().singleOrNull()
        val channels = head.at(9)
        require(channels in 1..2)
        // Разгон кодека: эти отсчёты не звучат.
        val skip = head.at(10) or (head.at(11) shl 8)
        val sizes = Out().apply { packets.forEachIndexed { i, p -> varint(p.size); if (same == null) varint(lengths[i]) } }.done()
        return Out().apply {
            name("caff"); int(0x00010000)
            name("desc"); long(32)
            long(48_000.0.toRawBits()); name("opus"); int(0); int(0); int(same ?: 0); int(channels); int(0)
            name("chan"); long(12)
            int(if (channels == 1) 100 shl 16 or 1 else 101 shl 16 or 2); int(0); int(0)
            name("pakt"); long(24L + sizes.size)
            long(packets.size.toLong()); long((lengths.sumOf { it.toLong() } - skip).coerceAtLeast(0)); int(skip); int(0); all(sizes)
            name("data"); long(4L + packets.sumOf { it.size.toLong() }); int(0)
            packets.forEach(::all)
        }.done()
    }
}
