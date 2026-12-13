/** «Зависший» сокет: браузер считает его открытым, а ответов нет — переподключаемся сами. */
import { afterEach, expect, it, vi } from "vitest";
import { socket } from "../socket";

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = 1;
  onclose: (() => void) | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  close = vi.fn(() => { this.readyState = 3; });
  send = vi.fn();
  constructor(public url: string) { FakeSocket.instances.push(this); }
  pings() { return this.send.mock.calls.filter(([raw]) => JSON.parse(raw).type === "ping").length; }
}
afterEach(() => { socket.disconnect(); FakeSocket.instances = []; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("pings an idle socket and keeps it while the server answers", () => {
  vi.useFakeTimers(); vi.stubGlobal("WebSocket", FakeSocket);
  socket.connect("t");
  const ws = FakeSocket.instances[0];
  ws.onopen!();
  for (let i = 0; i < 4; i++) {
    vi.advanceTimersByTime(25_000);
    ws.onmessage!({ data: JSON.stringify({ type: "pong" }) });
  }
  expect(ws.pings()).toBe(4);
  expect(FakeSocket.instances).toHaveLength(1);
});

it("reconnects when a ping goes unanswered", () => {
  vi.useFakeTimers(); vi.stubGlobal("WebSocket", FakeSocket);
  socket.connect("t");
  const ws = FakeSocket.instances[0];
  ws.onopen!();
  vi.advanceTimersByTime(25_000); // ping
  expect(ws.pings()).toBe(1);
  vi.advanceTimersByTime(25_000); // ответа нет — новое соединение
  expect(ws.close).toHaveBeenCalled();
  expect(FakeSocket.instances).toHaveLength(2);
});

it("checks the socket right away when the window becomes visible again", () => {
  vi.useFakeTimers(); vi.stubGlobal("WebSocket", FakeSocket);
  socket.connect("t");
  const ws = FakeSocket.instances[0];
  ws.onopen!();
  socket.probe();
  expect(ws.pings()).toBe(1);
  vi.advanceTimersByTime(10_000);
  expect(FakeSocket.instances).toHaveLength(2);
});

it("does not reconnect after a probe that was answered", () => {
  vi.useFakeTimers(); vi.stubGlobal("WebSocket", FakeSocket);
  socket.connect("t");
  const ws = FakeSocket.instances[0];
  ws.onopen!();
  socket.probe();
  vi.advanceTimersByTime(200);
  ws.onmessage!({ data: JSON.stringify({ type: "pong" }) });
  vi.advanceTimersByTime(10_000);
  expect(FakeSocket.instances).toHaveLength(1);
});
