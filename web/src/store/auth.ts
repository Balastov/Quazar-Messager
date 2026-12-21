import { markFreshLogin } from "../auth/freshLogin";
import { forgetLoginMethod } from "../auth/loginVia";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import axios from "axios";
import { http, setAuthToken } from "../api/client";
import { usersApi } from "../api/users";
import { socket } from "../ws/socket";
import { ensurePushSubscription, dropPushSubscription } from "../notifications/push";
import { dropAndroidPush, syncAndroidPush } from "../platform/androidPush";
import {setNotificationUser} from "../notifications/delivery";
import { useE2EStore } from "./e2e";
import { useStarsStore } from "./stars";
import { useNotifyStore } from "../notifications/levels";
import { useAdminStore } from "./admin";
import { useVoiceStore } from "./voice";
import { useDoorsStore } from "./doors";
import { useWallpaperStore } from "./wallpaper";
import type { User } from "../api/types";
import { useUnreadStore } from "./unread";
import { clearOfflineData } from "../offline/vault";
import { resetOutbox } from "../offline/outbox";
import { RECONNECT_EVENT } from "../offline/connection";
import { clearVoiceTranscripts } from "../attachments/transcription";
import { ejectedResponse, tokenOwner, wipeAfterEject } from "../auth/eject";

interface AuthState {
  token: string | null;
  user: User | null;
  phonePromptPending: boolean;
  dismissPhonePrompt: () => void;
  setToken: (token: string, beforeSession?: (user: User) => Promise<void>) => Promise<void>;
  setUser: (user: User) => void;
  refreshSession: (token: string) => Promise<void>;
  /** reason и source — для журнала входов на сервере: почему приложение вышло. */
  logout: (reason?: LogoutReason, source?: string) => void;
}

/** Почему приложение выходит из аккаунта (коды — как в backend/app/core/auth_log.py). */
export type LogoutReason = "button" | "forget_device" | "ejected" | "switch_account" | "device_connect" | "rejected" | "unknown";

/** «GET /users/me» — какой запрос получил 401 (без параметров). */
function requestName(config: { method?: string; url?: string } | undefined): string {
  return `${(config?.method ?? "").toUpperCase()} ${(config?.url ?? "").split("?")[0]}`.trim().slice(0, 120);
}

// Сервер перестал принимать сессию (заблокировали аккаунт, токен устарел) — выходим,
// а не оставляем экран с неработающими запросами.
http.interceptors.response.use(undefined, (err) => {
  const sentToken = axios.isAxiosError(err) && !!err.config?.headers?.Authorization;
  if (sentToken && axios.isAxiosError(err) && err.response?.status === 401 && useAuthStore.getState().token &&
      err.config?.headers?.Authorization === http.defaults.headers.common["Authorization"]) {
    leaveRejected(err, requestName(err.config));
  }
  return Promise.reject(err);
});

/**
 * Сервер отказал сессии: выходим. Если вход завершило «Катапультирование» — сначала стираем
 * с устройства ключи переписки.
 */
function leaveRejected(err: unknown, source: string) {
  const state = useAuthStore.getState();
  if (!ejectedResponse(err)) { state.logout("rejected", source); return; }
  const token = state.token;
  void wipeAfterEject(state.user?.id ?? tokenOwner(token), () => {
    if (useAuthStore.getState().token === token) useAuthStore.getState().logout("ejected");
  });
}

function afterAuth(token: string, userId: string) {
  setNotificationUser(userId);
  socket.connect(token);
  void useE2EStore.getState().sync(userId);
  void ensurePushSubscription();
  void syncAndroidPush();
  void useWallpaperStore.getState().load();
}

function persistedToken(): string | null {
  try { return JSON.parse(localStorage.getItem("quazar-auth") ?? "null")?.state?.token ?? null; }
  catch { return null; }
}

