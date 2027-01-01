package ru.quazarmsg.core

import ru.quazarmsg.core.chat.Opus
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Как iPhone это играет, проверяет ios/QuazarTests: здесь только разбор. */
class OpusTest {
    /** Полторы секунды гудка, записанные настоящим Chrome. */
    private val voice = File("../ios/QuazarTests/voice.webm").readBytes()

    private class Caf(bytes: ByteArray) {
        val chunks = LinkedHashMap<String, ByteBuffer>()
        init {
            val all = ByteBuffer.wrap(bytes)
            assertEquals("caff", name(all)); all.int
            while (all.hasRemaining()) { val name = name(all); val size = all.long.toInt(); chunks[name] = all.slice(all.position(), size); all.position(all.position() + size) }
        }
        private fun name(b: ByteBuffer) = ByteArray(4).also(b::get).decodeToString()
        val packets get() = chunks.getValue("pakt").getLong(0)
        val frames get() = chunks.getValue("pakt").getLong(8)
        val data get() = chunks.getValue("data").let { b -> ByteArray(b.capacity() - 4).also { b.get(4, it) } }
    }

    @Test fun fromChrome() {
        val caf = Caf(assertNotNull(Opus.toCaf(voice)))
        assertEquals(listOf("desc", "chan", "pakt", "data"), caf.chunks.keys.toList())
        assertEquals(48_000.0, caf.chunks.getValue("desc").getDouble(0))
        assertTrue(caf.frames in 55_000..90_000, "полторы секунды при 48 кГц, а вышло ${caf.frames}")
        // Оборванная запись играет до места обрыва.
        val cut = Caf(assertNotNull(Opus.toCaf(voice.copyOf(voice.size / 2))))
        assertTrue(cut.packets in 1 until caf.packets)
    }

    @Test fun fromFirefox() {
        val head = "OpusHead".encodeToByteArray() + byteArrayOf(1, 1, 0x38, 1, 0, 0, 0, 0, 0, 0, 0)
        // 20 мс речи; второй пакет длиннее 255 байт и переходит на следующую страницу.
        val first = ByteArray(40) { if (it == 0) (9 shl 3).toByte() else it.toByte() }
        val second = ByteArray(600) { if (it == 0) (9 shl 3).toByte() else 7 }
        fun page(lacing: List<Int>, body: ByteArray) = "OggS".encodeToByteArray() + ByteArray(22) + lacing.size.toByte() + lacing.map { it.toByte() }.toByteArray() + body
        val ogg = ByteArrayOutputStream().apply {
            write(page(listOf(head.size), head)); write(page(listOf(8), "OpusTags".encodeToByteArray()))
            write(page(listOf(40, 255), first + second.copyOf(255))); write(page(listOf(255, 90), second.copyOfRange(255, 600)))
        }.toByteArray()
        val caf = Caf(assertNotNull(Opus.toCaf(ogg)))
        assertEquals(2L, caf.packets)
        assertEquals(2 * 960L - 0x138, caf.frames)
        assertEquals((first + second).toList(), caf.data.toList())
    }

    @Test fun strangers() {
        assertNull(Opus.toCaf(ByteArray(0)))
        assertNull(Opus.toCaf("....ftypM4A ".encodeToByteArray()))
        assertNull(Opus.toCaf(voice.copyOf(40)))
        repeat(300) { seed -> Opus.toCaf(voice.copyOf().also { kotlin.random.Random(seed).run { repeat(20) { _ -> it[nextInt(4, it.size)] = nextInt().toByte() } } }) }
    }
}
