/**
 * Новое сообщение в чат, который в этой сессии ещё не открывали, не должно подменять его историю:
 * раньше в кеше оставалось только оно, и selectChat историю уже не грузил («история пропала»).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../../api/types";

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
});

const handlers: ((event: Record<string, unknown>) => void)[] = [];
vi.mock("../../ws/socket", () => ({
  socket: {
    on: (h: (event: Record<string, unknown>) => void) => (handlers.push(h), () => undefined),
    onStatus: () => () => undefined,
    connect: vi.fn(),
    disconnect: vi.fn(),
    send: vi.fn(),
    sendActivity: vi.fn(),
    setFastReconnect: vi.fn(),
  },
}));

// Остальные запросы стора (закреплённые, статусы) в этом тесте не важны.
vi.mock("../../api/client", async (orig) => {
  const ok = vi.fn().mockResolvedValue({ data: [] });
  const interceptors = { request: { use: vi.fn() }, response: { use: vi.fn() } };
  return {
    ...(await orig<typeof import("../../api/client")>()),
    http: { get: ok, post: ok, put: ok, delete: ok, defaults: { headers: { common: {} } }, interceptors },
  };
});

// Группа без E2E — ключи устройства не нужны.
vi.mock("../../crypto/keys", async (orig) => ({
  ...(await orig<typeof import("../../crypto/keys")>()),
  loadDecryptionKeys: vi.fn().mockResolvedValue([]),
  loadKeys: vi.fn().mockResolvedValue(null),
}));

const list = vi.fn();
vi.mock("../../api/messages", async (orig) => ({
  ...(await orig<typeof import("../../api/messages")>()),
  messagesApi: { list: (...args: unknown[]) => list(...args), status: vi.fn().mockResolvedValue(undefined) },
}));

const { useChatStore, mergeHistory } = await import("../chat");
const { useAuthStore } = await import("../auth");

const CHAT = "c0000000-0000-4000-8000-000000000001";
const ME = "u-bob";

const message = (n: number, text = `старое ${n}`): Message =>
  ({
    id: `m${n}`,
    chat_id: CHAT,
    sender_id: "u-alice",
    payload: text,
    status: "delivered",
    created_at: new Date(Date.UTC(2026, 10, 29, 10, 0, n)).toISOString(),
    reactions: [],
    reply_to: null,
  }) as unknown as Message;

const incoming = (n: number) => ({
  type: "new_message",
  message_id: `m${n}`,
  chat_id: CHAT,
  sender_id: "u-alice",
  payload: `НОВОЕ ${n}`,
  status: "sent",
  timestamp: new Date(Date.UTC(2026, 10, 29, 10, 0, n)).toISOString(),
});

const flush = () => new Promise((r) => setTimeout(r, 0));
const texts = () => (useChatStore.getState().messages[CHAT] ?? []).map((m) => m.payload);

beforeEach(() => {
  list.mockReset();
  useAuthStore.setState({ user: { id: ME, username: "bob" } as never });
  useChatStore.setState({
    chats: [{ id: CHAT, type: "group", name: "Группа", members: [], created_at: "2026-11-01T00:00:00Z" } as never],
    messages: {},
    activeChatId: null,
    historyDone: {},
  });
});

describe("chat history and live messages", () => {
  it("loads the full history when a message arrived before the chat was opened", async () => {
    list.mockResolvedValue([message(1), message(2), message(3, "НОВОЕ 3")]);
    handlers.forEach((h) => h(incoming(3)));
    await flush();
    expect(useChatStore.getState().messages[CHAT]).toBeUndefined();

    await useChatStore.getState().selectChat(CHAT);
    expect(list).toHaveBeenCalledOnce();
    expect(texts()).toEqual(["старое 1", "старое 2", "НОВОЕ 3"]);
  });

  it("keeps a message that arrives while the history is loading", async () => {
    let resolve!: (msgs: Message[]) => void;
    list.mockReturnValue(new Promise<Message[]>((r) => (resolve = r)));
    const opening = useChatStore.getState().selectChat(CHAT);
    await flush();
    handlers.forEach((h) => h(incoming(5)));
    await flush();
    resolve([message(1), message(2)]); // сервер ответил раньше, чем сохранил новое
    await opening;
    expect(texts()).toEqual(["старое 1", "старое 2", "НОВОЕ 5"]);
  });

  it("appends live messages to an already loaded chat", async () => {
    list.mockResolvedValue([message(1)]);
    await useChatStore.getState().selectChat(CHAT);
    handlers.forEach((h) => h(incoming(2)));
    await flush();
    expect(texts()).toEqual(["старое 1", "НОВОЕ 2"]);
  });
});

describe("mergeHistory", () => {
  it("dedupes by id, prefers the server copy and orders by time", () => {
    const server = [message(1), message(3)];
    const late = [message(2, "живое 2"), message(3, "живое 3")];
    expect(mergeHistory(server, late).map((m) => m.payload)).toEqual(["старое 1", "живое 2", "старое 3"]);
    expect(mergeHistory(server, [])).toBe(server);
  });
});
