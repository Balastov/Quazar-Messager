package ru.quazarmsg.app;

import java.util.Locale;

/** Имя и тип сохраняемого файла: без путей и служебных символов, тип — по расширению. */
final class FileNames {
    private FileNames() {}

    static final int MAX_NAME = 120;

    /** «../отчёт:1.docx» → «отчёт_1.docx». Пустое имя → «файл». */
    static String safe(String name) {
        String value = name == null ? "" : name;
        int slash = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'));
        if (slash >= 0) value = value.substring(slash + 1);
        StringBuilder out = new StringBuilder(value.length());
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c < 0x20 || c == 0x7f || "<>:\"|?*".indexOf(c) >= 0) out.append('_');
            else out.append(c);
        }
        String clean = out.toString().trim();
        while (clean.startsWith(".")) clean = clean.substring(1);
        if (clean.isEmpty()) clean = "файл";
        if (clean.length() > MAX_NAME) {
            String ext = extension(clean);
            String tail = ext.isEmpty() || ext.length() > 10 ? "" : "." + ext;
            clean = clean.substring(0, MAX_NAME - tail.length()) + tail;
        }
        return clean;
    }

    /** Расширение без точки, строчными; нет — пустая строка. */
    static String extension(String name) {
        int dot = name == null ? -1 : name.lastIndexOf('.');
        if (dot <= 0 || dot == name.length() - 1) return "";
        return name.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    /**
     * Тип по расширению. Офисные форматы — сами: на части телефонов MimeTypeMap их не знает,
     * а без верного типа Word и «Документы» не предлагают открыть файл.
     */
    static String mime(String name, String systemGuess) {
        switch (extension(name)) {
            case "doc": return "application/msword";
            case "docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
            case "xls": return "application/vnd.ms-excel";
            case "xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
            case "ppt": return "application/vnd.ms-powerpoint";
            case "pptx": return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
            case "odt": return "application/vnd.oasis.opendocument.text";
            case "rtf": return "application/rtf";
            case "pdf": return "application/pdf";
            case "txt": return "text/plain";
            case "csv": return "text/csv";
            default:
                return systemGuess == null || systemGuess.isEmpty() ? "application/octet-stream" : systemGuess;
        }
    }
}
