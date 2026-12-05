package ru.quazarmsg.app;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Bundle;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;
import androidx.core.app.RemoteInput;
import androidx.core.content.ContextCompat;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;

/**
 * Уведомления о сообщениях, которые строит само приложение (сервер присылает данные — fcm.py,
 * NATIVE_MESSAGES_VERSION): переписка чата одной карточкой (последние сообщения), «Ответить»
 * прямо в шторке и «Прочитано». Нажатие открывает чат так же, как уведомление Firebase раньше
 * (extras с google.message_id разбирает плагин уведомлений → web/src/platform/androidPush.ts).
 */
final class MessageNotifications {
    static final String EXTRA_KEY = "ru.quazarmsg.app.notify.KEY";
    static final String EXTRA_DATA = "ru.quazarmsg.app.notify.DATA";
    static final String REPLY_INPUT = "reply";
    private static final String HISTORY = "quazar-notify-history";
    private static final int MAX_LINES = 6;
    private static final int ID = 1;
    /** Сколько показывать отправленный ответ, прежде чем убрать карточку (вызывается не из главного потока). */
    private static final long REPLIED_LINGER_MS = 1500;

    private MessageNotifications() {}

    /** Ключ переписки: чат — «chat:<id>» (он же id ярлыка для «Поделиться»), Спутник — «star:<id>». */
    static String key(Map<String, String> data) {
        String kind = data.get("kind");
        if ("message".equals(kind) && notEmpty(data.get("chatId"))) return "chat:" + data.get("chatId");
        if ("star".equals(kind) && notEmpty(data.get("channelId"))) return "star:" + data.get("channelId");
        return null;
    }

    static boolean handles(Map<String, String> data) {
        return key(data) != null;
    }

    static void show(Context context, Map<String, String> data) {
        NotificationChannels.ensure(context);
        String key = key(data);
        if (key == null) return;
        Bundle bundle = new Bundle();
        for (Map.Entry<String, String> entry : data.entrySet()) bundle.putString(entry.getKey(), entry.getValue());
        JSONObject line = new JSONObject();
        try {
            line.put("sender", firstNonEmpty(data.get("sender"), data.get("title"), "Quazar"));
            line.put("senderId", firstNonEmpty(data.get("senderId"), data.get("sender"), ""));
            line.put("body", firstNonEmpty(data.get("body"), "Новое сообщение"));
            line.put("at", parseTime(data.get("sentAt")));
        } catch (Exception ignored) {
            return;
        }
        post(context, key, bundle, append(context, key, line), null, false);
    }

    /** Ответ не ушёл — та же карточка, тихо, с причиной (текст ответа человек наберёт снова). */
    static void failed(Context context, String key, Bundle data, String reason) {
        post(context, key, data, history(context, key), "Не отправлено: " + reason, true);
    }

