/**
 * Офлайн-режим в чате: без связи переписка открывается из сохранённого на устройстве, а написанное
 * встаёт в очередь и уходит, когда сервер снова отвечает, — один раз, с той же меткой отправки.
 */
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, expect, it, vi } from "vitest";
import type { Message } from "../../api/types";

vi.stubGlobal("indexedDB", new IDBFactory());
const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
});

vi.mock("../../ws/socket", () => ({
  socket: {
    on: () => () => undefined, onStatus: () => () => undefined, connect: vi.fn(), disconnect: vi.fn(),
    send: vi.fn(), setFastReconnect: vi.fn(), isOpen: () => false,
  },
}));
vi.mock("../../api/client", async (orig) => {
  const ok = vi.fn().mockResolvedValue({ data: [] });
  const interceptors = { request: { use: vi.fn() }, response: { use: vi.fn() } };
  return {
    ...(await orig<typeof import("../../api/client")>()),
    http: { get: ok, post: ok, put: ok, delete: ok, defaults: { headers: { common: {} } }, interceptors },
  };
});
vi.mock("../../crypto/keys", async (orig) => ({
  ...(await orig<typeof import("../../crypto/keys")>()),
  loadDecryptionKeys: vi.fn().mockResolvedValue([]),
  loadKeys: vi.fn().mockResolvedValue(null),
}));
const list = vi.fn();
const send = vi.fn();
vi.mock("../../api/messages", async (orig) => ({
  ...(await orig<typeof import("../../api/messages")>()),
  messagesApi: {
    list: (...args: unknown[]) => list(...args), send: (...args: unknown[]) => send(...args),
    pins: vi.fn().mockResolvedValue([]), status: vi.fn().mockResolvedValue(undefined),
  },
}));

const { useChatStore } = await import("../../store/chat");
const { useAuthStore } = await import("../../store/auth");
const { useConnectionStore } = await import("../status");
const { useOutboxStore, flushOutboxWrites, resetOutbox, loadOutbox } = await import("../outbox");
const { flushSnapshots, clearOfflineData } = await import("../vault");

const CHAT = "c0000000-0000-4000-8000-000000000001";
const ME = "u-bob";
const group = { id: CHAT, type: "group", name: "Склад", members: [], created_at: "2026-11-01T00:00:00Z" } as never;
const message = (n: number, payload = `текст ${n}`): Message => ({
  id: `m${n}`, chat_id: CHAT, sender_id: "u-alice", payload, status: "delivered",
  created_at: new Date(Date.UTC(2026, 11, 15, 10, 0, n)).toISOString(), reactions: [], reply_to: null,
}) as unknown as Message;
const networkError = () => Object.assign(new Error("Network Error"), { isAxiosError: true });
const rejected = (detail: string) => Object.assign(new Error("Request failed"), { isAxiosError: true, response: { status: 422, data: { detail } } });
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  // Очередь пуста — «принудительный» проход ничего не шлёт, но снимает зависшую попытку прошлого теста.
  resetOutbox();
  await clearOfflineData();
  await useChatStore.getState().flushOutbox(true);
  list.mockReset(); send.mockReset();
  useConnectionStore.setState({ offline: false });
  useAuthStore.setState({ user: { id: ME, username: "bob" } as never });
  useChatStore.setState({ chats: [group], messages: {}, activeChatId: null, historyDone: {}, pins: { [CHAT]: [] } } as never);
  await loadOutbox(ME);
});

it("opens the saved history when the server does not answer, and replaces it once it does", async () => {
  list.mockResolvedValueOnce([message(1), message(2)]);
  await useChatStore.getState().selectChat(CHAT);
  await flushSnapshots();

  useChatStore.setState({ messages: {}, activeChatId: null } as never);
  useConnectionStore.setState({ offline: true });
  let answer: (value: Message[]) => void = () => {};
  list.mockReturnValueOnce(new Promise<Message[]>((resolve) => { answer = resolve; }));
  await useChatStore.getState().selectChat(CHAT);
  expect(useChatStore.getState().messages[CHAT].map((m) => m.payload)).toEqual(["текст 1", "текст 2"]);
  expect(useChatStore.getState().loadingMessages).toBe(false);

  // Сервер ответил: сообщения 1 там уже нет (удалили у всех) — из сохранённого оно тоже уходит.
  answer([message(2), message(3)]);
  await tick(); await tick();
  expect(useChatStore.getState().messages[CHAT].map((m) => m.id)).toEqual(["m2", "m3"]);
});

it("queues a message written without a connection and sends it once, with the same client id", async () => {
  useChatStore.setState({ messages: { [CHAT]: [] } } as never);
  send.mockRejectedValueOnce(networkError());
  await useChatStore.getState().sendMessage(CHAT, "Поставка в четверг");
  await flushOutboxWrites();
  const [queued] = useOutboxStore.getState().items;
  expect(queued).toMatchObject({ chatId: CHAT, text: "Поставка в четверг", state: "waiting" });
  const firstId = send.mock.calls[0][5];
  expect(firstId).toBe(queued.clientId);

  send.mockResolvedValueOnce({ ...message(9, "Поставка в четверг"), sender_id: ME });
  await useChatStore.getState().flushOutbox();
  expect(send.mock.calls[1][5]).toBe(firstId);
  expect(useOutboxStore.getState().items).toEqual([]);
  // Сокета нет — эха не будет: сообщение кладём в ленту сами, по ответу сервера.
  expect(useChatStore.getState().messages[CHAT].map((m) => m.payload)).toEqual(["Поставка в четверг"]);
});

it("keeps the queue across a restart of the app", async () => {
  useConnectionStore.setState({ offline: true });
  await useChatStore.getState().sendMessage(CHAT, "переживёт перезапуск");
  await flushOutboxWrites();
  resetOutbox();
  await loadOutbox(ME);
  expect(useOutboxStore.getState().items.map((i) => [i.text, i.state])).toEqual([["переживёт перезапуск", "waiting"]]);
});

it("marks a message the server refused and lets the person retry or drop it", async () => {
  useConnectionStore.setState({ offline: true });
  await useChatStore.getState().sendMessage(CHAT, "ответ на удалённое", undefined, "gone");
  expect(send).not.toHaveBeenCalled();
  send.mockRejectedValueOnce(rejected("Сообщение для ответа не найдено"));
  await useChatStore.getState().flushOutbox();
  const [item] = useOutboxStore.getState().items;
  expect(item).toMatchObject({ state: "failed", error: "Сообщение для ответа не найдено" });
  useChatStore.getState().discardOutbox(item.clientId);
  expect(useOutboxStore.getState().items).toEqual([]);
});

it("when the connection comes back, does not wait for an attempt that hung while it was gone", async () => {
  useConnectionStore.setState({ offline: true });
  await useChatStore.getState().sendMessage(CHAT, "дойдёт");
  send.mockReturnValueOnce(new Promise(() => undefined));
  void useChatStore.getState().flushOutbox();
  await tick();
  expect(useOutboxStore.getState().items[0].state).toBe("sending");
  send.mockResolvedValueOnce({ ...message(7, "дойдёт"), sender_id: ME });
  await useChatStore.getState().flushOutbox(true);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][5]).toBe(send.mock.calls[0][5]);
  expect(useOutboxStore.getState().items).toEqual([]);
});
