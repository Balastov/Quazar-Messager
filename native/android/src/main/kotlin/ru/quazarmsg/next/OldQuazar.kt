package ru.quazarmsg.next

import android.annotation.SuppressLint
import android.content.Context
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.content.edit
import androidx.core.content.pm.ShortcutManagerCompat
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import ru.quazarmsg.core.chat.OldApp
import java.io.File
import java.io.IOException

/**
 * Переезд с прежнего приложения (android/, обёртка над сайтом), когда новое ставится поверх него. Вход и ключи
 * переписки оно держало в хранилище WebView. Папка приложения при обновлении остаётся, поэтому открываем
 * это хранилище сами: невидимая страница с адресом сайта, но со своим кодом (old-app.js) и без сети.
 * Для Quazar Next, который стоит рядом, прежней папки нет, и WebView здесь не создаётся вовсе.
 */
class OldQuazar(private val app: Context) {
    private val prefs = app.getSharedPreferences("old-quazar", Context.MODE_PRIVATE)
    private val storage = File(app.applicationInfo.dataDir, "app_webview")

    /** keep обязан сохранить полученное или бросить исключение: после этого прежнее хранилище стираем. */
    suspend fun handOver(keep: suspend (OldApp) -> Unit) {
        if (!withContext(Dispatchers.IO) { storage.exists() }) {
            // Прежнего приложения здесь не было и уже не будет: то, что появится потом, — от плеера «Совместного просмотра» (SitePlayer).
            prefs.edit(commit = true) { putBoolean(DONE, true) }
            return
        }
        if (prefs.getBoolean(DONE, false)) { withContext(Dispatchers.IO) { sweep() }; return }
        // Если WebView роняет приложение, оно всё равно должно открыться: после нескольких попыток входят заново.
        val attempt = prefs.getInt(ATTEMPTS, 0) + 1
        if (attempt > MAX_ATTEMPTS) return
        prefs.edit(commit = true) { putInt(ATTEMPTS, attempt) }
        withContext(Dispatchers.Main) {
            val page = Page(app)
            try {
                val old = json.decodeFromString<OldApp>(page.ask("oldAppRead"))
                if (old.locked > 0) Log.w("OldQuazar", "Ключей, которые браузер не отдаёт: ${old.locked}")
                withContext(NonCancellable) {
                    withContext(Dispatchers.IO) { keep(old) }
                    // С этой отметкой прежнее хранилище больше не читаем, а при следующем запуске удаляем файлами.
                    prefs.edit(commit = true) { putBoolean(DONE, true) }
                    page.ask("oldAppForget")
                }
            } finally { page.close() }
        }
        withContext(Dispatchers.IO) {
            // Вход для ответа из уведомлений (NotifySession прежнего приложения).
            File(app.noBackupFilesDir, "notify-session.json").delete()
            // Ярлыки чатов вели на экран, которого больше нет.
            ShortcutManagerCompat.removeAllDynamicShortcuts(app)
        }
    }

    /** Остатки стёртого в файлах WebView и копия сайта. Не сразу, а при следующем запуске: пока WebView жив, файлы держит он. */
    private fun sweep() {
        File(app.cacheDir, "WebView").deleteRecursively()
        storage.deleteRecursively()
    }

    private class Page(context: Context) {
        private var answer = CompletableDeferred<String>()
        private val loaded = CompletableDeferred<Unit>()

        @SuppressLint("SetJavaScriptEnabled")
        private val view = WebView(context).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.blockNetworkLoads = true
            addJavascriptInterface(Answers(), "Answers")
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String?) { loaded.complete(Unit) }
                // Иначе вместе со страницей Android закрыл бы и приложение.
                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    val gone = IOException("WebView закрылся")
                    loaded.completeExceptionally(gone); answer.completeExceptionally(gone)
                    return true
                }
            }
            val script = context.assets.open("old-app.js").use { it.reader().readText() }
            loadDataWithBaseURL(BuildConfig.SERVER + "/", "<!doctype html><script>$script</script>", "text/html", "utf-8", null)
        }

        suspend fun ask(function: String): String = withTimeoutOrNull(TIMEOUT_MS) {
            loaded.await()
            answer = CompletableDeferred()
            view.evaluateJavascript(
                "$function().then(function (value) { Answers.done(JSON.stringify(value || null)); }, function (e) { Answers.failed(String(e)); }); 0", null,
            )
            answer.await()
        } ?: throw IOException("$function: WebView не ответил")

        fun close() = view.destroy()

        private inner class Answers {
            @JavascriptInterface fun done(value: String) { answer.complete(value) }
            @JavascriptInterface fun failed(why: String) { answer.completeExceptionally(IOException(why)) }
        }
    }

    private companion object {
        const val DONE = "done"
        const val ATTEMPTS = "attempts"
        const val MAX_ATTEMPTS = 5
        const val TIMEOUT_MS = 15_000L
        val json = Json { ignoreUnknownKeys = true }
    }
}
