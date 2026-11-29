package ru.quazarmsg.app;

import android.os.Bundle;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    /** Quazar на экране: входящий звонок покажет сам (по WebSocket), без второго — системного. */
    private static volatile boolean visible;

    static boolean isVisible() {
        return visible;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Свой модуль регистрируем до создания моста, иначе веб-часть его не увидит.
        registerPlugin(UpdaterPlugin.class);
        registerPlugin(SharePlugin.class);
        super.onCreate(savedInstanceState);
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
