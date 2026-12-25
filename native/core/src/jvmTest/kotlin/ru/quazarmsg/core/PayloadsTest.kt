package ru.quazarmsg.core

import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.ImageRef
import ru.quazarmsg.core.chat.LinkPreview
import ru.quazarmsg.core.chat.Opened
import ru.quazarmsg.core.chat.Payloads
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PayloadsTest {
    private val id = "11111111-2222-3333-4444-555555555555"
    private val thumb = """{"id":"$id","key":"k","mime":"image/jpeg","w":480,"h":270}"""
    private fun file(video: String, name: String = "a.mp4") = (Payloads.open("""FILE1:{"id":"$id","key":"k","name":"$name","mime":"","size":5,"video":$video}""").content as Content.File).ref

    @Test fun video() {
        val ref = file("""{"w":1280,"h":720,"dur":4.5,"thumb":$thumb}""")
        assertEquals(listOf(1280.0, 720.0, 4.5), ref.video!!.run { listOf(w, h, dur) })
        assertEquals(480.0, ref.video!!.thumb!!.w)
    }

    /** Поле video приходит от собеседника: что бы там ни было, файл остаётся файлом. */
    @Test fun brokenVideoIsStillFile() {
        for (bad in listOf("null", "7", "[]", "{}", """{"w":"x","h":2}""", """{"w":0,"h":720}""", """{"w":1280,"h":99999}""")) assertNull(file(bad).video, bad)
        val ref = file("""{"w":1280,"h":720,"dur":-3,"thumb":{"id":"../x","key":"k","mime":"text/html","w":1,"h":1}}""")
        assertEquals(0.0, ref.video!!.dur)
        assertNull(ref.video!!.thumb)
    }

    @Test fun oldVideoIsKnownByName() {
        assertTrue(file("null", "Отпуск.MOV").isVideo)
        assertTrue(!file("null", "смета.pdf").isVideo)
    }

    @Test fun round() {
        val ref = file("""{"w":480,"h":480,"dur":12,"thumb":$thumb,"round":true}""")
        assertTrue(ref.video!!.round)
        assertEquals("🎬 Кружок 0:12", Content.File(ref).preview())
        assertTrue(!file("""{"w":480,"h":480}""").video!!.round)
    }

    @Test fun album() {
        val image = ImageRef(id, "k", "image/jpeg", 640.0, 480.0)
        assertTrue(Payloads.encodeAlbum(listOf(image), "").startsWith("IMG1:"))
        val sent = Content.Photos(listOf(image, image), "Отпуск")
        assertEquals(sent, Payloads.open(Payloads.encodeAlbum(sent.images, sent.caption)).content)
    }

    @Test fun stickers() {
        val sticker = Payloads.open(Payloads.encodeSticker("noto", "1f635_200d_1f4ab")).content as Content.Sticker
        assertEquals("noto" to "1f635_200d_1f4ab", sticker.pack to sticker.id)
        assertEquals("Стикер 😵\u200D💫", sticker.preview())
        assertEquals("Стикер ❤\uFE0F\u200D🔥", Content.Sticker("noto", "2764_fe0f_200d_1f525").preview())
        // Имя не из кодов или набор чужой: эмодзи неизвестен, но сообщение остаётся стикером.
        for (other in listOf(Content.Sticker("noto", "cat"), Content.Sticker("noto", "d83d"), Content.Sticker("my_pack", "1f602"))) assertEquals("Стикер", other.preview())
        for (bad in listOf("STK1:noto/../x", "STK1:Noto/1f602", "STK1:noto/", "STK1:noto/1f602 и текст")) assertEquals(Content.Text(bad), Payloads.open(bad).content)
    }

    /** Сообщения Звёзд: текст показываем буквально, у файла бывает подпись. */
    @Test fun starText() {
        assertEquals(Content.Text("IMG1:{}"), Payloads.open(Payloads.encodeText("IMG1:{}")).content)
        val file = file("""{"w":480,"h":480}""")
        assertEquals(Content.File(file, "Смета"), Payloads.open(Payloads.encodeFile(file, "Смета")).content)
        val link = LinkPreview("https://example.com", "Пример")
        assertEquals(Opened(Content.Text("LNK1:x"), link = link), Payloads.open(Payloads.encodeLink(Payloads.encodeText("LNK1:x"), link)))
    }
}
