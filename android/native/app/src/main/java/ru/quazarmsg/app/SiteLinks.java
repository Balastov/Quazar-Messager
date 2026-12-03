package ru.quazarmsg.app;

import java.net.URI;
import java.util.regex.Pattern;

/**
 * Ссылки на quazar-msg.ru, которые открываются в приложении (App Links, см. AndroidManifest.xml):
 * приглашение в Звезду, гостевая ссылка, QR подключения устройства, ссылки из уведомлений (/?star=…).
 * Те же правила, что у сайта (web/src/platform/appLinks.ts) и десктопа (desktop/src/policy.cjs).
 */
final class SiteLinks {
    static final String SITE = "https://quazar-msg.ru";
    private static final Pattern PATH =
        Pattern.compile("^/(?:invite/[A-Za-z0-9_-]{1,64}/?|guest/[A-Za-z0-9_-]{1,64}/?|connect)?$");

    private SiteLinks() {}

    /** Полный адрес для WebView или null, если это не наша ссылка. */
    static String url(String value) {
        if (value == null || value.length() > 4096) return null;
        try {
            URI uri = new URI(value);
            if (!"https".equals(uri.getScheme()) || !"quazar-msg.ru".equals(uri.getHost())
                || uri.getRawUserInfo() != null || uri.getPort() != -1) return null;
            String path = uri.getRawPath() == null || uri.getRawPath().isEmpty() ? "/" : uri.getRawPath();
            if (!PATH.matcher(path).matches()) return null;
            String query = uri.getRawQuery(), fragment = uri.getRawFragment();
            return SITE + path + (query == null ? "" : "?" + query) + (fragment == null ? "" : "#" + fragment);
        } catch (Exception e) {
            return null;
        }
    }

    /** Путь со строкой запроса — его открывает сам сайт (window.quazarOpenLink). */
    static String path(String url) {
        return url.substring(SITE.length());
    }
}
