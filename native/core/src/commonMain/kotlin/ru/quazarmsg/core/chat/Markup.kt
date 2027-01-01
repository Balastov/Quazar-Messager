@file:OptIn(ExperimentalObjCName::class)

package ru.quazarmsg.core.chat

import kotlin.experimental.ExperimentalObjCName
import kotlin.native.ObjCName

enum class Mark { Bold, Italic, Strike, Code, Link }

/** Кусок строки: text без знаков разметки; у ссылки text — её адрес. */
@ObjCName("TextSpan")
data class Span(val text: String, val marks: Set<Mark> = emptySet())

/** Имя для Swift своё: Block и Span в ядре есть ещё в одном месте. */
@ObjCName("TextBlock")
sealed interface Block {
    data class Paragraph(val spans: List<Span>) : Block
    data class Code(val text: String) : Block
    data class Quote(val blocks: List<Block>) : Block
    data class Items(val items: List<Item>) : Block
    /** marker — «•» или «3.»; depth — вложенность 0–4. */
    data class Item(val marker: String, val depth: Int, val spans: List<Span>)
}

/** Разметка сообщений, как на сайте (web/src/chat/markdown.ts): **жирный**, *курсив*, ~~зачёркнутый~~, `код`, цитаты, списки. */
object Markup {
    private val DELIMITERS = listOf("**" to Mark.Bold, "~~" to Mark.Strike, "*" to Mark.Italic, "_" to Mark.Italic, "~" to Mark.Strike)
    private const val FENCE = "```"
    private val LANG = Regex("^[A-Za-z0-9+#._-]{1,20}$")
    private val BULLET = Regex("^( *)[-*•] +(.*)$")
    private val ORDERED = Regex("^( *)(\\d{1,4})[.)] +(.*)$")
    private val URL = Regex("^(?:https?://|www\\.)", RegexOption.IGNORE_CASE)
    private const val MAX_DEPTH = 20

    fun parse(text: String): List<Block> = blocks(text.replace("\r\n", "\n").replace('\r', '\n').split("\n"), 0)

    /** Для списка чатов и цитат. */
    fun plain(text: String): String = parse(text).flatMap(::plain).joinToString("\n")

    private fun plain(block: Block): List<String> = when (block) {
        is Block.Paragraph -> listOf(block.spans.joinToString("") { it.text })
        is Block.Code -> listOf(block.text)
        is Block.Quote -> block.blocks.flatMap(::plain)
        is Block.Items -> block.items.map { (if (it.marker == "•") "" else it.marker + " ") + it.spans.joinToString("") { s -> s.text } }
    }

