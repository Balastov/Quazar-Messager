import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
});
vi.mock("../../ws/socket", () => ({ socket: { on: () => () => {}, onStatus: () => () => {}, send: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), isOpen: () => true } }));

const { resetAndroidSession, sessionData, shareChats, startAndroidSession, syncTargets } = await import("../androidSession");
const { useAuthStore } = await import("../../store/auth");
const { useChatStore } = await import("../../store/chat");
const { useE2EStore } = await import("../../store/e2e");
const { useStarsStore } = await import("../../store/stars");

function fakePlugin() {
  return {
    setSession: vi.fn(async () => {}),
    clearSession: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    setShareTargets: vi.fn(async () => {}),
  };
}

function install(plugin: ReturnType<typeof fakePlugin>) {
  (window as unknown as { Capacitor?: unknown }).Capacitor = { getPlatform: () => "android", Plugins: { QuazarNotify: plugin } };
}

const me = { id: "me", username: "me" };
const bob = { id: "bob", username: "bob", display_name: "Боб", avatar_url: null };
const chats = [
  { id: "news", type: "news", name: "Новости", members: [], created_at: "2026-12-05T10:00:00Z" },
  { id: "old", type: "group", name: "Старая группа", members: [], created_at: "2026-01-01T00:00:00Z", last_activity_at: "2026-01-02T00:00:00Z" },
  { id: "c-bob", type: "direct", name: null, members: [{ user: me }, { user: bob }], created_at: "2026-11-01T00:00:00Z", last_activity_at: "2026-12-05T09:00:00Z" },
  { id: "saved", type: "saved", name: null, members: [{ user: me }], created_at: "2026-10-01T00:00:00Z", last_activity_at: "2026-12-04T00:00:00Z" },
  { id: "support", type: "support", name: null, members: [], created_at: "2026-12-05T11:00:00Z" },
];

beforeEach(() => {
  memory.clear();
  resetAndroidSession();
  useAuthStore.setState({ token: null, user: null });
  useE2EStore.setState({ userId: null, status: "idle", accountPublicKey: null });
  // Ключ стал «ready» — стор чатов перечитывает список с сервера; здесь сеть не нужна.
  useChatStore.setState({ chats: [], activeChatId: null, loadChats: async () => {} });
  useStarsStore.setState({ activeStarId: null, activeChannelByStar: {} });
});

afterEach(() => {
  delete (window as unknown as { Capacitor?: unknown }).Capacitor;
  vi.useRealTimers();
});

describe("вход и ключи для ответа из уведомления", () => {
  it("свой ключ — только когда он ключ аккаунта; ключи собеседников — из доверенных", () => {
    useAuthStore.setState({ token: "t1", user: me as never });
    memory.set("quazar_trusted_keys", JSON.stringify({ bob: { publicKey: "Qk9C", fingerprint: "f", trustedAt: "x" },
      carol: { publicKey: "Q0FS", fingerprint: "f", trustedAt: "x", verifiedAt: "y" }, bad: {} }));
    expect(sessionData()).toEqual({ apiBase: `${window.location.origin}/api`, token: "t1", userId: "me",
      trusted: { bob: "Qk9C", carol: "Q0FS" }, verified: ["carol"] });
    useE2EStore.setState({ userId: "me", status: "needs_restore", accountPublicKey: "TUlORQ==" });
    expect(sessionData()?.publicKey).toBeUndefined();
    useE2EStore.setState({ status: "ready" });
    expect(sessionData()?.publicKey).toBe("TUlORQ==");
  });

  it("вход отдаётся приложению, повторы не шлются, выход всё стирает", () => {
    const plugin = fakePlugin();
    install(plugin);
    useAuthStore.setState({ token: "t1", user: me as never });
    startAndroidSession();
    expect(plugin.setSession).toHaveBeenCalledTimes(1);
    expect(plugin.setSession).toHaveBeenLastCalledWith(expect.objectContaining({ token: "t1", userId: "me" }));
    useChatStore.setState({ loadingMessages: true });
    useAuthStore.setState({ user: { ...me } as never });
    expect(plugin.setSession).toHaveBeenCalledTimes(1);
    useE2EStore.setState({ userId: "me", status: "ready", accountPublicKey: "TUlORQ==" });
    expect(plugin.setSession).toHaveBeenCalledTimes(2);
    expect(plugin.setSession).toHaveBeenLastCalledWith(expect.objectContaining({ publicKey: "TUlORQ==" }));
    // Профиль ещё грузится — вход не стираем.
    useAuthStore.setState({ user: null });
    expect(plugin.clearSession).not.toHaveBeenCalled();
    useAuthStore.setState({ token: null });
    expect(plugin.clearSession).toHaveBeenCalledTimes(1);
  });

  it("в браузере ничего не делает", () => {
    useAuthStore.setState({ token: "t1", user: me as never });
    expect(() => startAndroidSession()).not.toThrow();
  });
});

describe("чаты в окне «Поделиться»", () => {
  it("свежие сверху, без новостей и поддержки", () => {
    expect(shareChats(chats as never).map((ch) => ch.id)).toEqual(["c-bob", "saved", "old"]);
    expect(shareChats(chats as never, 1).map((ch) => ch.id)).toEqual(["c-bob"]);
  });

  it("ярлыки уходят один раз на одинаковый список", async () => {
    const plugin = fakePlugin();
    useAuthStore.setState({ token: "t1", user: me as never });
    useChatStore.setState({ chats: chats as never });
    await syncTargets(plugin);
    await syncTargets(plugin);
    expect(plugin.setShareTargets).toHaveBeenCalledTimes(1);
    const { targets } = (plugin.setShareTargets.mock.calls[0] as unknown as [{ targets: { chatId: string; name: string }[] }])[0];
    expect(targets.map((t) => [t.chatId, t.name])).toEqual([["c-bob", "Боб"], ["saved", "Записная книжка"], ["old", "Старая группа"]]);
  });

  it("без входа ярлыков нет", async () => {
    const plugin = fakePlugin();
    useChatStore.setState({ chats: chats as never });
    await syncTargets(plugin);
    expect(plugin.setShareTargets).not.toHaveBeenCalled();
  });
});

describe("открыли чат — уведомление убирается", () => {
  it("чат и Спутник; вернулись в приложение — ещё раз", () => {
    const plugin = fakePlugin();
    install(plugin);
    useAuthStore.setState({ token: "t1", user: me as never });
    startAndroidSession();
    useChatStore.setState({ activeChatId: "c-bob" });
    expect(plugin.cancel).toHaveBeenLastCalledWith({ key: "chat:c-bob" });
    useStarsStore.setState({ activeStarId: "s1", activeChannelByStar: { s1: "ch1" } });
    expect(plugin.cancel).toHaveBeenLastCalledWith({ key: "star:ch1" });
    plugin.cancel.mockClear();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(plugin.cancel.mock.calls).toEqual([[{ key: "chat:c-bob" }], [{ key: "star:ch1" }]]);
  });
});
