/**
 * Сообщения для оверлея десктопа: пока я в комнате или звонке, а окно Quazar не впереди (например,
 * идёт игра в оконном режиме без рамки), новое сообщение чата, Спутника или чата комнаты видно в
 * оверлее с кнопкой «Открыть». Полноэкранные игры Windows прячут системные уведомления — оверлей
 * поверх таких окон и есть способ не пропустить сообщение.
 *
 * Сюда пишет notifications/notify.ts — там, где решено показать системное уведомление (уже учтены
 * «не беспокоить», выключенные уведомления и заглушённые чаты). Модуль без зависимостей от
 * сторов, чтобы не замкнуть импорт notify ↔ overlay.
 */
import { create } from "zustand";

/** Куда ведёт «Открыть». */
export type OverlayMessageTarget =
  | { chatId: string }
  | { starId: string; channelId: string; messageId?: string; threadId?: string | null };

export interface OverlayMessage {
  /** Ключ разговора: одна всплывашка на чат, новое сообщение обновляет её. */
  key: string;
  title: string;
  text: string;
  /** Сколько сообщений пришло, пока всплывашка висит. */
  count: number;
  target: OverlayMessageTarget;
  /** До какого момента (мс) показывать. */
  until: number;
}

/** Сколько висит всплывашка сообщения после последнего сообщения в этом разговоре. */
export const OVERLAY_MESSAGE_MS = 20_000;
const MAX = 3;

interface OverlayMessagesStore {
  items: OverlayMessage[];
  add(message: { title: string; text: string; target: OverlayMessageTarget }, now?: number): void;
  remove(key: string): void;
  prune(now: number): void;
}

export const messageKey = (target: OverlayMessageTarget) =>
  "chatId" in target ? `chat-${target.chatId}` : `star-${target.channelId}-${target.threadId ?? ""}`;

export const useOverlayMessages = create<OverlayMessagesStore>((set, get) => ({
  items: [],
  add({ title, text, target }, now = Date.now()) {
    const key = messageKey(target);
    const previous = get().items.find((m) => m.key === key);
    const next: OverlayMessage = { key, title, text, target, count: (previous?.count ?? 0) + 1, until: now + OVERLAY_MESSAGE_MS };
    // Новое — сверху; не больше трёх разговоров.
    set({ items: [next, ...get().items.filter((m) => m.key !== key && m.until > now)].slice(0, MAX) });
  },
  remove(key) {
    set({ items: get().items.filter((m) => m.key !== key) });
  },
  prune(now) {
    const items = get().items.filter((m) => m.until > now);
    if (items.length !== get().items.length) set({ items });
  },
}));

/** Записать сообщение для оверлея (сам оверлей решит, показывать ли: только в комнате или звонке). */
export function overlayMessage(message: { title: string; text: string; target: OverlayMessageTarget }): void {
  useOverlayMessages.getState().add(message);
}
