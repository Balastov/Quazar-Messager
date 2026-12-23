package ru.quazarmsg.next.ui

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation

/**
 * Номер телефона. В поле лежат либо до 10 цифр российского номера без +7, либо «+» и номер другой
 * страны; маску рисует [PhoneMask]. Правила — web/src/utils/phone.ts.
 */
object Phone {
    private const val MAX_DIGITS = 15

    fun clean(input: String): String {
        val text = input.trim().let { if (it.startsWith("00")) "+" + it.drop(2) else it }
        val digits = text.filter { it in '0'..'9' }
        if (text.startsWith("+") && digits.firstOrNull() != '7') return "+" + digits.take(MAX_DIGITS)
        // 8… и 7… в начале — это код страны, а не часть номера.
        val withCode = text.startsWith("+") || (digits.firstOrNull() in setOf('7', '8') && (digits.length > 10 || digits.length == 1))
        val local = if (withCode) digits.drop(1) else digits
        return local.take(10)
    }

    /** null — номер ещё не набран целиком. Точную проверку делает сервер. */
    fun e164(value: String): String? = when {
        value.startsWith("+") -> value.takeIf { it.length in 9..MAX_DIGITS + 1 }
        else -> value.takeIf { it.length == 10 }?.let { "+7$it" }
    }

    fun isForeign(e164: String) = !e164.startsWith("+7")

    fun display(e164: String): String = if (isForeign(e164) || e164.length != 12) e164 else mask(e164.drop(2))

    fun mask(local: String): String = buildString {
        append("+7")
        local.forEachIndexed { i, digit ->
            append(when (i) { 0 -> " ("; 3 -> ") "; 6, 8 -> "-"; else -> "" })
            append(digit)
        }
    }
}

object PhoneMask : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        if (text.startsWith("+") || text.isEmpty()) return TransformedText(text, OffsetMapping.Identity)
        // ends[i] — где кончаются первые i цифр.
        val ends = IntArray(text.length + 1) { Phone.mask(text.text.take(it)).length }
        return TransformedText(AnnotatedString(Phone.mask(text.text)), object : OffsetMapping {
            override fun originalToTransformed(offset: Int) = ends[offset]
            override fun transformedToOriginal(offset: Int) = ends.indexOfLast { it <= offset }.coerceAtLeast(0)
        })
    }
}
