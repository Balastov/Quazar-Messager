package ru.quazarmsg.app;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Короткие запросы к API Quazar от имени вошедшего (для ответа из уведомления). */
final class QuazarApi {
    static final class Result {
        final int status;
        final String body;

        Result(int status, String body) {
            this.status = status;
            this.body = body;
        }

        boolean ok() {
            return status >= 200 && status < 300;
        }

        JSONObject json() {
            try {
                return new JSONObject(body);
            } catch (Exception e) {
                return new JSONObject();
            }
        }

        /** Текст ошибки сервера (detail) или null. */
        String detail() {
            Object detail = json().opt("detail");
            return detail instanceof String ? (String) detail : null;
        }
    }

    private final NotifySession session;

    QuazarApi(NotifySession session) {
        this.session = session;
    }

    Result get(String path) throws Exception {
        return request("GET", path, null);
    }

    Result post(String path, JSONObject body) throws Exception {
        return request("POST", path, body);
    }

    private Result request(String method, String path, JSONObject body) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(session.apiBase + path).openConnection();
        try {
            connection.setRequestMethod(method);
            connection.setConnectTimeout(15_000);
            connection.setReadTimeout(20_000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Authorization", "Bearer " + session.token);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("X-Quazar-Client", "android");
            if (body != null) {
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream out = connection.getOutputStream()) {
                    out.write(bytes);
                }
            }
            int status = connection.getResponseCode();
            InputStream in = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            return new Result(status, in == null ? "" : read(in));
        } finally {
            connection.disconnect();
        }
    }

    private static String read(InputStream in) throws Exception {
        try (InputStream stream = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int n;
            while ((n = stream.read(buffer)) > 0 && out.size() < 256 * 1024) out.write(buffer, 0, n);
            return out.toString("UTF-8");
        }
    }
}
