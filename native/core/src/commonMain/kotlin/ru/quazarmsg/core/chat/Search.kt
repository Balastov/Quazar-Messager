package ru.quazarmsg.core.chat

import ru.quazarmsg.core.api.Message

/** Поиск по тексту сообщений: все слова запроса, без учёта регистра и «ё». Как web/src/chat/search.ts. */
object Search {
    data class Part(val text: String, val hit: Boolean)
    data class Hit(val message: Message, val parts: List<Part>)

    /** Короче — нашлось бы почти всё. */
    private const val SHORTEST = 2
    private const val MOST = 100
    private const val RADIUS = 40

    fun words(query: String): List<String> = plain(query).split(SPACES).filter { it.isNotEmpty() }
    fun ready(words: List<String>): Boolean = words.joinToString(" ").length >= SHORTEST

    /** Новые первыми. messages — от старых к новым. */
    fun find(messages: List<Message>, words: List<String>): List<Hit> {
        if (!ready(words)) return emptyList()
        return messages.asReversed().asSequence().mapNotNull { m ->
            val content = Payloads.open(m.payload).content
            // В этих сообщениях текст наш, а не собеседника.
            if (content == Content.Locked || content == Content.Unsupported) return@mapNotNull null
            val text = content.preview()
            if (matches(text, words)) Hit(m, snippet(text, words)) else null
        }.take(MOST).toList()
    }

    fun matches(text: String, words: List<String>): Boolean = words.isNotEmpty() && plain(text).let { t -> words.all { it in t } }

    /** Кусок текста вокруг первого совпадения, разбитый на обычные и найденные части. */
    fun snippet(text: String, words: List<String>): List<Part> {
        val flat = text.replace(SPACES, " ")
        val first = plain(flat).let { t -> words.map { t.indexOf(it) }.filter { it >= 0 }.minOrNull() } ?: 0
        // Половинку эмодзи не оставляем ни с одного края.
        val start = maxOf(0, first - RADIUS).let { if (it > 0 && flat[it].isLowSurrogate()) it - 1 else it }
        val end = minOf(flat.length, first + RADIUS * 3).let { if (it < flat.length && flat[it].isLowSurrogate()) it + 1 else it }
        val piece = (if (start > 0) "…" else "") + flat.substring(start, end) + (if (end < flat.length) "…" else "")
        val marks = BooleanArray(piece.length)
        val t = plain(piece)
        for (word in words) {
            var i = t.indexOf(word)
            while (i >= 0) { marks.fill(true, i, i + word.length); i = t.indexOf(word, i + word.length) }
        }
        val parts = ArrayList<Part>()
        var from = 0
        for (i in 1..piece.length) if (i == piece.length || marks[i] != marks[from]) { parts += Part(piece.substring(from, i), marks[from]); from = i }
        return parts
    }

    private val SPACES = Regex("\\s+")

    /** Буква в букву: длина не меняется, и места совпадений годятся для исходного текста. */
    private fun plain(s: String): String = buildString(s.length) { s.forEach { c -> c.lowercaseChar().let { append(if (it == 'ё') 'е' else it) } } }
}