    private fun blocks(lines: List<String>, depth: Int): List<Block> {
        val out = mutableListOf<Block>()
        val paragraph = mutableListOf<String>()
        fun endParagraph() {
            val body = paragraph.dropWhile(String::isBlank).dropLastWhile(String::isBlank)
            if (body.isNotEmpty()) out += Block.Paragraph(join(body.flatMapIndexed { i, line -> (if (i > 0) listOf(Span("\n")) else emptyList()) + inline(line) }))
            paragraph.clear()
        }
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            if (line.startsWith(FENCE)) {
                endParagraph()
                val rest = line.drop(3)
                if (rest.length > 3 && rest.endsWith(FENCE)) { out += Block.Code(rest.dropLast(3)); i++; continue }
                val code = if (rest.isBlank() || LANG.matches(rest.trim())) mutableListOf() else mutableListOf(rest)
                i++
                // Незакрытый блок — до конца сообщения.
                while (i < lines.size) {
                    val end = lines[i++]
                    if (end.trimEnd().endsWith(FENCE)) { end.trimEnd().dropLast(3).takeIf { it.isNotEmpty() }?.let(code::add); break }
                    code += end
                }
                out += Block.Code(code.joinToString("\n"))
                continue
            }
            if (quoted(line) != null && depth < MAX_DEPTH) {
                endParagraph()
                val inner = mutableListOf<String>()
                while (i < lines.size) { inner += quoted(lines[i]) ?: break; i++ }
                out += Block.Quote(blocks(inner, depth + 1))
                continue
            }
            val first = item(line)
            if (first != null) {
                endParagraph()
                val bullets = first.marker == "•"
                val items = mutableListOf<Block.Item>()
                while (i < lines.size) {
                    val next = item(lines[i])?.takeIf { (it.marker == "•") == bullets } ?: break
                    items += next
                    i++
                }
                out += Block.Items(items)
                continue
            }
            paragraph += line
            i++
        }
        endParagraph()
        return out
    }

    private fun quoted(line: String): String? = when { line == ">" -> ""; line.startsWith("> ") -> line.drop(2); else -> null }

    private fun item(line: String): Block.Item? {
        BULLET.find(line)?.let { return Block.Item("•", minOf(it.groupValues[1].length / 2, 4), inline(it.groupValues[2])) }
        ORDERED.find(line)?.let { return Block.Item(it.groupValues[2] + ".", minOf(it.groupValues[1].length / 2, 4), inline(it.groupValues[3])) }
        return null
    }

    fun inline(s: String, marks: Set<Mark> = emptySet()): List<Span> {
        val out = mutableListOf<Span>()
        var i = 0
        var plain = 0
        fun flush(to: Int) { if (to > plain) out += Span(s.substring(plain, to), marks) }
        while (i < s.length) {
            if (s[i] == '`') {
                val n = ticks(s, i)
                val end = codeEnd(s, i + n, n)
                if (end > i + n) {
                    flush(i)
                    var code = s.substring(i + n, end)
                    // «`` `x` ``»: пробелы вокруг — чтобы написать кавычку внутри.
                    if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.isNotBlank()) code = code.substring(1, code.length - 1)
                    out += Span(code, marks + Mark.Code)
                    i = end + n
                    plain = i
                } else i += n
                continue
            }
            if (urlAt(s, i)) {
                // Закрывающие знаки выделения сюда не попадают, поэтому «_» в конце — часть адреса: так кончаются и коды приглашений.
                var end = i
                while (end < s.length && !space(s[end])) end++
                // Точка или скобка в конце — от предложения, а не от адреса.
                var stop = end
                while (stop > i && (s[stop - 1] in ".,;:!?»\"'" || (s[stop - 1] == ')' && '(' !in s.substring(i, stop)))) stop--
                if (stop - i > 8) {
                    flush(i)
                    out += Span(s.substring(i, stop), marks + Mark.Link)
                    plain = stop
                }
                i = maxOf(end, i + 1)
                continue
            }
            val found = DELIMITERS.firstNotNullOfOrNull { (d, mark) ->
                if (!canOpen(s, i, d)) null else findClose(s, i + d.length, d).takeIf { it >= 0 }?.let { Triple(d, mark, it) }
            }
            if (found == null) { i++; continue }
            val (d, mark, close) = found
            flush(i)
            out += inline(s.substring(i + d.length, close), marks + mark)
            i = close + d.length
            plain = i
        }
        flush(s.length)
        return join(out)
    }

    private fun join(spans: List<Span>): List<Span> = spans.fold(mutableListOf()) { out, span ->
        val last = out.lastOrNull()
        if (last != null && last.marks == span.marks && Mark.Link !in span.marks) out[out.lastIndex] = Span(last.text + span.text, span.marks) else out += span
        out
    }

    private fun word(c: Char?) = c != null && (c == '_' || c.isLetterOrDigit())
    private fun space(c: Char?) = c == null || c.isWhitespace()
    private fun ticks(s: String, from: Int): Int { var n = 0; while (s.getOrNull(from + n) == '`') n++; return n }

    private fun codeEnd(s: String, from: Int, n: Int): Int {
        var j = from
        while (j < s.length) {
            val at = s.indexOf('`', j)
            if (at < 0) return -1
            val run = ticks(s, at)
            if (run == n) return at
            j = at + run
        }
        return -1
    }

    private fun urlAt(s: String, i: Int): Boolean =
        (i == 0 || space(s[i - 1]) || s[i - 1] in "*_~(«\"'[") && (s[i] in "hHwW") && URL.containsMatchIn(s.substring(i, minOf(s.length, i + 12)))

    private fun urlEnd(s: String, from: Int): Int {
        var end = from
        while (end < s.length && !space(s[end])) end++
        while (end > from && s[end - 1] in "*_~`") end--
        return end
    }

    private fun canOpen(s: String, i: Int, d: String): Boolean {
        if (!s.startsWith(d, i)) return false
        val prev = s.getOrNull(i - 1)
        val next = s.getOrNull(i + d.length)
        return !word(prev) && !space(next) && !(d.length == 1 && (prev == d[0] || next == d[0]))
    }

    private fun canClose(s: String, i: Int, d: String): Boolean {
        if (!s.startsWith(d, i)) return false
        val prev = s.getOrNull(i - 1)
        val next = s.getOrNull(i + d.length)
        return !space(prev) && !word(next) && !(d.length == 1 && (prev == d[0] || next == d[0]))
    }

    private fun findClose(s: String, from: Int, d: String): Int {
        var j = from + 1
        while (j < s.length) {
            if (s[j] == '`') {
                val n = ticks(s, j)
                val end = codeEnd(s, j + n, n)
                j = if (end < 0) j + n else end + n
                continue
            }
            if (urlAt(s, j)) { j = maxOf(urlEnd(s, j), j + 1); continue }
            if (canClose(s, j, d)) return j
            j++
        }
        return -1
    }
}
