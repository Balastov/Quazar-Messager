import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { capturePendingInvite } from "./api/stars";
import { appLinkPath, appMissing } from "./platform/appLinks";
import { openAppLink } from "./platform/openAppLink";
import OpenInAppGate from "./components/OpenInAppGate";
import { registerNotifyServiceWorker } from "./notifications/notify";
import {startPushLifecycle} from "./notifications/push";
import {pushWasShown} from "./notifications/delivery";
import { isPresenting } from "./notifications/presenting";
import { useUiStore } from "./store/ui";
import { applyGlassTransparency } from "./styles/glass";
import { applyTextSize } from "./styles/textSize";
import { applyTheme, cachedTheme, parseTheme } from "./styles/themes";
import { useAuthStore } from "./store/auth";
import { startSessionBackup, takeSnapshot } from "./auth/sessionBackup";
import "./index.css";
import { migrateGateOn, migrateNoisePrefs } from "./calls/noiseSuppression";
import { startDesktop } from "./platform/bootstrap";
import { startAndroidPush } from "./platform/androidPush";
import { startAndroidShare } from "./platform/androidShare";
import { startAndroidSession } from "./platform/androidSession";
import { installBackButton } from "./platform/backButton";
import { installTapGlow } from "./styles/tapGlow";
import DesktopUpdates from "./components/DesktopUpdates";
import AndroidUpdates from "./components/AndroidUpdates";
import Quiet from "./components/Quiet";
import { DesktopDownloads } from "./components/DesktopDownload";

// Что было в браузере до того, как приложение начнёт писать в хранилище, — для запасной копии входа.
const storageAtStart = takeSnapshot();
void startSessionBackup(storageAtStart);

// Шумодав: разовый перевод с GTCRN без порога на RNNoise −45 дБ (до первого звонка).
migrateNoisePrefs();
// Кнопку шумодава убрали из панели разговора — разово включаем шумоподавление и порог микрофона.
migrateGateOn();

// Тема — до первой отрисовки: с прошлого запуска, потом — из профиля (одна на аккаунт).
applyTheme(cachedTheme());
let shownTheme = useAuthStore.getState().user?.theme;
if (shownTheme) applyTheme(parseTheme(shownTheme));
useAuthStore.subscribe((st) => {
  const theme = st.user?.theme;
  if (theme && theme !== shownTheme) {
    shownTheme = theme;
    applyTheme(parseTheme(theme));
  }
});

applyGlassTransparency(useUiStore.getState().glassTransparency);
applyTextSize(useUiStore.getState().textSize);
useUiStore.subscribe((st, prev) => {
  if (st.glassTransparency !== prev.glassTransparency) {
    applyGlassTransparency(st.glassTransparency);
  }
  if (st.textSize !== prev.textSize) applyTextSize(st.textSize);
});

// Ссылку на Quazar открыли в браузере — предложим открыть её в приложении (до того, как адрес сменится).
const entryLink = appLinkPath(window.location);
const entryAppMissing = appMissing(window.location.search);
// Ссылка-приглашение в Звезду могла открыться до входа — запоминаем её.
capturePendingInvite();
// Приложение для Android передаёт сюда ссылки, пришедшие в уже открытое приложение (App Links).
(window as unknown as { quazarOpenLink?: (to: unknown) => boolean }).quazarOpenLink = to => openAppLink(to);
startDesktop();
// Приложение для Android: нажатие на уведомление могло и запустить его — подписываемся сразу.
startAndroidPush();
// …и «Поделиться» из другого приложения тоже.
startAndroidShare();
// …и уведомления с «Ответить» в шторке и частые чаты в окне «Поделиться» (2.21.0+).
startAndroidSession();
// …и системная кнопка «Назад»: закрывает открытое, а не сворачивает приложение.
installBackButton();
installTapGlow();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DesktopDownloads>
      <OpenInAppGate link={entryLink} missing={entryAppMissing}><App /></OpenInAppGate>
      <DesktopUpdates />
      <Quiet><AndroidUpdates /></Quiet>
    </DesktopDownloads>
  </StrictMode>
);

void registerNotifyServiceWorker();
startPushLifecycle();

type SwCallMsg = {
  type?: string;
  callId?: string | null;
  chatId?: string | null;
  callerId?: string | null;
  callerName?: string | null;
  media?: { audio: boolean; video: boolean } | null;
};

function handleCallMessage(data: SwCallMsg) {
  if (!data?.type) return;
  if (data.type === "quazar-push-shown") {
    const note = data as {messageId?: string; userId?: string};
    if (note.messageId) pushWasShown(note.messageId, note.userId);
    return;
  }
  if (data.type === "quazar-open-inbox") {
    const link = data as { notificationId?: string; starId?: string; channelId?: string };
    window.dispatchEvent(new CustomEvent("quazar-open-inbox", { detail: link }));
    return;
  }
  if (data.type === "quazar-star-door") {
    window.dispatchEvent(
      new CustomEvent("quazar-star-door", { detail: (data as { link?: unknown }).link })
    );
    return;
  }
  if (data.type === "quazar-open-star") {
    const link = data as { starId?: string; channelId?: string; messageId?: string; threadId?: string };
    window.dispatchEvent(new CustomEvent("quazar-open-star", { detail: { starId: link.starId, channelId: link.channelId, messageId: link.messageId, threadId: link.threadId } }));
    return;
  }
  if (data.type === "quazar-open-chat" && data.chatId) {
    window.dispatchEvent(
      new CustomEvent("quazar-open-chat", { detail: { chatId: data.chatId } })
    );
    return;
  }
  if (
    data.type === "quazar-open-call" ||
    data.type === "quazar-accept-call" ||
    data.type === "quazar-reject-call"
  ) {
    window.dispatchEvent(
      new CustomEvent(data.type, {
        detail: {
          callId: data.callId,
          chatId: data.chatId,
          callerId: data.callerId,
          callerName: data.callerName,
          media: data.media,
        },
      })
    );
  }
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event) => {
    // Service worker спрашивает перед push-уведомлением, не показываем ли мы экран.
    if ((event.data as SwCallMsg | null)?.type === "quazar-presenting?") {
      event.ports[0]?.postMessage({ presenting: isPresenting() });
      return;
    }
    handleCallMessage(event.data as SwCallMsg);
  });
}
