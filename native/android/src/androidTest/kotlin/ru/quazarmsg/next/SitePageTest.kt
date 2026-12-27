package ru.quazarmsg.next

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.WebViewCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import ru.quazarmsg.core.room.SiteNews
import ru.quazarmsg.core.room.WatchState
import ru.quazarmsg.core.room.Watching
import ru.quazarmsg.next.ui.Page
import ru.quazarmsg.next.ui.SitePage
import java.net.ServerSocket
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.time.Instant

/** Приложение и страница плеера слышат друг друга через настоящий WebView, а вложенная страница другого сайта приложения не видит. */
@RunWith(AndroidJUnit4::class)
class SitePageTest {
    private val tools = InstrumentationRegistry.getInstrumentation()

    /** Отвечает одной и той же страницей; порт — это уже другой сайт. */
    private fun serve(html: String): ServerSocket = ServerSocket(0).also { server ->
        thread(isDaemon = true) {
            while (!server.isClosed) try {
                server.accept().use { client ->
                    val input = client.getInputStream().bufferedReader()
                    while (!input.readLine().isNullOrEmpty()) Unit
                    val body = html.toByteArray()
                    client.getOutputStream().apply { write("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray()); write(body); flush() }
                }
            } catch (_: java.io.IOException) {}
        }
    }

    @Test fun bothSidesHear() {
        val stranger = serve("""<script>parent.postMessage(typeof window.QuazarWatch, "*")</script>""")
        val site = serve("""<iframe src="http://127.0.0.1:${stranger.localPort}/"></iframe><script>
            const say = (m) => QuazarWatch.postMessage(JSON.stringify({ quazar: "watch", ...m }));
            window.quazarWatch = (m) => say({ type: "user", action: "seek", position: m.target.position });
            window.onmessage = (e) => { say({ type: "status", title: e.data }); say({ type: "hello" }); };
        </script>""")
        val heard = LinkedBlockingQueue<SiteNews>()
        val address = "http://127.0.0.1:${site.localPort}"
        var opened: Page? = null
        tools.runOnMainSync { opened = Page.open(tools.targetContext, "$address/", {}, {}, address) { heard += it } }
        val page = opened ?: run {
            // Старый WebView: вместо падения экран просит его обновить. На новом такого быть не должно.
            val version = WebViewCompat.getCurrentWebViewPackage(tools.targetContext)!!.versionName!!
            assertTrue("WebView $version", version.substringBefore('.').toInt() < 88)
            return
        }
        assertEquals("undefined", heard.poll(30, TimeUnit.SECONDS)?.title)
        val start = Instant.parse("2026-12-27T10:00:00Z")
        val watching = Watching("s", "r", 1, start, WatchState(1, position = 42.0, at = start))
        var met = false
        for (i in 1..50) { tools.runOnMainSync { met = page.met }; if (met) break; Thread.sleep(100) }
        assertEquals(true, met)
        tools.runOnMainSync { page.tell(SitePage.order(watching, true, 0.5f)) }
        assertEquals(SiteNews("user", action = "seek", position = 42.0), heard.poll(10, TimeUnit.SECONDS))
        // В фоне видео останавливает Android: остальным это не команда.
        tools.runOnMainSync { page.awake(false); page.tell(SitePage.order(watching, true, 0.5f)) }
        assertNull(heard.poll(2, TimeUnit.SECONDS))
        tools.runOnMainSync { page.close() }
        stranger.close(); site.close()
    }
}
