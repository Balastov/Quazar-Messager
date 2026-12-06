/**
 * Приложение для Android (2.21.0+, нативный модуль QuazarNotify): уведомления о сообщениях оно
 * строит само, с «Ответить» и «Прочитано» прямо в шторке, а частые чаты показывает в окне
 * «Поделиться» (Direct Share). Для этого ему нужно знать:
 * - вход (тот же токен, что у сайта) и id аккаунта — чтобы отправить ответ, когда сайт не открыт;
 * - открытый ключ аккаунта и ключи собеседников, которым мы доверяем (quazar_trusted_keys), —
 *   ответ в личный чат шифруется на них (ENC2). Секретный ключ приложению не отдаём;
 * - свежие чаты с аватарами — для ярлыков «Поделиться».
 * Вышли из аккаунта — всё это стирается, уведомления и ярлыки убираются.
 * Открыли чат — его уведомление в шторке больше не нужно.
 *
 * В браузере и в старых версиях приложения модуля нет — всё это молча не работает.
 */
import type { Chat } from "../api/types";
import { trustedPublicKeys, verifiedPeerIds } from "../crypto/trust";
import { useAuthStore } from "../store/auth";
import { chatTitle, useChatStore } from "../store/chat";
import { useE2EStore } from "../store/e2e";
import { useStarsStore } from "../store/stars";

export interface ShareTarget {
  chatId: string;
  name: string;
  /** PNG в base64 (без «data:»); пусто — значок приложения. */
  icon: string;
}

export interface NotifySessionData {
  apiBase: string;
  token: string;
  userId: string;
  publicKey?: string;
  trusted: Record<string, string>;
  /** Чей код сверили: смена их ключа не даёт ответить из уведомления. Остальные новые ключи приложение принимает само. */
  verified: string[];
}

export interface AndroidNotifyPlugin {
  setSession(session: NotifySessionData): Promise<void>;
  clearSession(): Promise<void>;
  cancel(options: { key: string }): Promise<void>;
  setShareTargets(options: { targets: ShareTarget[] }): Promise<void>;
}

interface CapacitorGlobal {
  getPlatform?(): string;
  Plugins?: { QuazarNotify?: AndroidNotifyPlugin };
}

export function androidNotifyPlugin(): AndroidNotifyPlugin | undefined {
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (cap?.getPlatform?.() !== "android") return undefined;
  return cap.Plugins?.QuazarNotify;
}

/** Сколько чатов отдаём в «Поделиться» (Android сам покажет 4–8). */
export const SHARE_TARGETS = 8;
/** Ярлыки Android меняет не чаще, чем разрешает система, — не дёргаем на каждое сообщение. */
const TARGETS_DELAY_MS = 3000;
const ICON_PX = 192;

/** Что отдать приложению для ответа из уведомления; null — входа нет. */
export function sessionData(): NotifySessionData | null {
  const { token, user } = useAuthStore.getState();
  if (!token || !user?.id) return null;
  const e2e = useE2EStore.getState();
  // Свой ключ — только когда он точно ключ аккаунта: иначе ответ не прочитать на других устройствах.
  const publicKey = e2e.status === "ready" && e2e.userId === user.id ? e2e.accountPublicKey : null;
  return {
    apiBase: new URL("/api", window.location.origin).href,
    token,
    userId: user.id,
    ...(publicKey ? { publicKey } : {}),
    trusted: trustedPublicKeys(),
    verified: verifiedPeerIds(),
  };
}