    /**
     * Ответ ушёл. Android ждёт, что приложение обновит карточку после ответа из шторки (иначе
     * система может держать её с крутилкой) — показываем ответ и тут же убираем: ответил — прочитал.
     */
    static void replied(Context context, String key, Bundle data, String text) {
        JSONArray lines = history(context, key);
        try {
            lines.put(new JSONObject().put("sender", "Вы").put("senderId", "me").put("body", text).put("at", System.currentTimeMillis()));
        } catch (Exception ignored) {
            // Без строки ответа — просто обновим.
        }
        post(context, key, data, lines, null, true);
        // Снимаем не сразу: пока шторка «отправляет», снятую карточку система оставляет висеть.
        try {
            Thread.sleep(REPLIED_LINGER_MS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        cancel(context, key);
    }

    static void cancel(Context context, String key) {
        NotificationManagerCompat.from(context).cancel(key, ID);
        prefs(context).edit().remove(key).apply();
    }

    static void forget(Context context, String key) {
        prefs(context).edit().remove(key).apply();
    }

    static void cancelAll(Context context) {
        SharedPreferences prefs = prefs(context);
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        for (String key : prefs.getAll().keySet()) manager.cancel(key, ID);
        prefs.edit().clear().apply();
    }

    // --- Карточка --------------------------------------------------------------------------

    private static void post(Context context, String key, Bundle data, JSONArray history, String note, boolean quiet) {
        boolean star = "star".equals(data.getString("kind"));
        String chatType = data.getString("chatType", "direct");
        boolean group = star || "group".equals(chatType);

        Person me = new Person.Builder().setName("Вы").setKey("me").build();
        NotificationCompat.MessagingStyle style = new NotificationCompat.MessagingStyle(me);
        String title = star
            ? "#" + firstNonEmpty(data.getString("channelName"), "Спутник") + (notEmpty(data.getString("starName")) ? " · " + data.getString("starName") : "")
            : "group".equals(chatType) ? firstNonEmpty(data.getString("chatName"), data.getString("title"), "Группа") : null;
        if (title != null) style.setConversationTitle(title);
        style.setGroupConversation(group);
        long last = System.currentTimeMillis();
        for (int i = 0; i < history.length(); i++) {
            JSONObject line = history.optJSONObject(i);
            if (line == null) continue;
            last = line.optLong("at", last);
            // Свой ответ — от «Вы» (null): Android подпишет его как сообщение пользователя.
            Person sender = "me".equals(line.optString("senderId")) ? null : new Person.Builder()
                .setName(line.optString("sender", "Quazar"))
                .setKey(line.optString("senderId", line.optString("sender", "")))
                .build();
            style.addMessage(new NotificationCompat.MessagingStyle.Message(line.optString("body", ""), last, sender));
        }
        if (note != null) {
            style.addMessage(note, System.currentTimeMillis(), new Person.Builder().setName("Quazar").setKey("quazar").build());
        }

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, NotificationChannels.MESSAGES)
            .setSmallIcon(R.drawable.ic_stat_quazar)
            .setColor(ContextCompat.getColor(context, R.color.quazar_accent))
            .setStyle(style)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setOnlyAlertOnce(quiet)
            .setWhen(last)
            .setShowWhen(true)
            .setContentIntent(openIntent(context, key, data))
            .setDeleteIntent(actionIntent(context, ReplyReceiver.ACTION_DISMISS, key, data, 3, false));

        NotifySession session = NotifySession.load(context);
        if (canReply(session, data)) {
            RemoteInput input = new RemoteInput.Builder(REPLY_INPUT).setLabel("Сообщение").build();
            builder.addAction(new NotificationCompat.Action.Builder(R.drawable.ic_stat_quazar, "Ответить",
                actionIntent(context, ReplyReceiver.ACTION_REPLY, key, data, 1, true))
                .addRemoteInput(input)
                .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
                .setShowsUserInterface(false)
                .setAllowGeneratedReplies(true)
                .build());
        }
        if (session != null) {
            builder.addAction(new NotificationCompat.Action.Builder(R.drawable.ic_stat_quazar, "Прочитано",
                actionIntent(context, ReplyReceiver.ACTION_READ, key, data, 2, false))
                .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
                .setShowsUserInterface(false)
                .build());
        }
        // Чат есть в ярлыках («Поделиться») — Android покажет карточку в разделе «Разговоры».
        if (!star && hasShortcut(context, key)) builder.setShortcutId(key);

        try {
            NotificationManagerCompat.from(context).notify(key, ID, builder.build());
        } catch (SecurityException ignored) {
            // Уведомления запрещены в настройках Android — показать нечего.
        }
    }

    static boolean canReply(NotifySession session, Bundle data) {
        if (session == null) return false;
        if ("star".equals(data.getString("kind"))) return notEmpty(data.getString("starId"));
        String chatType = data.getString("chatType", "direct");
        if ("group".equals(chatType) || "support".equals(chatType)) return true;
        // Личный чат: ответ шифруется на ключ собеседника и свой — без своего ключа нельзя.
        return "direct".equals(chatType) && session.publicKey != null && notEmpty(data.getString("senderId"));
    }

    private static boolean hasShortcut(Context context, String key) {
        try {
            for (ShortcutInfoCompat shortcut : ShortcutManagerCompat.getDynamicShortcuts(context)) {
                if (key.equals(shortcut.getId())) return true;
            }
        } catch (Exception ignored) {
            // Нет ярлыков — обычная карточка.
        }
        return false;
    }

    private static PendingIntent openIntent(Context context, String key, Bundle data) {
        Intent intent = new Intent(context, MainActivity.class)
            .setAction("ru.quazarmsg.app.OPEN." + key)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        for (String name : data.keySet()) intent.putExtra(name, data.getString(name));
        // Так нажатие на уведомление Firebase отдаёт плагин уведомлений — сайт откроет чат как раньше.
        intent.putExtra("google.message_id", "quazar-" + firstNonEmpty(data.getString("messageId"), key));
        return PendingIntent.getActivity(context, key.hashCode(), intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static PendingIntent actionIntent(Context context, String action, String key, Bundle data, int slot, boolean mutable) {
        Intent intent = new Intent(context, ReplyReceiver.class)
            .setAction(action)
            .putExtra(EXTRA_KEY, key)
            .putExtra(EXTRA_DATA, new Bundle(data));
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        // Ответ дописывает в намерение текст из поля — такому PendingIntent нужно быть изменяемым.
        if (mutable && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags |= PendingIntent.FLAG_MUTABLE;
        else if (!mutable) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, key.hashCode() * 31 + slot, intent, flags);
    }

    // --- Последние сообщения переписки --------------------------------------------------------

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(HISTORY, Context.MODE_PRIVATE);
    }

    private static JSONArray history(Context context, String key) {
        try {
            return new JSONArray(prefs(context).getString(key, "[]"));
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private static synchronized JSONArray append(Context context, String key, JSONObject line) {
        JSONArray old = history(context, key);
        JSONArray out = new JSONArray();
        for (int i = Math.max(0, old.length() - (MAX_LINES - 1)); i < old.length(); i++) out.put(old.opt(i));
        out.put(line);
        prefs(context).edit().putString(key, out.toString()).apply();
        return out;
    }

    // --- Мелочи --------------------------------------------------------------------------------

    private static long parseTime(String iso) {
        if (iso == null || iso.isEmpty()) return System.currentTimeMillis();
        // 2026-12-06T10:00:00.123456+00:00 → без долей секунды, пояс без двоеточия.
        try {
            String s = iso.replaceAll("\\.\\d+", "");
            s = s.replaceAll("([+-]\\d\\d):(\\d\\d)$", "$1$2").replaceAll("Z$", "+0000");
            SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssZ", Locale.US);
            format.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date date = format.parse(s);
            return date == null ? System.currentTimeMillis() : date.getTime();
        } catch (Exception e) {
            return System.currentTimeMillis();
        }
    }

    static boolean notEmpty(String value) {
        return value != null && !value.isEmpty();
    }

    static String firstNonEmpty(String... values) {
        for (String value : values) if (notEmpty(value)) return value;
        return "";
    }
}
