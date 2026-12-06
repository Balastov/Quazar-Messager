package ru.quazarmsg.app;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.WebView;

import org.json.JSONObject;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    /** Quazar на экране: входящий звонок покажет сам (по WebSocket), без второго — системного. */
    private static volatile boolean visible;
    /** onCreate закончился: ссылки дальше приходят в уже открытое приложение. */
    private boolean created;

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
        super.onCreate(savedInstanceState);
        created = true;
        NotificationChannels.ensure(this);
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
