package ru.quazarmsg.core

import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.chat.Search
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SearchTest {
    private fun marked(text: String, query: String) = Search.snippet(text, Search.words(query)).joinToString("") { if (it.hit) "[${it.text}]" else it.text }

    @Test fun allWordsInAnyOrderAndCase() {
        val words = Search.words("  ЁЛКА  купить ")
        assertTrue(Search.matches("Надо купить елку? Ёлка уже есть", words))
        assertFalse(Search.matches("Ёлка уже есть", words))
        assertFalse(Search.matches("что угодно", Search.words("  ")))
    }

    @Test fun snippetMarksWhatWasFound() {
        assertEquals("Нарядная [Ёлк]а и [елк]и", marked("Нарядная Ёлка\n и  елки", "елк"))
        val long = "а".repeat(100) + " встреча " + "б".repeat(200)
        val cut = marked(long, "встреча")
        assertTrue(cut.startsWith("…") && cut.endsWith("…") && "[встреча]" in cut, cut)
        // Граница куска приходится на середину эмодзи.
        for (shift in 0..1) assertFalse(marked("я".repeat(shift) + "😂".repeat(60) + "дом" + "😂".repeat(80), "дом").replace("[", "").replace("]", "").replace("…", "").let { t ->
            t.indices.any { t[it].isHighSurrogate() && t.getOrNull(it + 1)?.isLowSurrogate() != true || t[it].isLowSurrogate() && t.getOrNull(it - 1)?.isHighSurrogate() != true }
        })
        // «İ» по правилам языка становится двумя буквами — места совпадений не должны съехать.
        assertEquals("İİ [дом]", marked("İİ дом", "дом"))
    }

    @Test fun findsNewestFirstAndSkipsOwnWords() {
        fun message(id: String, payload: String) = Message(id = id, chatId = "c", senderId = "u", payload = payload, createdAt = "2026-12-24T10:00:00Z")
        val list = listOf(message("1", "Сообщение раз"), message("2", "ENC2:абв"), message("3", "**Сообщение** два"), message("4", "STK1:noto/1f602"))
        assertEquals(listOf("3", "1"), Search.find(list, Search.words("сообщение")).map { it.message.id })
        assertEquals(listOf("4"), Search.find(list, Search.words("стикер")).map { it.message.id })
        assertEquals(emptyList(), Search.find(list, Search.words("с")))
    }
}