/** Чаты для «Поделиться»: свежие сверху, без «Новостей». */
export function shareChats(chats: Chat[], limit = SHARE_TARGETS): Chat[] {
  const time = (ch: Chat) => Date.parse(ch.last_activity_at ?? ch.last_message?.created_at ?? ch.created_at) || 0;
  return chats
    .filter((ch) => ch.type === "direct" || ch.type === "group" || ch.type === "saved")
    .map((ch, i) => ({ ch, i, t: time(ch) }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .slice(0, limit)
    .map(({ ch }) => ch);
}

function chatAvatar(chat: Chat, myId: string | undefined): string | null {
  if (chat.type !== "direct") return null;
  return chat.members.find((m) => m.user.id !== myId)?.user.avatar_url ?? null;
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w));
  if (!words.length) return "?";
  const pick = words.length > 1 ? Array.from(words[0])[0] + Array.from(words[1])[0] : Array.from(words[0]).slice(0, 2).join("");
  return pick.toUpperCase();
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/** Значок ярлыка: фото собеседника или буквы на цвете приложения. Android обрежет его по маске. */
export async function renderIcon(name: string, avatarUrl: string | null): Promise<string> {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = ICON_PX;
    canvas.height = ICON_PX;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    const img = avatarUrl ? await loadImage(avatarUrl) : null;
    if (img && img.naturalWidth && img.naturalHeight) {
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, ICON_PX, ICON_PX);
    } else {
      ctx.fillStyle = "#6c63ff";
      ctx.fillRect(0, 0, ICON_PX, ICON_PX);
      ctx.fillStyle = "#ffffff";
      ctx.font = `600 ${Math.round(ICON_PX * 0.26)}px system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(initials(name), ICON_PX / 2, ICON_PX / 2);
    }
    const url = canvas.toDataURL("image/png");
    return url.startsWith("data:image/png") ? url.slice(url.indexOf(",") + 1) : "";
  } catch {
    // Чужой адрес фото «испортил» холст — значок приложения.
    return "";
  }
}

let started = false;
let lastSession: string | null = null;
let lastTargets: string | null = null;
let targetsTimer: ReturnType<typeof setTimeout> | null = null;
let lastActiveChat: string | null = null;
let lastActiveChannel: string | null = null;

function syncSession(plugin: AndroidNotifyPlugin) {
  const data = sessionData();
  // Вход есть, а профиль ещё не загружен — подождём, а не стираем.
  if (!data && useAuthStore.getState().token) return;
  const key = data ? JSON.stringify(data) : "none";
  if (key === lastSession) return;
  lastSession = key;
  if (data) {
    void plugin.setSession(data).catch(() => { lastSession = null; });
  } else {
    // Вышли (или страница открылась без входа) — забыть вход, убрать уведомления и ярлыки.
    lastTargets = null;
    void plugin.clearSession().catch(() => {});
  }
}

function scheduleTargets(plugin: AndroidNotifyPlugin) {
  if (targetsTimer) clearTimeout(targetsTimer);
  targetsTimer = setTimeout(() => {
    targetsTimer = null;
    void syncTargets(plugin);
  }, TARGETS_DELAY_MS);
}

export async function syncTargets(plugin: AndroidNotifyPlugin): Promise<void> {
  const myId = useAuthStore.getState().user?.id;
  if (!myId || !useAuthStore.getState().token) return;
  const chats = shareChats(useChatStore.getState().chats);
  if (!chats.length) return;
  const plan = chats.map((ch) => ({ chatId: ch.id, name: chatTitle(ch, myId), avatar: chatAvatar(ch, myId) }));
  const key = JSON.stringify(plan);
  if (key === lastTargets) return;
  lastTargets = key;
  const targets: ShareTarget[] = [];
  for (const item of plan) targets.push({ chatId: item.chatId, name: item.name, icon: await renderIcon(item.name, item.avatar) });
  // Пока рисовали — вышли из аккаунта или список сменился: эти ярлыки уже не нужны.
  if (lastTargets !== key || !useAuthStore.getState().token) return;
  try {
    await plugin.setShareTargets({ targets });
  } catch {
    lastTargets = null;
  }
}

/** Открыли чат или Спутник — его уведомление в шторке больше не нужно.
 *  again — вернулись в приложение: пока его не было, по открытому чату могло прийти уведомление. */
function cancelOpened(plugin: AndroidNotifyPlugin, again = false) {
  const chatId = useChatStore.getState().activeChatId;
  if (chatId !== lastActiveChat || again) {
    lastActiveChat = chatId;
    if (chatId) void plugin.cancel({ key: `chat:${chatId}` }).catch(() => {});
  }
  const stars = useStarsStore.getState();
  const channelId = stars.activeStarId ? (stars.activeChannelByStar[stars.activeStarId] ?? null) : null;
  if (channelId !== lastActiveChannel || again) {
    lastActiveChannel = channelId;
    if (channelId) void plugin.cancel({ key: `star:${channelId}` }).catch(() => {});
  }
}

let stop: (() => void)[] = [];

export function startAndroidSession() {
  const plugin = androidNotifyPlugin();
  if (!plugin || started) return;
  started = true;
  syncSession(plugin);
  const onVisibility = () => {
    // Ключам собеседников события нет: доверие меняется при открытии чатов — сверяем, уходя в фон.
    if (document.visibilityState === "hidden") syncSession(plugin);
    else cancelOpened(plugin, true);
  };
  document.addEventListener("visibilitychange", onVisibility);
  stop = [
    useAuthStore.subscribe(() => { syncSession(plugin); scheduleTargets(plugin); }),
    useE2EStore.subscribe(() => syncSession(plugin)),
    useChatStore.subscribe((st, prev) => {
      if (st.chats !== prev.chats) scheduleTargets(plugin);
      if (st.activeChatId !== prev.activeChatId) cancelOpened(plugin);
    }),
    useStarsStore.subscribe((st, prev) => {
      if (st.activeStarId !== prev.activeStarId || st.activeChannelByStar !== prev.activeChannelByStar) cancelOpened(plugin);
    }),
    () => document.removeEventListener("visibilitychange", onVisibility),
  ];
}

/** Для тестов. */
export function resetAndroidSession() {
  for (const fn of stop) fn();
  stop = [];
  started = false;
  lastSession = null;
  lastTargets = null;
  lastActiveChat = null;
  lastActiveChannel = null;
  if (targetsTimer) clearTimeout(targetsTimer);
  targetsTimer = null;
}
