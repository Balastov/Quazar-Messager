import { create } from "zustand";
import { socket } from "../ws/socket";

/** Столько без связи с сервером — уже не обычное переподключение: работаем с сохранённым. */
export const OFFLINE_AFTER_MS = 6000;

interface ConnectionState {
  /** Сокета нет дольше OFFLINE_AFTER_MS: сервер недоступен (или нет интернета). */
  offline: boolean;
}

export const useConnectionStore = create<ConnectionState>(() => ({ offline: false }));

let timer: ReturnType<typeof setTimeout> | undefined;
/** Сокет в тестах бывает заглушкой без этих методов. */
const socketOpen = () => {
  try { return socket.isOpen(); } catch { return false; }
};
function update(open: boolean): void {
  if (open) {
    clearTimeout(timer);
    timer = undefined;
    if (useConnectionStore.getState().offline) useConnectionStore.setState({ offline: false });
    return;
  }
  if (timer !== undefined) return;
  timer = setTimeout(() => {
    timer = undefined;
    if (!socketOpen()) useConnectionStore.setState({ offline: true });
  }, OFFLINE_AFTER_MS);
}

let watching = false;
/** Начать следить за связью — с экрана мессенджера (OfflineBanner): до входа «нет связи» не нужно. */
export function watchConnection(): void {
  if (watching) return;
  watching = true;
  update(socketOpen());
  socket.onStatus(update);
}

/** Дождаться, что связи нет (сразу, если её уже нет). Пока сервер отвечает, не завершается. */
export function whenOffline(): Promise<void> {
  if (useConnectionStore.getState().offline) return Promise.resolve();
  return new Promise(resolve => {
    const off = useConnectionStore.subscribe(state => { if (state.offline) { off(); resolve(); } });
  });
}

/** Нет ответа сервера вообще (обрыв, таймаут, блокировка) — в отличие от отказа с кодом. */
export function isNetworkError(error: unknown): boolean {
  const e = error as { isAxiosError?: boolean; response?: unknown } | null;
  return !!e?.isAxiosError && !e.response;
}

/**
 * Запрос к серверу, а если связи нет (или ответа так и не будет) — запасной вариант с устройства.
 * Сервер ответил отказом (4xx/5xx) — это ошибка, а не «нет связи»: её пробрасываем.
 */
export function orOffline<T>(online: Promise<T>, offline: () => Promise<T> | T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let off: () => void = () => {};
    const finish = (run: () => void) => { if (settled) return; settled = true; off(); run(); };
    const useOffline = () => finish(() => { Promise.resolve().then(offline).then(resolve, reject); });
    online.then(
      value => finish(() => resolve(value)),
      error => (isNetworkError(error) ? useOffline() : finish(() => reject(error))),
    );
    if (useConnectionStore.getState().offline) { useOffline(); return; }
    off = useConnectionStore.subscribe(state => { if (state.offline) useOffline(); });
    if (settled) off();
  });
}
