package ru.quazarmsg.next.ui

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.delay
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import ru.quazarmsg.core.room.SiteNews
import ru.quazarmsg.core.room.WatchLink
import ru.quazarmsg.core.room.Watching
import ru.quazarmsg.next.BuildConfig

object SitePage {
    fun url(link: WatchLink) = "${BuildConfig.SERVER}/watch.html#${link.provider}/${Uri.encode(link.ref)}"

    /** Куда плееру стремиться: общая позиция на сейчас по часам телефона. */
    fun order(watching: Watching, can: Boolean, volume: Float, now: Long = System.currentTimeMillis()) = buildJsonObject {
        val video = watching.video
        put("quazar", "watch"); put("can", can); put("volume", volume); put("muted", volume <= 0f)
        putJsonObject("target") {
            put("version", video?.version ?: 0); put("playing", video?.playing == true); put("at", now)
            put("position", watching.position(kotlin.time.Instant.fromEpochMilliseconds(now)))
        }
    }.toString()
}

/**
 * Ролик со стороннего сайта. Играет страница Quazar /watch.html, та же, что на сайте: она держит общую позицию
 * сама, а чинить её можно без новой сборки. Чужих сайтов приложение не открывает: их плееры внутри этой страницы.
 */
@Composable
fun SitePlayer(link: WatchLink, watching: Watching, can: Boolean, volume: Float, onNews: (SiteNews) -> Unit, modifier: Modifier) = Box(modifier.background(Color.Black), Alignment.Center) {
    val browser = LocalUriHandler.current
    val hear by rememberUpdatedState(onNews)
    val order by rememberUpdatedState { SitePage.order(watching, can, volume) }
    /** Что случилось с самой страницей; попытка — чтобы начать заново. */
    var broken by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    val context = LocalContext.current
    val page = remember(attempt) {
        Page.open(context, SitePage.url(link), { browser.openUri(it) }, { broken = it }) { news -> hear(news) }
    }
    if (page == null) return@Box WatchTrouble("Чтобы смотреть ролики с сайтов, обновите «Android System WebView» в магазине приложений")
    DisposableEffect(page) { onDispose { page.close() } }
    LaunchedEffect(page, page.met, watching.video, watching.ahead, can, volume) { if (page.met) page.tell(order()) }
    LaunchedEffect(page) { delay(PATIENCE_MS); if (!page.met && broken == null) broken = "Плеер не открылся. Проверьте связь" }
    LifecycleStartEffect(page) { page.awake(true); if (page.met) page.tell(order()); onStopOrDispose { page.awake(false) } }
    if (broken == null) AndroidView({ page.view }, modifier = Modifier.matchParentSize())
    else WatchTrouble(broken!!, "Открыть снова") { broken = null; attempt++ }
}

private const val PATIENCE_MS = 20_000L

@SuppressLint("RequiresFeature") // Проверяет open().
internal class Page private constructor(context: Context, address: String, onLink: (String) -> Unit, onBroken: (String) -> Unit, site: String, private val onNews: (SiteNews) -> Unit) {
    /** Страница загрузилась и слушает. */
    var met by mutableStateOf(false); private set
    private var awake = true
    private var closed = false

    // Код — только наша страница и плееры, которые она пускает (её CSP).
    @SuppressLint("SetJavaScriptEnabled")
    val view = WebView(context).apply {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = false
        // Ролик начинается у всех сразу, без нажатия на каждом телефоне.
        settings.mediaPlaybackRequiresUserGesture = false
        setBackgroundColor(android.graphics.Color.BLACK)
        webViewClient = object : WebViewClient() {
            // «Смотреть на YouTube» и прочие ссылки из плеера — в браузер, а не вместо него.
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (!request.isForMainFrame) return false
                if (request.hasGesture() && request.url.scheme == "https") onLink(request.url.toString())
                return true
            }
            // Иначе вместе со страницей Android закрыл бы и приложение.
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean { onBroken("Плеер закрылся: телефону не хватило памяти"); return true }
        }
    }

    init {
        // Не addJavascriptInterface: он был бы виден и плеерам чужих сайтов внутри страницы.
        WebViewCompat.addWebMessageListener(view, "QuazarWatch", setOf(site)) { _, message, _, isMainFrame, _ ->
            val news = SiteNews.read(message.data)
            if (!isMainFrame || news == null) return@addWebMessageListener
            if (news.type == "hello") met = true
            // В фоне видео останавливает Android, а не человек: остальным это не команда.
            else if (awake || news.type != "user") onNews(news)
        }
        view.loadUrl(address)
    }

    fun tell(order: String) { if (!closed) view.evaluateJavascript("window.quazarWatch && window.quazarWatch($order)", null) }
    fun awake(on: Boolean) { awake = on; if (closed) return; if (on) view.onResume() else view.onPause() }
    fun close() { closed = true; view.destroy() }

    companion object {
        /** null — WebView старше 88-й версии: безопасно разговаривать со страницей он не умеет. */
        fun open(context: Context, address: String, onLink: (String) -> Unit, onBroken: (String) -> Unit, site: String = BuildConfig.SERVER, onNews: (SiteNews) -> Unit): Page? =
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) Page(context, address, onLink, onBroken, site, onNews) else null
    }
}
