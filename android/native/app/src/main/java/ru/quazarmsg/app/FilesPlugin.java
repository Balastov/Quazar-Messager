package ru.quazarmsg.app;

import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.MimeTypeMap;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.UUID;

/**
 * Сохранение файлов в «Загрузки».
 *
 * Встроенный браузер Android (WebView) не умеет «скачать» по ссылке с атрибутом download: ни
 * blob:-адрес расшифрованного вложения, ни обычную ссылку он никуда не сохраняет — карточка
 * пишет «скачиваем…», и всё. Поэтому веб-часть отдаёт байты сюда (web/src/attachments/file.ts):
 * start → append кусками в base64 → finish. Файл кладём в «Загрузки» и сразу предлагаем открыть
 * (Word, «Документы»…), как это делает Chrome. Большие файлы по ссылке (записи встреч) качает
 * системный DownloadManager — с уведомлением и без загрузки в память страницы.
 */
@CapacitorPlugin(name = "QuazarFiles")
public class FilesPlugin extends Plugin {
    /** Как и для вложений на сервере, с запасом на расшифровку. */
    static final long MAX_BYTES = 300L * 1024 * 1024;

    private File partsDir() {
        File dir = new File(getContext().getCacheDir(), "downloads");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        return dir;
    }

    private File part(String id) {
        if (id == null || !id.matches("[0-9a-f-]{36}")) return null;
        return new File(partsDir(), id + ".part");
    }

    @PluginMethod
    public void start(PluginCall call) {
        try {
            sweep(partsDir(), 60L * 60 * 1000);
            sweep(new File(getContext().getCacheDir(), "shared-out"), 24L * 60 * 60 * 1000);
            String id = UUID.randomUUID().toString();
            File file = part(id);
            //noinspection ResultOfMethodCallIgnored
            file.delete();
            if (!file.createNewFile()) throw new IllegalStateException("файл не создан");
            JSObject out = new JSObject();
            out.put("id", id);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Не удалось начать сохранение", e);
        }
    }

    @PluginMethod
    public void append(PluginCall call) {
        File file = part(call.getString("id"));
        if (file == null || !file.exists()) {
            call.reject("Сохранение не начато", "bad_id");
            return;
        }
        try {
            byte[] bytes = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
            if (file.length() + bytes.length > MAX_BYTES) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
                call.reject("Файл слишком большой", "too_big");
                return;
            }
            try (FileOutputStream out = new FileOutputStream(file, true)) {
                out.write(bytes);
            }
            call.resolve();
        } catch (Exception e) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
            call.reject("Не удалось записать файл", e);
        }
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        File file = part(call.getString("id"));
        //noinspection ResultOfMethodCallIgnored
        if (file != null) file.delete();
        call.resolve();
    }

    @PluginMethod
    public void finish(PluginCall call) {
        File file = part(call.getString("id"));
        if (file == null || !file.exists()) {
            call.reject("Сохранение не начато", "bad_id");
            return;
        }
        String name = FileNames.safe(call.getString("name"));
        String mime = mimeOf(name);
        try {
            Uri uri = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? toDownloads(file, name, mime) : toShared(file, name);
            final boolean open = Boolean.TRUE.equals(call.getBoolean("open", true));
            getActivity().runOnUiThread(() -> showSaved(uri, name, mime, open));
            JSObject out = new JSObject();
            out.put("name", name);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Не удалось сохранить файл", e);
        } finally {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
    }

    /** Большой файл по ссылке на час — качает система, в «Загрузки», с уведомлением. */
    @PluginMethod
    public void fromUrl(PluginCall call) {
        String url = call.getString("url", "");
        if (!allowedUrl(url)) {
            call.reject("Скачать можно только с сервера Quazar", "bad_url");
            return;
        }
        String name = FileNames.safe(call.getString("name"));
        try {
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url))
                    .setTitle(name)
                    .setMimeType(mimeOf(name))
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
            } else {
                request.setDestinationInExternalFilesDir(getContext(), Environment.DIRECTORY_DOWNLOADS, name);
            }
            DownloadManager manager = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
            manager.enqueue(request);
            getActivity().runOnUiThread(() ->
                    Toast.makeText(getContext(), "Скачиваем «" + name + "» — следите в уведомлениях", Toast.LENGTH_SHORT).show());
            call.resolve();
        } catch (Exception e) {
            call.reject("Не удалось начать скачивание", e);
        }
    }

    /** Только https-адреса того сервера, что открыт в приложении. */
    private boolean allowedUrl(String url) {
        String server = getBridge().getServerUrl();
        if (server == null || server.isEmpty()) server = "https://quazar-msg.ru";
        String prefix = server.replaceAll("/+$", "") + "/";
        return url != null && url.startsWith("https://") && url.startsWith(prefix) && !url.contains("..");
    }

    private static String mimeOf(String name) {
        String ext = FileNames.extension(name);
        return FileNames.mime(name, ext.isEmpty() ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext));
    }

    /** Android 10+: в общую папку «Загрузки» через MediaStore, разрешения не нужны. Одноимённый файл система переименует сама. */
    private Uri toDownloads(File file, String name, String mime) throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) throw new IllegalStateException("MediaStore не дал места");
        try (InputStream in = new FileInputStream(file); OutputStream out = resolver.openOutputStream(uri)) {
            if (out == null) throw new IllegalStateException("MediaStore не открыл файл");
            copy(in, out);
        } catch (Exception e) {
            resolver.delete(uri, null, null);
            throw e;
        }
        values.clear();
        values.put(MediaStore.MediaColumns.IS_PENDING, 0);
        resolver.update(uri, values, null, null);
        return uri;
    }

    /**
     * Android 7–9: писать в общие «Загрузки» без отдельного разрешения нельзя, поэтому кладём
     * к себе и сразу открываем в подходящем приложении — оттуда файл можно сохранить куда угодно.
     */
    private Uri toShared(File file, String name) throws Exception {
        File dir = new File(getContext().getCacheDir(), "shared-out/" + UUID.randomUUID());
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        File target = new File(dir, name);
        try (InputStream in = new FileInputStream(file); OutputStream out = new FileOutputStream(target)) {
            copy(in, out);
        }
        return FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", target);
    }

    private void showSaved(Uri uri, String name, String mime, boolean open) {
        boolean inDownloads = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q;
        if (inDownloads) Toast.makeText(getContext(), "«" + name + "» сохранён в «Загрузки»", Toast.LENGTH_SHORT).show();
        if (!open && inDownloads) return;
        Intent view = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, mime)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(view);
        } catch (ActivityNotFoundException e) {
            if (!inDownloads) Toast.makeText(getContext(), "Нет приложения, чтобы открыть «" + name + "»", Toast.LENGTH_LONG).show();
        }
    }

    /** Убрать брошенное: недокачанные куски и старые копии для Android 7–9. */
    private static void sweep(File dir, long maxAgeMs) {
        File[] items = dir.listFiles();
        if (items == null) return;
        long now = System.currentTimeMillis();
        for (File item : items) {
            if (now - item.lastModified() < maxAgeMs) continue;
            File[] inner = item.listFiles();
            //noinspection ResultOfMethodCallIgnored
            if (inner != null) for (File f : inner) f.delete();
            //noinspection ResultOfMethodCallIgnored
            item.delete();
        }
    }

    private static void copy(InputStream in, OutputStream out) throws Exception {
        byte[] buffer = new byte[64 * 1024];
        int read;
        while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
    }
}
