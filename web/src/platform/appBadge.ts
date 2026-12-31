/**
 * Число непрочитанных на значке приложения: Dock на macOS, красный кружок на панели задач Windows
 * (десктоп), значок установленного PWA (navigator.setAppBadge). Считаем то же, что на «Чатах» и
 * «Созвездии» в меню: чаты и каналы Звёзд, кроме тех, где уведомления выключены.
 */
import type { StarDetail } from "../api/stars";
import { channelLevel, chatLevel, useNotifyStore } from "../notifications/levels";
import { useStarsStore } from "../store/stars";
import { useUnreadStore } from "../store/unread";
import { desktop } from "./desktop";

type StarUnread = Record<string, { starId: string; count: number }>;

/** Непрочитанное по разделам меню: чаты и Звёзды, выключенные не считаются. */
export function unreadTotals(
  chatCounts: Record<string, number>,
  settings: Parameters<typeof chatLevel>[0],
  starUnread: StarUnread,
  details: Record<string, StarDetail | undefined>,
  now = Date.now(),
): { chats: number; stars: number } {
  const chats = Object.entries(chatCounts).reduce(
    (sum, [chatId, n]) => (chatLevel(settings, chatId) === "none" ? sum : sum + n), 0);
  const stars = Object.entries(starUnread).reduce((sum, [channelId, u]) => {
    const star = details[u.starId];
    const room = star?.kind !== "guide" && star?.channels.find((c) => c.id === channelId)?.kind === "planet";
    return channelLevel(settings, u.starId, channelId, now, room) === "none" ? sum : sum + u.count;
  }, 0);
  return { chats, stars };
}

/** Надпись в кружке на панели задач Windows: «1»…«9», дальше «9+». */
export const badgeLabel = (count: number) => (count > 9 ? "9+" : String(count));

/** Красный кружок с числом, 32×32 (Windows сама уменьшит до 16 на обычном экране). */
export function drawBadge(count: number): string | null {
  if (count <= 0 || typeof document === "undefined") return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#e5484d";
    ctx.beginPath();
    ctx.arc(16, 16, 16, 0, Math.PI * 2);
    ctx.fill();
    const label = badgeLabel(count);
    ctx.fillStyle = "#ffffff";
    ctx.font = `bold ${label.length > 1 ? 17 : 21}px "Segoe UI", Arial, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, 16, 17);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

/** Следить за непрочитанным и показывать его на значке приложения. Возвращает «перестать». */
export function startAppBadge(): () => void {
  const bridge = desktop();
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & {
    setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void>;
  }) : undefined;
  // Старый десктоп без значка: navigator.setAppBadge в Electron работает только на macOS — не трогаем.
  if (bridge && !bridge.setBadge) return () => {};
  if (!bridge && !nav?.setAppBadge) return () => {};
  let last = -1;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const apply = () => {
    timer = null;
    const { chats, stars } = unreadTotals(useUnreadStore.getState().counts, useNotifyStore.getState().settings,
      useStarsStore.getState().unread, useStarsStore.getState().details);
    const count = chats + stars;
    if (count === last) return;
    last = count;
    if (bridge?.setBadge) {
      bridge.setBadge({ count, icon: bridge.platform === "win32" ? drawBadge(count) : null });
    } else if (count > 0) {
      void nav!.setAppBadge!(count).catch(() => undefined);
    } else {
      void (nav!.clearAppBadge?.() ?? nav!.setAppBadge!(0)).catch(() => undefined);
    }
  };
  // Пачка событий (загрузка, переподключение) — одно обновление значка.
  const schedule = () => { if (!timer) timer = setTimeout(apply, 300); };
  const stops = [useUnreadStore.subscribe(schedule), useNotifyStore.subscribe(schedule), useStarsStore.subscribe(schedule)];
  apply();
  return () => {
    for (const stop of stops) stop();
    if (timer) clearTimeout(timer);
    if (bridge?.setBadge) bridge.setBadge({ count: 0, icon: null });
    else void nav?.clearAppBadge?.().catch(() => undefined);
  };
}
