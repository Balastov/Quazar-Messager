import { desktop } from "./desktop";
import { useCallStore } from "../store/call";
import { useVoiceStore } from "../store/voice";
import { useAuthStore } from "../store/auth";
import { socket } from "../ws/socket";
import { startOverlay } from "./overlay";
import { startGames } from "./games";
import { openAppLink } from "./openAppLink";

export function startDesktop() {
  const bridge = desktop();
  if (!bridge) return;
  const busy = () => {
    const call = useCallStore.getState().phase;
    bridge.setSessionBusy((call !== "idle" && call !== "ended") || useVoiceStore.getState().status !== "idle");
  };
  busy(); useCallStore.subscribe(busy); useVoiceStore.subscribe(busy);
  startOverlay(bridge);
  startGames(bridge);
  // Возврат из браузера: Яндекс ID, Битрикс24 (#bitrix24&…) или ключ доступа (#passkey=код, см. auth/desktopPasskey.ts).
  const authReturn = (fragment: string) => {
    if (fragment.startsWith("#passkey=")) window.location.assign(`/auth/passkey${fragment}`);
    else if (fragment.startsWith("#bitrix24&")) window.location.assign(`/auth/bitrix24#${fragment.slice("#bitrix24&".length)}`);
    else window.location.assign(`/auth/yandex${fragment}`);
  };
  bridge.onAuthReturn(authReturn);
  void bridge.takeAuthReturn().then(fragment => { if (fragment) authReturn(fragment); }).catch(() => {});
  bridge.onOpenLink?.(path => { openAppLink(path); });
  void bridge.takeOpenLink?.().then(path => { if (path) openAppLink(path); }).catch(() => {});
  useAuthStore.subscribe((state, before) => { if (state.user?.id !== before.user?.id) bridge.clearNotifications(); });
  bridge.onNavigate(route => {
    if (route.kind === "resume") { socket.reconnectNow(); window.dispatchEvent(new Event("online")); }
    else if (route.kind === "door" && route.starId && route.channelId) window.dispatchEvent(new CustomEvent("quazar-star-door", { detail: route }));
    // Зелёный колокольчик: id уведомления едет в messageId (десктоп пропускает только известные поля).
    else if (route.kind === "inbox") window.dispatchEvent(new CustomEvent("quazar-open-inbox", { detail: { notificationId: route.messageId, starId: route.starId, channelId: route.channelId } }));
    else if (route.kind === "star" && route.starId && route.channelId) window.dispatchEvent(new CustomEvent("quazar-open-star", { detail: route }));
    else if (route.kind === "call" && route.callId) window.dispatchEvent(new CustomEvent("quazar-open-call", { detail: route }));
    else if (route.chatId) window.dispatchEvent(new CustomEvent("quazar-open-chat", { detail: route }));
  });
}