async function loginLock<T>(work: () => Promise<T>): Promise<T> {
  return navigator.locks?.request ? navigator.locks.request("quazar-account-login", work) : work();
}
let authRevision = 0;

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      token: null,
      user: null,
      phonePromptPending: false,
      dismissPhonePrompt: () => set({ phonePromptPending: false }),

      setToken: async (token, beforeSession) => {
        const initial = persistedToken();
        await loginLock(async () => {
          const revision = authRevision;
          if (persistedToken() !== initial) throw new Error("В другой вкладке изменился аккаунт. Обновите страницу");
          setAuthToken(token);
          try {
            const user = await usersApi.me();
            if (revision !== authRevision || persistedToken() !== initial) throw new Error("Вход отменён или аккаунт изменился");
            if (beforeSession) await beforeSession(user);
            if (revision !== authRevision || persistedToken() !== initial) throw new Error("Вход отменён или аккаунт изменился");
            setAuthToken(token);
            set({ token, user, phonePromptPending: !user.phone_verified_at });
            markFreshLogin();
            afterAuth(token, user.id);
          } catch (error) {
            if (http.defaults.headers.common["Authorization"] === `Bearer ${token}`) setAuthToken(get().token);
            throw error;
          }
        });
      },

      setUser: (user) => { if (get().token && get().user?.id === user.id) set({ user }); },
      refreshSession: async (token) => {
        authRevision++;
        if (!get().user) { await get().setToken(token); return; }
        setAuthToken(token);
        set({ token });
        socket.connect(token);
        const user = await usersApi.me();
        if (get().token === token) set({ user });
      },

      logout: (reason = "unknown", source) => {
        clearVoiceTranscripts();
        resetOutbox();
        void clearOfflineData().catch(() => {});
        authRevision++;
        const token = get().token;
        if (token) void http.delete("/auth/devices/current", { headers: { Authorization: `Bearer ${token}` },
          params: { reason, ...(source ? { source } : {}) } }).catch(() => {});
        void dropPushSubscription();
        void dropAndroidPush();
        setNotificationUser(null);
        setAuthToken(null);
        socket.disconnect();
        void import("./call").then(({ useCallStore }) => useCallStore.getState().hangup()).catch(() => {});
        useE2EStore.getState().reset();
        forgetLoginMethod();
        void useVoiceStore.getState().leave();
        useDoorsStore.getState().reset();
        useStarsStore.getState().reset();
        useNotifyStore.getState().reset();
        void import("./inbox").then(({ useInboxStore }) => useInboxStore.getState().reset()).catch(() => {});
        void import("./reminders").then(({ useRemindersStore }) => useRemindersStore.getState().reset()).catch(() => {});
        useUnreadStore.getState().replace({});
        useAdminStore.getState().reset();
        useWallpaperStore.getState().reset();
        set({ token: null, user: null, phonePromptPending: false });
      },
    }),
    {
      name: "quazar-auth",
      onRehydrateStorage: () => (state) => {
        if (state?.token) {
          const token = state.token;
          setAuthToken(token);
          // Хранилище читается синхронно, ещё внутри create(): проверяем сессию, когда стор уже готов.
          void Promise.resolve().then(() => restoreSession(token));
        } else { setNotificationUser(null); void dropPushSubscription(); }
      },
    }
  )
);

/** Сервер отказал сессии — а не просто не ответил. Только тогда выходим из аккаунта. */
export function sessionRejected(err: unknown): boolean {
  return axios.isAxiosError(err) && err.response?.status === 401;
}

/** Паузы между повторными проверками сессии, пока нет связи с сервером. */
export const RESTORE_RETRY_MS = [2000, 5000, 10000, 20000, 30000];

/**
 * Проверяет сохранённую сессию при запуске. Нет сети, телефон только проснулся, сервер
 * перезапускается — остаёмся в аккаунте и пробуем снова (сразу, как появится сеть или приложение
 * откроют). Выходим, только если сервер ответил, что сессия завершена.
 */
function restoreSession(token: string) {
  let attempt = 0, inFlight = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ours = () => useAuthStore.getState().token === token;
  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener("online", retryNow);
    window.removeEventListener(RECONNECT_EVENT, retryNow);
    document.removeEventListener("visibilitychange", onVisible);
  };
  const check = async () => {
    if (!ours()) { stop(); return; }
    if (inFlight) return;
    inFlight = true;
    try {
      const user = await usersApi.me();
      stop();
      if (!ours()) return;
      useAuthStore.setState({ user });
      afterAuth(token, user.id);
    } catch (err) {
      if (!ours()) { stop(); return; }
      if (sessionRejected(err)) { stop(); leaveRejected(err, "GET /users/me"); return; }
      clearTimeout(timer);
      timer = setTimeout(() => void check(), RESTORE_RETRY_MS[Math.min(attempt++, RESTORE_RETRY_MS.length - 1)]);
    } finally {
      inFlight = false;
    }
  };
  function retryNow() { clearTimeout(timer); void check(); }
  function onVisible() { if (document.visibilityState === "visible") retryNow(); }
  window.addEventListener("online", retryNow);
  window.addEventListener(RECONNECT_EVENT, retryNow);
  document.addEventListener("visibilitychange", onVisible);
  void check();
}

/**
 * Браузер стёр вход в localStorage, а запасная копия цела (auth/sessionBackup.ts): берём её, как
 * сохранённый вход при запуске, — с той же проверкой сессии на сервере и выходом только на 401.
 */
export function adoptSavedToken(token: string): void {
  if (useAuthStore.getState().token) return;
  setAuthToken(token);
  useAuthStore.setState({ token });
  restoreSession(token);
}

let sessionCheck: ReturnType<typeof setTimeout> | undefined;
if (typeof window !== "undefined") {
  window.addEventListener("quazar-session-check", event => {
    const token = (event as CustomEvent<{ token: string }>).detail?.token;
    clearTimeout(sessionCheck);
    sessionCheck = setTimeout(() => {
      if (!token || useAuthStore.getState().token !== token) return;
      void usersApi.me().then(() => {
        if (useAuthStore.getState().token === token) socket.connect(token);
      }).catch(err => {
        // На 401 выйдет перехватчик; без связи проверим ещё раз, иначе сокет так и останется закрытым.
        if (!sessionRejected(err) && useAuthStore.getState().token === token) {
          window.dispatchEvent(new CustomEvent("quazar-session-check", { detail: { token } }));
        }
      });
    }, 5000);
  });
  window.addEventListener("storage", event => {
    if (event.key !== "quazar-auth") return;
    const token = useAuthStore.getState().token;
    if (token && persistedToken() !== token) window.location.reload();
  });
}
