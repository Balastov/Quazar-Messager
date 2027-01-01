package ru.quazarmsg.next

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import ru.quazarmsg.core.chat.OldApp
import ru.quazarmsg.core.chat.OldKey

/**
 * Хранилище настоящего WebView: одна страница оставляет вход и ключи, как сайт в прежнем приложении, переезд их забирает
 * и стирает. Что формат записей тот же, что у сайта, следит web/src/platform/__tests__/oldApp.test.ts.
 */
@RunWith(AndroidJUnit4::class)
class OldQuazarTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext
    private val prefs = app.getSharedPreferences("old-quazar", Context.MODE_PRIVATE)
    private val seed = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="

    @Before fun startOver() { assertTrue(prefs.edit().clear().commit()) }

    @Test fun takesWhatTheOldAppLeft() = runBlocking {
        val site = leave()
        // Не сохранилось — ничего не стираем и повторяем в следующий раз.
        try { OldQuazar(app).handOver { throw IOException("нет места") }; fail("ошибка потерялась") } catch (_: IOException) {}

        var got: OldApp? = null
        OldQuazar(app).handOver { got = it }
        InstrumentationRegistry.getInstrumentation().runOnMainSync(site::destroy)
        val old = got!!
        assertEquals("token-1", old.token)
        assertEquals("\"alice\"", old.user!!.jsonObject["id"].toString())
        assertEquals(listOf(OldKey(seed, "открытый", "alice", true), OldKey(seed, "прежний", null, false)), old.keys)
        assertEquals("push-1", old.pushAddress)
        assertEquals(0, old.locked)

        // Второго раза нет, а если бы и был, в хранилище пусто.
        assertTrue(prefs.edit().clear().commit())
        OldQuazar(app).handOver { got = it }
        assertEquals(OldApp(), got)

        // Следующий запуск удаляет сами файлы.
        OldQuazar(app).handOver { fail("уже переехали") }
        assertFalse(File(app.applicationInfo.dataDir, "app_webview").exists())
    }

    /** Страницу закрываем, только когда записи прочитаны: localStorage уходит из неё не сразу, и закрытая раньше времени теряет вход. */
    private fun leave(): WebView {
        val done = CountDownLatch(1)
        lateinit var view: WebView
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            view = WebView(app).apply {
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                webViewClient = object : WebViewClient() {
                    override fun onPageFinished(page: WebView, url: String?) { poll(page, done) }
                }
                loadDataWithBaseURL(BuildConfig.SERVER + "/", "<script>$SITE</script>", "text/html", "utf-8", null)
            }
        }
        assertTrue("страница не записала", done.await(30, TimeUnit.SECONDS))
        return view
    }

    // Не page.postDelayed: у страницы, которой нет на экране, он ждёт, пока её покажут.
    private val main = Handler(Looper.getMainLooper())

    private fun poll(page: WebView, done: CountDownLatch) {
        page.evaluateJavascript("window.saved === true") { if (it == "true") done.countDown() else main.postDelayed({ poll(page, done) }, 100) }
    }

    private companion object {
        val SITE = """
            localStorage.setItem("quazar-auth", JSON.stringify({ state: { token: "token-1", user: { id: "alice", username: "alice" } }, version: 0 }));
            localStorage.setItem("quazar-fcm-token", "push-1");
            var open = indexedDB.open("quazar-crypto", 2);
            open.onupgradeneeded = function () { open.result.createObjectStore("keys", { keyPath: "id" }); };
            open.onsuccess = function () {
              var seed = new Uint8Array(32).map(function (_, i) { return i; }).buffer;
              var tx = open.result.transaction("keys", "readwrite"), keys = tx.objectStore("keys");
              keys.put({ id: "identity", publicKeyB64: "открытый", accountId: "alice", seed: seed });
              keys.put({ id: "legacy", keys: [{ publicKeyB64: "прежний", seed: seed }] });
              tx.oncomplete = function () { open.result.close(); window.saved = true; };
            };
        """.trimIndent()
    }
}
