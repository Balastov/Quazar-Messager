package ru.quazarmsg.app;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/**
 * Что нужно, чтобы ответить из уведомления без открытого приложения: адрес сервера, вход
 * (тот же, что у сайта в приложении), id и открытый ключ аккаунта и ключи собеседников, которым
 * сайт доверяет (quazar_trusted_keys). Секретного ключа переписки здесь нет — он не нужен:
 * ответ запечатывается на открытые ключи (ENC2).
 *
 * Пишет веб-часть (NotifyPlugin.setSession), стирает — при выходе. Лежит в no_backup: в резервную
 * копию Android вход не попадает.
 */
final class NotifySession {
    private static final String FILE = "notify-session.json";
    private static final Object LOCK = new Object();

    final String apiBase;
    final String token;
    final String userId;
    /** Открытый ключ аккаунта (base64) — для копии ответа себе; null — ключа на этом устройстве нет. */
    final String publicKey;
    /** userId → открытый ключ, который сайт уже видел и которому доверяет. */
    final JSONObject trusted;
    /**
     * Чей код сверили на сайте. Ключ остальных, если он сменился, принимаем сами — как сайт (rekeyed).
     * null — сайт старый и списка не прислал: тогда любая смена ключа останавливает ответ, как раньше.
     */
    final JSONArray verified;
    private final JSONObject raw;

    private NotifySession(JSONObject json) {
        raw = json;
        verified = json.optJSONArray("verified");
        apiBase = json.optString("apiBase", "");
        token = json.optString("token", "");
        userId = json.optString("userId", "");
        String key = json.optString("publicKey", "");
        publicKey = key.isEmpty() ? null : key;
        JSONObject keys = json.optJSONObject("trusted");
        trusted = keys == null ? new JSONObject() : keys;
    }

    boolean usable() {
        return !apiBase.isEmpty() && !token.isEmpty() && !userId.isEmpty();
    }

    String trustedKey(String userId) {
        String key = trusted.optString(userId, "");
        return key.isEmpty() ? null : key;
    }

    /** Смена ключа этого собеседника требует подтверждения в чате. */
    boolean strict(String userId) {
        if (verified == null) return true;
        for (int i = 0; i < verified.length(); i++) {
            if (userId.equals(verified.optString(i))) return true;
        }
        return false;
    }

    /** Новый ключ непроверенного собеседника принят — запоминаем, сайт при синхронизации сделает то же. */
    static void acceptKey(Context context, NotifySession session, String userId, String key) {
        try {
            session.trusted.put(userId, key);
            session.raw.put("trusted", session.trusted);
            save(context, session.raw);
        } catch (Exception ignored) {
            // Не запомнили — в следующий раз проверим ещё раз, ответ всё равно уйдёт.
        }
    }

    private static File file(Context context) {
        return new File(context.getNoBackupFilesDir(), FILE);
    }

    static NotifySession load(Context context) {
        synchronized (LOCK) {
            File file = file(context);
            if (!file.exists()) return null;
            try (FileInputStream in = new FileInputStream(file)) {
                byte[] bytes = new byte[(int) file.length()];
                int read = 0;
                while (read < bytes.length) {
                    int n = in.read(bytes, read, bytes.length - read);
                    if (n < 0) break;
                    read += n;
                }
                NotifySession session = new NotifySession(new JSONObject(new String(bytes, 0, read, StandardCharsets.UTF_8)));
                return session.usable() ? session : null;
            } catch (Exception e) {
                return null;
            }
        }
    }

    static void save(Context context, JSONObject json) throws IOException {
        synchronized (LOCK) {
            File file = file(context);
            File tmp = new File(file.getPath() + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(json.toString().getBytes(StandardCharsets.UTF_8));
            }
            if (!tmp.renameTo(file)) throw new IOException("rename");
        }
    }

    static void clear(Context context) {
        synchronized (LOCK) {
            //noinspection ResultOfMethodCallIgnored
            file(context).delete();
        }
    }
}
