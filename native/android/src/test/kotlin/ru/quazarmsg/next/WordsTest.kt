package ru.quazarmsg.next

import androidx.compose.ui.text.AnnotatedString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import ru.quazarmsg.core.api.Presence
import ru.quazarmsg.next.ui.present
import ru.quazarmsg.next.ui.Dates
import ru.quazarmsg.core.login.Phone
import ru.quazarmsg.next.ui.PhoneMask
import ru.quazarmsg.next.ui.fileSize
import ru.quazarmsg.next.ui.initials
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId

class WordsTest {
    @Test fun phoneFromAnyInput() {
        for (input in listOf("+7 (999) 123-45-67", "89991234567", "79991234567", "9991234567", "999 123 45 67")) assertEquals(input, "+79991234567", Phone.e164(Phone.clean(input)))
        assertEquals("", Phone.clean("8"))
        assertEquals("9991234567", Phone.clean("99912345678"))
        assertEquals("+447911123456", Phone.e164(Phone.clean("+44 7911 123456")))
        assertEquals("+447911123456", Phone.e164(Phone.clean("0044 7911 123456")))
        assertNull(Phone.e164(Phone.clean("999123")))
    }

    @Test fun phoneMaskKeepsCursor() {
        val shown = PhoneMask.filter(AnnotatedString("9991234567"))
        assertEquals("+7 (999) 123-45-67", shown.text.text)
        for (i in 0..10) assertEquals(i, shown.offsetMapping.transformedToOriginal(shown.offsetMapping.originalToTransformed(i)))
        for (i in 0..shown.text.length) assertTrue(shown.offsetMapping.transformedToOriginal(i) in 0..10)
    }

    @Test fun datesInWords() {
        val today = LocalDate.of(2026, 12, 23)
        assertEquals("Вчера", Dates.day(LocalDate.of(2026, 12, 22), today))
        assertEquals("1 декабря", Dates.day(LocalDate.of(2026, 12, 1), today))
        assertEquals("1 декабря 2025", Dates.day(LocalDate.of(2025, 12, 1), today))
        assertEquals(LocalDateTime.of(2026, 12, 23, 15, 0), Dates.parse("2026-12-23T12:00:00+00:00", ZoneId.of("Europe/Moscow")))
        assertEquals(LocalDateTime.of(2026, 12, 23, 15, 0), Dates.parse("2026-12-23T12:00:00", ZoneId.of("Europe/Moscow")))
        assertEquals("в сети", Dates.presence(Presence("1", true)))
    }

    @Test fun smallThings() {
        assertEquals("АВ", initials("Алиса Волкова"))
        assertEquals("BO", initials("bob"))
        assertEquals("1,5 МБ", fileSize(1_572_864))
    }

    @Test fun whoIsInTheRoom() {
        assertEquals("Игорь там", present(listOf("Игорь")))
        assertEquals("Игорь, Мария и Ольга там", present(listOf("Игорь", "Мария", "Ольга")))
        assertEquals("Игорь, Мария и ещё 4 там", present(listOf("Игорь", "Мария", "Ольга", "Пётр", "Анна", "Яна")))
        assertEquals("Игорь и ещё 1 там", present(listOf("Игорь", null)))
    }

    /** В тексте ошибок бывают данные — в отчёт он не попадает. */
    @Test fun reportHasNoErrorText() {
        val trace = Reports.trace(IllegalStateException("секрет", RuntimeException("+79990000001")))
        assertTrue("IllegalStateException" in trace && "WordsTest" in trace)
        assertFalse("секрет" in trace || "+7999" in trace)
    }
}
