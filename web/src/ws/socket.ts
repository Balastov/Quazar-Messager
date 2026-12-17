import type { WsEvent } from "../api/types";
import { publicOrigin } from "../platform/desktop";
import { RECONNECT_EVENT } from "../offline/connection";
import { clientName } from "../platform/clientName";

type Handler = (event: WsEvent) => void;

/** Как часто проверяем, жив ли сокет. Свёрнутая вкладка может тикать реже — это не страшно. */
const KEEPALIVE_MS = 25_000;
/** Столько ждём ответа на ping; молчит — соединение «зависло» (сон ноутбука, смена сети). */
const PONG_WAIT_MS = 10_000;
type StatusHandler = (open: boolean) => void;

export type Activity = "active" | "idle";

function wsUrl(token: string, activity: Activity): string {
  const origin = new URL(publicOrigin());
  const proto = origin.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${origin.host}/ws?token=${encodeURIComponent(token)}&state=${activity}&client=${encodeURIComponent(clientName())}`;
}

/**
 * Пауза перед переподключением: 1,5–3 с, затем вдвое дольше до 15–30 с, со случайным разбросом —
 * чтобы после перезапуска сервера тысячи клиентов не стучались в одну и ту же секунду.
 */
export function reconnectDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(30_000, 3000 * 2 ** Math.min(attempt, 4));
  return Math.round(base * (0.5 + random() * 0.5));
}

class SocketManager {
  private ws: WebSocket | null = null;
  private handlers = new Set<Handler>();
  private statusHandlers = new Set<StatusHandler>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private token: string | null = null;
  /** Во время звонка переподключаемся чаще: на возврат даётся 10 секунд. */
  private fastReconnect = false;
  /** Неудачных попыток подряд: пауза перед следующей растёт (сервер перегружен — не добиваем его). */
  private failures = 0;
  /** Работают ли с этим устройством (для «в сети» / «отошёл»). */
  private activity: Activity = "active";
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  /** Сколько кадров пришло от сервера; ping ждёт, что их станет больше. */
  private frames = 0;
  /** Ещё не отвеченный ping: когда ушёл и сколько кадров было к тому моменту. */
  private pingSentAt: number | null = null;
  private framesAtPing = 0;

  constructor() {
    if (typeof window !== "undefined") {
      window.addEventListener("online", () => this.reconnectNow());
      window.addEventListener(RECONNECT_EVENT, () => this.reconnectNow());
    }
    if (typeof document !== "undefined") {
      // Вернулись к окну (после сна, из фона) — сразу проверяем, что сокет живой.
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") this.probe();
      });
    }
  }

  /**
   * Сокет без трафика может «зависнуть»: браузер считает его открытым, а сервер уже забыл.
   * Тогда новые сообщения и отметки о прочтении молча теряются, пока окно не перезагрузят.
   */
  private keepalive() {
    if (!this.isOpen()) return;
    const now = Date.now();
    if (this.pingSentAt !== null && this.frames === this.framesAtPing) {
      if (now - this.pingSentAt >= PONG_WAIT_MS) this.reconnectNow();
      return;
    }
    this.ping(now);
  }

  /** Проверить связь прямо сейчас: ответ не пришёл за PONG_WAIT_MS — переподключиться. */
  probe() {
    if (!this.ws || !this.isOpen()) return;
    const ws = this.ws;
    const before = this.frames;
    this.ping(Date.now());
    setTimeout(() => {
      if (this.ws === ws && this.isOpen() && this.frames === before) this.reconnectNow();
    }, PONG_WAIT_MS);
  }

  private ping(now: number) {
    this.pingSentAt = now;
    this.framesAtPing = this.frames;
    this.send({ type: "ping" });
  }

  connect(token: string) {
    this.disconnect();
    this.token = token;
    this._open();
    this.keepaliveTimer = setInterval(() => this.keepalive(), KEEPALIVE_MS);
  }

  disconnect() {
    this.token = null;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = null;
    this.pingSentAt = null;
    this.ws?.close();
    this.ws = null;
  }

  isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /** Wait until WS is open (e.g. after opening from a push notification). */
  waitUntilOpen(timeoutMs = 8000): Promise<boolean> {
    if (this.isOpen()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        if (this.isOpen()) {
          resolve(true);
          return;
        }
        if (Date.now() - started >= timeoutMs) {
          resolve(false);
          return;
        }
        setTimeout(tick, 150);
      };
      tick();
    });
  }

  send(event: object) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(event));
    }
  }

  /** Сообщить серверу, активно ли устройство. Уходит и при каждом переподключении (?state=). */
  setActivity(activity: Activity) {
    if (activity === this.activity) return;
    this.activity = activity;
    this.send({ type: "activity", state: activity });
  }

  on(handler: Handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  /** Соединение открылось (true) или оборвалось (false). */
  onStatus(handler: StatusHandler) {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  setFastReconnect(fast: boolean) {
    this.fastReconnect = fast;
  }

  /** Бросить текущее соединение (возможно, «зависшее») и сразу открыть новое. */
  reconnectNow() {
    if (!this.token) return;
    if (this.ws?.readyState === WebSocket.CONNECTING) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const old = this.ws;
    if (old) {
      old.onclose = null;
      old.onmessage = null;
      old.close();
      if (old.readyState !== WebSocket.CLOSED) this.statusHandlers.forEach((h) => h(false));
    }
    this._open();
  }

  private _open() {
    if (!this.token) return;
    const ws = new WebSocket(wsUrl(this.token, this.activity));
    this.ws = ws;
    this.pingSentAt = null;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.statusHandlers.forEach((h) => h(true));
    };

    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      this.frames++;
      this.failures = 0;
      try {
        const data = JSON.parse(e.data) as WsEvent;
        this.handlers.forEach((h) => h(data));
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.statusHandlers.forEach((h) => h(false));
      if (event?.code === 4001) {
        const token = this.token;
        this.ws = null;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        if (token) window.dispatchEvent(new CustomEvent("quazar-session-check", { detail: { token } }));
        return;
      }
      if (this.token) {
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => this._open(), this.fastReconnect ? 1000 : reconnectDelay(this.failures++));
      }
    };
  }
}

export const socket = new SocketManager();
