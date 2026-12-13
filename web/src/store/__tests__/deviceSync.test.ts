/**
 * Несколько устройств одного человека: прочитал на телефоне — десктоп снимает «непрочитано»;
 * после обрыва связи лента догоняет пропущенное; своё сообщение с телефона видно в списке чатов.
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
const statusHandlers: ((open: boolean) => void)[] = [];
vi.mock("../../ws/socket", () => ({
  socket: {
    on: (h: (event: Record<string, unknown>) => void) => (handlers.push(h), () => undefined),
    onStatus: (h: (open: boolean) => void) => (statusHandlers.push(h), () => undefined),
    connect: vi.fn(),
    disconnect: vi.fn(),
    send: vi.fn(),
    setFastReconnect: vi.fn(),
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
vi.mock("../../api/messages", async (orig) => ({
  ...(await orig<typeof import("../../api/messages")>()),
  messagesApi: { list: (...args: unknown[]) => list(...args), status: vi.fn().mockResolvedValue(undefined) },
}));

const chatList = vi.fn();
vi.mock("../../api/chats", async (orig) => ({
  ...(await orig<typeof import("../../api/chats")>()),
  chatsApi: { list: () => chatList() },
}));

const { useChatStore, mergeLatestPage, applyReadUpTo } = await import("../chat");
const { useAuthStore } = await import("../auth");
const { useUnreadStore } = await import("../unread");

const CHAT = "c0000000-0000-4000-8000-000000000001";
const OTHER = "c0000000-0000-4000-8000-000000000002";
const ME = "u-bob";
const at = (n: number) => new Date(Date.UTC(2026, 11, 13, 10, 0, n)).toISOString();

const message = (n: number, sender = "u-alice", chat = CHAT): Message =>
  ({
    id: `m${n}`, chat_id: chat, sender_id: sender, payload: `текст ${n}`, status: "delivered",
    created_at: at(n), reactions: [], reply_to: null,
  }) as unknown as Message;

const group = (id: string, unread = 0) =>
  ({ id, type: "group", name: "Группа", members: [], created_at: "2026-11-01T00:00:00Z", unread_count: unread }) as never;

const flush = () => new Promise((r) => setTimeout(r, 0));
const emit = (event: Record<string, unknown>) => handlers.forEach((h) => h(event));
const ids = (chat = CHAT) => (useChatStore.getState().messages[chat] ?? []).map((m) => m.id);

beforeEach(() => {
  list.mockReset();
  chatList.mockReset().mockResolvedValue([]);
  useAuthStore.setState({ user: { id: ME, username: "bob" } as never });
  useUnreadStore.setState({ counts: {}, mentions: {} });
  useChatStore.setState({ chats: [group(CHAT), group(OTHER)], messages: {}, activeChatId: null, historyDone: {} });
});

describe("read on another device", () => {
  it("refreshes the unread badge from the server and marks loaded messages read", async () => {
    useChatStore.setState({ messages: { [CHAT]: [message(1), message(2), message(3)] } });
    useUnreadStore.setState({ counts: { [CHAT]: 3 }, mentions: {} });
    chatList.mockResolvedValue([group(CHAT, 1)]); // после отметки пришло ещё одно

    emit({ type: "chat_read", chat_id: CHAT, read_up_to: at(2) });
    await new Promise((r) => setTimeout(r, 200));

    expect(chatList).toHaveBeenCalledOnce();
    expect(useUnreadStore.getState().counts[CHAT]).toBe(1);
    const read = useChatStore.getState().messages[CHAT].map((m) => [m.id, m.read_by_me ?? false]);
    expect(read).toEqual([["m1", true], ["m2", true], ["m3", false]]);
  });

  it("does not ask the server when there is nothing unread here", async () => {
    emit({ type: "chat_read", chat_id: CHAT, read_up_to: at(2) });
    await new Promise((r) => setTimeout(r, 200));
    expect(chatList).not.toHaveBeenCalled();
  });

  it("leaves my own messages alone", () => {
    const mine = message(1, ME);
    const out = applyReadUpTo({ [CHAT]: [mine] }, CHAT, ME, Date.parse(at(5)));
    expect(out[CHAT][0]).toBe(mine);
  });
});

describe("message from my other device", () => {
  it("shows up as the chat preview even when the chat was never opened here", async () => {
    emit({ type: "new_message", message_id: "m9", chat_id: CHAT, sender_id: ME, payload: "с телефона", status: "sent", timestamp: at(9) });
    await flush();
    const chat = useChatStore.getState().chats.find((c) => c.id === CHAT)!;
    expect(chat.last_message?.payload).toBe("с телефона");
    expect(useChatStore.getState().messages[CHAT]).toBeUndefined();
  });
});

describe("catch-up after the connection comes back", () => {
  it("refetches the open chat, merges what was missed and forgets other loaded chats", async () => {
    useChatStore.setState({
      activeChatId: CHAT,
      messages: { [CHAT]: [message(1), message(2)], [OTHER]: [message(5, "u-alice", OTHER)] },
      historyDone: { [CHAT]: false, [OTHER]: true },
    });
    const page = [message(2), message(3, ME), message(4)];
    // Полная страница (50): m2 в ней есть, m1 старше — остаётся из загруженной ленты.
    list.mockResolvedValue(page.concat([...Array(47)].map((_, i) => message(10 + i))));

    statusHandlers.forEach((h) => h(true)); // первое подключение — догонять нечего
    expect(list).not.toHaveBeenCalled();
    statusHandlers.forEach((h) => h(false));
    statusHandlers.forEach((h) => h(true));
    await new Promise((r) => setTimeout(r, 200));

    expect(list).toHaveBeenCalledWith(CHAT);
    expect(ids().slice(0, 4)).toEqual(["m1", "m2", "m3", "m4"]);
    expect(ids()).toHaveLength(51);
    expect(useChatStore.getState().messages[OTHER]).toBeUndefined();
    expect(chatList).toHaveBeenCalled();
  });
});

describe("mergeLatestPage", () => {
  it("keeps older loaded messages and trusts the server inside the fresh page", () => {
    const cached = [message(1), message(2), message(3)];
    const fresh = [message(2), message(4)]; // m3 удалили, пока нас не было
    expect(mergeLatestPage(cached, fresh, false).messages.map((m) => m.id)).toEqual(["m1", "m2", "m4"]);
  });

  it("replaces the feed when the fresh page does not overlap it", () => {
    const out = mergeLatestPage([message(1)], [message(7), message(8)], false);
    expect(out).toEqual({ messages: [message(7), message(8)], gap: true });
  });

  it("takes the whole short history as is", () => {
    expect(mergeLatestPage([message(1), message(2)], [message(2)], true).messages.map((m) => m.id)).toEqual(["m2"]);
  });
});
