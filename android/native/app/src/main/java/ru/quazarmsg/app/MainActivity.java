package ru.quazarmsg.app;

import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;

import org.json.JSONObject;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    /** Quazar на экране: входящий звонок покажет сам (по WebSocket), без второго — системного. */
    private static volatile boolean visible;
    /** onCreate закончился: ссылки дальше приходят в уже открытое приложение. */
    private boolean created;
    /**
     * Сколько ждём, пока сайт появится на экране. Интернет есть, а до quazar-msg.ru не достучаться
     * (блокировка, белые списки оператора): соединение висит минутами, и человек видит белый экран.
     * Обычно страницу раньше отдаёт service worker из сохранённой копии (web/public/sw.js, ~4 с);
     * сторож нужен для первого запуска и старых WebView без него.
     */
    static final long LOAD_TIMEOUT_MS = 15_000;
    private final Handler loadHandler = new Handler(Looper.getMainLooper());
    private final Runnable loadStuck = this::showOffline;

    static boolean isVisible() {
        return visible;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Свой модуль регистрируем до создания моста, иначе веб-часть его не увидит.
        registerPlugin(UpdaterPlugin.class);
        registerPlugin(SharePlugin.class);
        registerPlugin(NotifyPlugin.class);
        registerPlugin(PasskeyPlugin.class);
        registerPlugin(FilesPlugin.class);
        super.onCreate(savedInstanceState);
        created = true;
        NotificationChannels.ensure(this);
        watchSiteLoading();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                onBack();
            }
        });
    }

    /**
     * «Назад»: сначала спрашиваем веб-часть — закроет открытое фото, видео, окно или вернёт из чата
     * к списку (window.quazarBack, web/src/platform/backButton.ts). Нечего закрывать, страница
     * без обработчика (офлайн, старая версия сайта) или ошибка — сворачиваем, как раньше.
     */
    private void onBack() {
        WebView web = getBridge() == null ? null : getBridge().getWebView();
        if (web == null) {
            moveTaskToBack(true);
            return;
        }
        web.evaluateJavascript(
            "(function(){try{return !!(window.quazarBack&&window.quazarBack())}catch(e){return false}})()",
            result -> {
                if (!"true".equals(result)) moveTaskToBack(true);
            }
        );
    }

    /**
     * Ссылка на quazar-msg.ru (App Links или «Открыть приложение» на сайте). Capacitor вызывает это и при
     * запуске — тогда просто открываем ссылку вместо главной. В открытом приложении отдаём её сайту
     * (window.quazarOpenLink, web/src/platform/openAppLink.ts), чтобы не прервать звонок перезагрузкой.
     */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String link = intent != null && Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null
            ? SiteLinks.url(intent.getData().toString()) : null;
        WebView web = getBridge() == null ? null : getBridge().getWebView();
        if (link == null || web == null) return;
        if (!created) {
            web.loadUrl(link);
            return;
        }
        web.evaluateJavascript(
            "(function(){try{return !!(window.quazarOpenLink&&window.quazarOpenLink(" + JSONObject.quote(SiteLinks.path(link)) + "))}catch(e){return false}})()",
            result -> {
                if (!"true".equals(result)) web.loadUrl(link);
            }
        );
    }

    /** Следим за каждой загрузкой сайта: не показался за LOAD_TIMEOUT_MS — экран «Нет связи». */
    private void watchSiteLoading() {
        if (getBridge() == null) return;
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView view) {
                if (!isOfflinePage(view.getUrl())) armLoadWatchdog();
            }
        });
        armLoadWatchdog();
    }

    private void armLoadWatchdog() {
        loadHandler.removeCallbacks(loadStuck);
        loadHandler.postDelayed(loadStuck, LOAD_TIMEOUT_MS);
    }

    private boolean isOfflinePage(String url) {
        String offline = getBridge() == null ? null : getBridge().getErrorUrl();
        return offline != null && offline.equals(url);
    }

    /**
     * Срок вышел: смотрим, нарисовал ли сайт хоть что-то (React наполнил #root). Пусто — страница так и
     * не пришла или застряла без скриптов: показываем «Нет связи», оттуда она сама вернёт Quazar.
     */
    private void showOffline() {
        WebView web = getBridge() == null ? null : getBridge().getWebView();
        String offline = getBridge() == null ? null : getBridge().getErrorUrl();
        if (web == null || offline == null || isOfflinePage(web.getUrl())) return;
        web.evaluateJavascript(SITE_SHOWN_JS, result -> {
            if ("true".equals(result) || isOfflinePage(web.getUrl())) return;
            web.stopLoading();
            web.loadUrl(offline);
        });
    }

    static final String SITE_SHOWN_JS =
        "(function(){try{var r=document.getElementById('root');return !!(r&&r.childElementCount)}catch(e){return false}})()";

    @Override
    public void onDestroy() {
        loadHandler.removeCallbacks(loadStuck);
        super.onDestroy();
    }

    @Override
    public void onResume() {
        super.onResume();
        visible = true;
    }

    @Override
    public void onPause() {
        visible = false;
        super.onPause();
    }
}
