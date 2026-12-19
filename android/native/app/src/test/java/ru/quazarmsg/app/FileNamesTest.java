package ru.quazarmsg.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class FileNamesTest {
    @Test
    public void keepsOrdinaryNames() {
        assertEquals("Договор №5 (итог).docx", FileNames.safe("Договор №5 (итог).docx"));
    }

    @Test
    public void dropsPathsAndBadCharacters() {
        assertEquals("отчёт_1.docx", FileNames.safe("../../отчёт:1.docx"));
        assertEquals("a_b.txt", FileNames.safe("C:\\tmp\\a\nb.txt"));
        assertEquals("env", FileNames.safe("..env"));
        assertEquals("файл", FileNames.safe("  "));
        assertEquals("файл", FileNames.safe(null));
    }

    @Test
    public void shortensLongNamesKeepingExtension() {
        StringBuilder longName = new StringBuilder();
        for (int i = 0; i < 300; i++) longName.append('я');
        String safe = FileNames.safe(longName + ".docx");
        assertEquals(FileNames.MAX_NAME, safe.length());
        assertTrue(safe.endsWith(".docx"));
    }

    @Test
    public void knowsOfficeTypes() {
        assertEquals("application/vnd.openxmlformats-officedocument.wordprocessingml.document", FileNames.mime("Отчёт.DOCX", null));
        assertEquals("application/msword", FileNames.mime("a.doc", "application/octet-stream"));
        assertEquals("image/png", FileNames.mime("a.png", "image/png"));
        assertEquals("application/octet-stream", FileNames.mime("noext", null));
    }
}
