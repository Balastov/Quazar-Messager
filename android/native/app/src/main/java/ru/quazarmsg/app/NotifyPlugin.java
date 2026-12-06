package ru.quazarmsg.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.util.Base64;

import androidx.core.app.Person;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Связь сайта с нативными уведомлениями и «Поделиться»:
 * - setSession — вход и ключи для ответа из уведомления (NotifySession);
 * - clearSession — вышли из аккаунта: забыть вход, убрать уведомления и ярлыки чатов;
 * - setShareTargets — частые чаты: ярлыки «Поделиться» (Direct Share) и «Разговоры» в шторке;
 * - cancel — чат открыли в приложении: его уведомление больше не нужно.
 */
@CapacitorPlugin(name = "QuazarNotify")
public class NotifyPlugin extends Plugin {
    static final String SHARE_CATEGORY = "ru.quazarmsg.app.category.SHARE_TARGET";
    static final String OPEN_CHAT = "ru.quazarmsg.app.OPEN_CHAT";
    private static final String PREFS = "quazar-share-targets";
    private static final int MAX_TARGETS = 8;

    @PluginMethod
    public void setSession(PluginCall call) {
        String apiBase = call.getString("apiBase", "");
        String token = call.getString("token", "");
        String userId = call.getString("userId", "");
        if (!sameOrigin(apiBase) || token.isEmpty() || userId.isEmpty()) {
            call.reject("bad session");
            return;
        }
        try {
            JSONObject json = new JSONObject();
            json.put("apiBase", apiBase.replaceAll("/+$", ""));
            json.put("token", token);
            json.put("userId", userId);
            String publicKey = call.getString("publicKey", "");
            if (publicKey != null && !publicKey.isEmpty()) json.put("publicKey", publicKey);
            JSObject trusted = call.getObject("trusted", new JSObject());
            json.put("trusted", trusted == null ? new JSONObject() : trusted);
            // Сайт старше этой сборки списка не шлёт — тогда NotifySession строже (любая смена ключа — стоп).
            JSArray verified = call.getArray("verified", null);
            if (verified != null) json.put("verified", verified);
            NotifySession.save(getContext(), json);
            call.resolve();
        } catch (Exception e) {
            call.reject("save failed");
        }
    }

    @PluginMethod
    public void clearSession(PluginCall call) {
        Context context = getContext();
        NotifySession.clear(context);
        MessageNotifications.cancelAll(context);
        removeShortcuts(context);
        call.resolve();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String key = call.getString("key", "");
        if (key != null && !key.isEmpty()) {
            MessageNotifications.cancel(getContext(), key);
            // Чат открыли — Android поднимет его выше в «Поделиться».
            if (key.startsWith("chat:")) reportUsed(getContext(), key);
        }
        call.resolve();
    }

    /** [{chatId, name, icon: base64 PNG}] — по убыванию «свежести»; первые MAX_TARGETS. */
    @PluginMethod
    public void setShareTargets(PluginCall call) {
        Context context = getContext();
        JSArray targets = call.getArray("targets", new JSArray());
        List<ShortcutInfoCompat> shortcuts = new ArrayList<>();
        Set<String> ids = new HashSet<>();
        int limit = Math.min(MAX_TARGETS, ShortcutManagerCompat.getMaxShortcutCountPerActivity(context));
        try {
            for (int i = 0; i < targets.length() && shortcuts.size() < limit; i++) {
                JSONObject target = targets.optJSONObject(i);
                if (target == null) continue;
                String chatId = target.optString("chatId", "");
                String name = target.optString("name", "").trim();
                if (chatId.isEmpty() || name.isEmpty() || !ids.add("chat:" + chatId)) continue;
                IconCompat icon = icon(context, target.optString("icon", ""));
                Intent open = new Intent(context, MainActivity.class)
                    .setAction(OPEN_CHAT)
                    .putExtra("google.message_id", "quazar-shortcut-" + chatId)
                    .putExtra("kind", "message")
                    .putExtra("chatId", chatId);
                shortcuts.add(new ShortcutInfoCompat.Builder(context, "chat:" + chatId)
                    .setShortLabel(name.length() > 24 ? name.substring(0, 23) + "…" : name)
                    .setLongLabel(name)
                    .setIcon(icon)
                    .setIntent(open)
                    .setLongLived(true)
                    .setRank(shortcuts.size())
                    .setPerson(new Person.Builder().setName(name).setKey("chat:" + chatId).setIcon(icon).build())
                    .setCategories(Collections.singleton(SHARE_CATEGORY))
                    .build());
            }
            ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts);
            // Ушедшие из списка чаты (вышли из группы, удалили) — убрать и из «Разговоров».
            Set<String> gone = new HashSet<>(prefs(context).getStringSet("ids", new HashSet<>()));
            gone.removeAll(ids);
            if (!gone.isEmpty()) ShortcutManagerCompat.removeLongLivedShortcuts(context, new ArrayList<>(gone));
            prefs(context).edit().putStringSet("ids", ids).apply();
            call.resolve();
        } catch (Exception e) {
            // Ограничение частоты обновлений ярлыков и т. п. — попробуем в следующий раз.
            call.reject("shortcuts failed");
        }
    }

    /** Чатом пользовались (открыли, ответили, поделились) — для порядка в окне «Поделиться». */
    static void reportUsed(Context context, String shortcutId) {
        try {
            ShortcutManagerCompat.reportShortcutUsed(context, shortcutId);
        } catch (Exception ignored) {
            // Такого ярлыка нет — нечего отмечать.
        }
    }

    private static void removeShortcuts(Context context) {
        try {
            Set<String> ids = prefs(context).getStringSet("ids", new HashSet<>());
            ShortcutManagerCompat.removeAllDynamicShortcuts(context);
            if (!ids.isEmpty()) ShortcutManagerCompat.removeLongLivedShortcuts(context, new ArrayList<>(ids));
        } catch (Exception ignored) {
            // Нечего убирать.
        }
        prefs(context).edit().clear().apply();
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static IconCompat icon(Context context, String base64) {
        if (base64 != null && !base64.isEmpty()) {
            try {
                String data = base64.startsWith("data:") ? base64.substring(base64.indexOf(',') + 1) : base64;
                byte[] bytes = Base64.decode(data, Base64.DEFAULT);
                if (bytes.length <= 512 * 1024) {
                    Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                    if (bitmap != null) return IconCompat.createWithAdaptiveBitmap(bitmap);
                }
            } catch (Exception ignored) {
                // Картинка битая — значок приложения.
            }
        }
        return IconCompat.createWithResource(context, R.mipmap.ic_launcher);
    }

    /** Вход отдаём только на адрес того же сайта, что открыт в приложении. */
    private boolean sameOrigin(String apiBase) {
        if (apiBase == null || apiBase.isEmpty() || getBridge() == null) return false;
        Uri api = Uri.parse(apiBase);
        Uri server = Uri.parse(getBridge().getServerUrl());
        if (api.getScheme() == null || api.getHost() == null || server.getScheme() == null) return false;
        if (!"https".equals(api.getScheme()) && !"http".equals(server.getScheme())) return false;
        return api.getScheme().equals(server.getScheme())
            && api.getHost().equals(server.getHost())
            && api.getPort() == server.getPort();
    }
}
