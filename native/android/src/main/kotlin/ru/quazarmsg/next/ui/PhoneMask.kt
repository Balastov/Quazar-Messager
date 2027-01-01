package ru.quazarmsg.next.ui

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import ru.quazarmsg.core.login.Phone

/** Маска поверх того, что лежит в поле: правила — в [Phone]. */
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
