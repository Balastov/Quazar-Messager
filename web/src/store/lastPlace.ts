/**
 * Где человек был, когда закрыл приложение: Комната или Планета. При следующем входе на этом же
 * устройстве предлагаем вернуться (ReturnToPlace), пока там кто-то есть, но не дольше 12 часов.
 *
 * Запись живёт, только пока человек в комнате: вышел сам, перешёл в другое место, его вывели или
 * комнату закрыли — стираем. Остаётся, лишь если страница закрылась (вкладка, приложение, перезагрузка,
 * сбой): тогда соединение рвётся вместе со страницей.
 */
import { useVoiceStore } from "./voice";

export interface LastPlace { userId: string; starId: string; channelId: string; at: number }

export const LAST_PLACE_KEY = "quazar.last-place.v1";
export const LAST_PLACE_TTL = 12 * 60 * 60_000;
const HEARTBEAT = 60_000;

export function readLastPlace(userId: string | undefined, now = Date.now()): LastPlace | null {
  if (!userId) return null;
  try {
    const v = JSON.parse(localStorage.getItem(LAST_PLACE_KEY) ?? "null") as Partial<LastPlace> | null;
    if (!v || v.userId !== userId || typeof v.starId !== "string" || typeof v.channelId !== "string" || typeof v.at !== "number") return null;
    if (now - v.at > LAST_PLACE_TTL || v.at > now + 60_000) { clearLastPlace(); return null; }
    return v as LastPlace;
  } catch { return null; }
}

export function clearLastPlace(): void {
  try { localStorage.removeItem(LAST_PLACE_KEY); } catch { /* Без хранилища предлагать нечего. */ }
}

function saveLastPlace(place: LastPlace): void {
  try { localStorage.setItem(LAST_PLACE_KEY, JSON.stringify(place)); } catch { /* Не запомним — не предложим. */ }
}

/** Следить за комнатой, пока человек вошёл в аккаунт (MessengerPage). Возвращает отписку. */
export function trackLastPlace(userId: string): () => void {
  // Страница закрывается: LiveKit рвёт соединение сам (disconnectOnPageLeave) — это не «вышел».
  let unloading = false;
  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  const touch = () => {
    const { status, starId, channelId } = useVoiceStore.getState();
    if (status !== "idle" && status !== "connecting" && starId && channelId) saveLastPlace({ userId, starId, channelId, at: Date.now() });
  };
  const onPageHide = () => { unloading = true; touch(); };
  const onPageShow = () => { unloading = false; };
  const onBeforeUnload = () => {
    unloading = true; touch();
    // «Уйти со страницы?» могли отменить — тогда страница живёт дальше.
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => { unloading = false; }, 3000);
  };
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("beforeunload", onBeforeUnload);
  const heartbeat = setInterval(touch, HEARTBEAT);
  const unsubscribe = useVoiceStore.subscribe((st, prev) => {
    if (st.status === "connected" && (prev.status !== "connected" || st.channelId !== prev.channelId)) touch();
    else if (st.status === "idle" && prev.status !== "idle" && !unloading) clearLastPlace();
  });
  return () => {
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("beforeunload", onBeforeUnload);
    clearInterval(heartbeat); clearTimeout(resetTimer);
    unsubscribe();
  };
}
