package ru.quazarmsg.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;

import androidx.core.app.RemoteInput;

import org.json.JSONObject;

import java.net.URLEncoder;

/**
 * «Ответить» и «Прочитано» в уведомлении о сообщении — без открытия приложения.
 *
 * Ответ в личный чат шифруется здесь же (NaclBox, формат ENC2 — как на сайте) на открытый ключ
 * собеседника и свой. Ключ собеседника берём с сервера и сверяем с тем, которому доверяет сайт:
 * изменился — не отправляем (на сайте в этом случае тоже просят подтвердить новый ключ).
 */
public class ReplyReceiver extends BroadcastReceiver {
    static final String ACTION_REPLY = "ru.quazarmsg.app.notify.REPLY";
    static final String ACTION_READ = "ru.quazarmsg.app.notify.READ";
    static final String ACTION_DISMISS = "ru.quazarmsg.app.notify.DISMISS";
    /** Запас до таймаута приёмника: «прочитано» после ответа — только если время осталось. */
    private static final long BUDGET_MS = 40_000;

    @Override
    public void onReceive(Context context, Intent intent) {
        String key = intent.getStringExtra(MessageNotifications.EXTRA_KEY);
        Bundle data = intent.getBundleExtra(MessageNotifications.EXTRA_DATA);
        String action = intent.getAction();
        if (key == null || data == null || action == null) return;
        if (ACTION_DISMISS.equals(action)) {
            MessageNotifications.forget(context, key);
            return;
        }
        String text = null;
        if (ACTION_REPLY.equals(action)) {
            Bundle results = RemoteInput.getResultsFromIntent(intent);
            CharSequence typed = results == null ? null : results.getCharSequence(MessageNotifications.REPLY_INPUT);
            text = typed == null ? "" : typed.toString().trim();
            if (text.isEmpty()) {
                MessageNotifications.failed(context, key, data, "пустое сообщение");
                return;
            }
        } else if (ACTION_READ.equals(action)) {
            MessageNotifications.cancel(context, key);
        } else {
            return;
        }
        final Context app = context.getApplicationContext();
        final String reply = text;
        final PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                if (reply != null) reply(app, key, data, reply);
                else markRead(app, data, NotifySession.load(app));
            } finally {
                pending.finish();
            }
        }, "quazar-reply").start();
    }

    private static void reply(Context context, String key, Bundle data, String text) {
        long started = SystemClock.elapsedRealtime();
        NotifySession session = NotifySession.load(context);
        if (session == null) {
            MessageNotifications.failed(context, key, data, "войдите в Quazar");
            return;
        }
        QuazarApi api = new QuazarApi(session);
        try {
            QuazarApi.Result result;
            if ("star".equals(data.getString("kind"))) {
                JSONObject body = new JSONObject().put("text", text);
                if (MessageNotifications.notEmpty(data.getString("threadId"))) body.put("thread_id", data.getString("threadId"));
                result = api.post("/stars/" + enc(data.getString("starId")) + "/channels/" + enc(data.getString("channelId")) + "/messages", body);
            } else {
                String payload = text;
                if ("direct".equals(data.getString("chatType", "direct"))) {
                    payload = sealForPeer(context, key, data, session, api, text);
                    if (payload == null) return;
                }
                result = api.post("/chats/" + enc(data.getString("chatId")) + "/messages", new JSONObject().put("payload", payload));
            }
            if (result.status == 401) {
                NotifySession.clear(context);
                MessageNotifications.failed(context, key, data, "войдите в Quazar снова");
                return;
            }
            if (!result.ok()) {
                String detail = result.detail();
                MessageNotifications.failed(context, key, data, detail != null ? detail : "ошибка сервера " + result.status);
                return;
            }
            // Ответил — значит, прочитал. Уведомление больше не нужно.
            MessageNotifications.replied(context, key, data, text);
            if (key.startsWith("chat:")) NotifyPlugin.reportUsed(context, key);
            if (SystemClock.elapsedRealtime() - started < BUDGET_MS) markRead(context, data, session);
        } catch (Exception e) {
            MessageNotifications.failed(context, key, data, "нет связи с сервером");
        }
    }

    /** ENC2 для личного чата или null (причина уже показана в уведомлении). */
    private static String sealForPeer(Context context, String key, Bundle data, NotifySession session, QuazarApi api, String text) throws Exception {
        String peer = data.getString("senderId");
        if (!MessageNotifications.notEmpty(peer) || session.publicKey == null) {
            MessageNotifications.failed(context, key, data, "откройте чат, чтобы ответить");
            return null;
        }
        QuazarApi.Result keyResult = api.get("/users/" + enc(peer) + "/key");
        if (keyResult.status == 401) {
            NotifySession.clear(context);
            MessageNotifications.failed(context, key, data, "войдите в Quazar снова");
            return null;
        }
        String peerKey = keyResult.ok() ? keyResult.json().optString("public_key", "") : "";
        if (peerKey.isEmpty() || "null".equals(peerKey)) {
            MessageNotifications.failed(context, key, data, keyResult.ok() ? "собеседник ещё не настроил шифрование" : "нет связи с сервером");
            return null;
        }
        String trusted = session.trustedKey(peer);
        if (trusted != null && !trusted.equals(peerKey)) {
            if (session.strict(peer)) {
                MessageNotifications.failed(context, key, data, "изменился ключ, который вы проверяли, — откройте чат и сверьте код");
                return null;
            }
            // Как на сайте: ключ, который вы не сверяли, сменился (новое устройство) — пишем на новый.
            NotifySession.acceptKey(context, session, peer, peerKey);
        }
        byte[] recipient = Base64.decode(peerKey, Base64.DEFAULT);
        byte[] mine = Base64.decode(session.publicKey, Base64.DEFAULT);
        if (recipient.length != NaclBox.KEY_BYTES || mine.length != NaclBox.KEY_BYTES) {
            MessageNotifications.failed(context, key, data, "неверный ключ шифрования");
            return null;
        }
        return "ENC2:" + Base64.encodeToString(NaclBox.enc2(text, recipient, mine, NaclBox.SECURE), Base64.NO_WRAP);
    }

    private static void markRead(Context context, Bundle data, NotifySession session) {
        if (session == null) return;
        QuazarApi api = new QuazarApi(session);
        try {
            QuazarApi.Result result;
            if ("star".equals(data.getString("kind"))) {
                JSONObject body = new JSONObject();
                if (MessageNotifications.notEmpty(data.getString("sentAt"))) body.put("at", data.getString("sentAt"));
                result = api.post("/stars/" + enc(data.getString("starId")) + "/channels/" + enc(data.getString("channelId")) + "/read", body);
            } else {
                JSONObject body = new JSONObject();
                if (MessageNotifications.notEmpty(data.getString("messageId"))) body.put("up_to_message_id", data.getString("messageId"));
                result = api.post("/chats/" + enc(data.getString("chatId")) + "/read", body);
            }
            if (result.status == 401) NotifySession.clear(context);
        } catch (Exception ignored) {
            // Не получилось — прочитается, когда человек откроет чат.
        }
    }

    private static String enc(String value) throws Exception {
        return URLEncoder.encode(value == null ? "" : value, "UTF-8");
    }
}
