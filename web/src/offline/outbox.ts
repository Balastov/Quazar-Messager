import { create } from "zustand";
import { loadSnapshot, saveSnapshot } from "./vault";

/**
 * Очередь исходящих: сообщение, написанное без связи с сервером, ждёт здесь с «часиками» и уходит
 * само, когда связь появится. Хранится в зашифрованном хранилище устройства (vault.ts) открытым
 * текстом внутри — шифруется E2E в момент отправки, на актуальный ключ собеседника. Повтор
 * отправки сервер узнаёт по clientId и второго сообщения не создаёт.
 */
export interface OutboxItem {
  clientId: string;
  chatId: string;
  text: string;
  replyToId?: string | null;
  createdAt: string;
  /** waiting — ждёт связи, sending — уходит сейчас, failed — сервер отказал (см. error). */
  state: "waiting" | "sending" | "failed";
  error?: string | null;
}

interface OutboxState {
  userId: string | null;
  items: OutboxItem[];
}

export const useOutboxStore = create<OutboxState>(() => ({ userId: null, items: [] }));

export function newClientId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
}

let loading: { userId: string; done: Promise<void> } | null = null;

/** Поднять очередь аккаунта из хранилища (после перезапуска приложения). */
export function loadOutbox(userId: string): Promise<void> {
  if (useOutboxStore.getState().userId === userId) return Promise.resolve();
  if (loading?.userId === userId) return loading.done;
  const done = (async () => {
    const saved = await loadSnapshot<OutboxItem[]>(userId, "outbox").catch(() => null);
    if (loading?.userId !== userId) return;
    // «Уходило» в прошлый раз и прервалось — значит, ждёт: сервер узнает повтор по метке.
    const restored = (Array.isArray(saved?.value) ? saved.value : []).map(item =>
      item.state === "sending" ? { ...item, state: "waiting" as const } : item);
    useOutboxStore.setState({ userId, items: restored });
    loading = null;
  })();
  loading = { userId, done };
  return done;
}

let writes: Promise<void> = Promise.resolve();
/** Пишем сразу и по очереди: черновик уже очищен — сообщение не должно пропасть при закрытии. */
function persist(): Promise<void> {
  writes = writes.then(() => {
    const { userId, items } = useOutboxStore.getState();
    return userId ? saveSnapshot(userId, "outbox", items).catch(() => {}) : undefined;
  });
  return writes;
}

export async function enqueue(userId: string, item: Omit<OutboxItem, "state" | "createdAt"> & { createdAt?: string }): Promise<void> {
  // Сначала поднимаем сохранённую очередь — иначе запись новой её затёрла бы.
  await loadOutbox(userId);
  const state = useOutboxStore.getState();
  if (state.userId !== userId || state.items.some(existing => existing.clientId === item.clientId)) return;
  const entry: OutboxItem = { ...item, createdAt: item.createdAt ?? new Date().toISOString(), state: "waiting" };
  useOutboxStore.setState({ items: [...state.items, entry] });
  await persist();
}

export function updateOutboxItem(clientId: string, patch: Partial<OutboxItem>): void {
  useOutboxStore.setState(state => ({ items: state.items.map(item => (item.clientId === clientId ? { ...item, ...patch } : item)) }));
  void persist();
}

export function removeOutboxItem(clientId: string): void {
  useOutboxStore.setState(state => ({ items: state.items.filter(item => item.clientId !== clientId) }));
  void persist();
}

/** Выход из аккаунта: очередь забываем (хранилище стирает clearOfflineData). */
export function resetOutbox(): void {
  loading = null;
  useOutboxStore.setState({ userId: null, items: [] });
}

/** Для тестов: дождаться записи очереди. */
export function flushOutboxWrites(): Promise<void> {
  return writes;
}
