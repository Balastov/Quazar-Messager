import { beforeEach, describe, expect, it, vi } from "vitest";
import { activeGame, gameDuration, gameText, statusFromEvent } from "../../utils/presence";

const http = vi.hoisted(() => ({
  get: vi.fn(async (..._args: unknown[]) => ({ data: [{ name: "Dota 2", exe: ["dota2.exe"] }] as unknown })),
}));
vi.mock("../../api/client", () => ({ http }));

const sock = vi.hoisted(() => ({
  sent: [] as unknown[],
  statusHandlers: [] as ((open: boolean) => void)[],
}));
vi.mock("../../ws/socket", () => ({
  socket: {
    on: () => () => {},
    onStatus: (h: (open: boolean) => void) => { sock.statusHandlers.push(h); return () => {}; },
    send: (event: unknown) => { sock.sent.push(event); },
    isOpen: () => true,
  },
}));

const auth = vi.hoisted(() => ({ user: { id: "u1" } as { id: string } | null, listeners: [] as ((s: unknown, b: unknown) => void)[] }));
vi.mock("../../store/auth", () => ({
  useAuthStore: {
    getState: () => ({ user: auth.user }),
    subscribe: (fn: (s: unknown, b: unknown) => void) => { auth.listeners.push(fn); return () => {}; },
  },
}));

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
});

const last = <T,>(list: T[]): T | undefined => list[list.length - 1];

const { gameEvent, loadGamePrefs, setGameShare, startGames, useGamesStore, addCustomGame } = await import("../games");

describe("текст «Играет в …»", () => {
  const now = new Date("2026-12-09T20:00:00Z");
  it("время игры — минуты и часы, меньше минуты — без времени", () => {
    expect(gameDuration("2026-12-09T19:59:30Z", now)).toBe("");
    expect(gameDuration("2026-12-09T19:55:00Z", now)).toBe("5 мин");
    expect(gameDuration("2026-12-09T18:40:00Z", now)).toBe("1 ч 20 мин");
    expect(gameDuration("2026-12-09T18:00:00Z", now)).toBe("2 ч");
    expect(gameDuration("мусор", now)).toBe("");
    expect(gameText({ name: "Dota 2", since: "2026-12-09T18:40:00Z" }, now)).toBe("Играет в Dota 2 · 1 ч 20 мин");
    expect(gameText({ name: "Hades", since: "2026-12-09T20:00:00Z" }, now)).toBe("Играет в Hades");
  });

  it("игра — только у тех, кто в сети", () => {
    const game = { name: "Dota 2", since: "2026-12-09T18:40:00Z" };
    expect(activeGame(statusFromEvent({ status: "online", online: true, last_seen: null, game }))).toEqual(game);
    expect(activeGame(statusFromEvent({ status: "offline", online: false, last_seen: null, game }))).toBeNull();
    expect(activeGame(statusFromEvent({ status: "online", online: true, last_seen: null }))).toBeNull();
  });
});

describe("настройка и отправка игры", () => {
  beforeEach(() => memory.clear());

  it("серверу — игра, только если показ включён", () => {
    const game = { name: "Dota 2", since: "2026-12-09T18:40:00Z" };
    expect(gameEvent("on", game)).toEqual({ type: "game", name: "Dota 2", since: game.since });
    expect(gameEvent("ask", game)).toEqual({ type: "game", name: null, since: null });
    expect(gameEvent("off", game)).toEqual({ type: "game", name: null, since: null });
  });

  it("испорченные настройки — «спросить» и без своих игр", () => {
    memory.set("quazar-games:u1", "{bad json");
    expect(loadGamePrefs("u1")).toEqual({ share: "ask", custom: [] });
    memory.set("quazar-games:u1", JSON.stringify({ share: "yes", custom: [{ exe: 1 }, { exe: "a.exe", name: "A" }] }));
    expect(loadGamePrefs("u1")).toEqual({ share: "ask", custom: [{ exe: "a.exe", name: "A" }] });
    expect(loadGamePrefs(null)).toEqual({ share: "ask", custom: [] });
  });

  it("приложение нашло игру → вопрос → «Показывать» → сервер; переподключение — снова; «Не показывать» — выключает определение", async () => {
    let onGame: (g: { name: string; since: string } | null) => void = () => {};
    const configs: unknown[] = [];
    const bridge = {
      setGames: vi.fn((c: unknown) => { configs.push(c); }),
      onGame: vi.fn((cb: typeof onGame) => { onGame = cb; return () => {}; }),
    };
    startGames(bridge as never);
    await Promise.resolve();
    await Promise.resolve();
    // Пока не решил — определение работает, чтобы спросить; список известных игр — с сервера.
    expect(last(configs)).toEqual({ enabled: true, known: [{ name: "Dota 2", exe: ["dota2.exe"] }], custom: [] });

    const since = "2026-12-09T19:00:00.000Z";
    onGame({ name: "Dota 2", since });
    expect(useGamesStore.getState().prompt).toBe("Dota 2");
    expect(sock.sent.filter((e) => (e as { name: string | null }).name)).toEqual([]);

    setGameShare("on");
    expect(useGamesStore.getState().prompt).toBeNull();
    expect(last(sock.sent)).toEqual({ type: "game", name: "Dota 2", since });
    expect(JSON.parse(memory.get("quazar-games:u1")!).share).toBe("on");

    sock.sent.length = 0;
    sock.statusHandlers.forEach((h) => h(true));
    expect(sock.sent).toEqual([{ type: "game", name: "Dota 2", since }]);

    addCustomGame({ exe: "MyIndie.exe", name: "  Моя   инди " });
    expect(last(configs)).toMatchObject({ custom: [{ name: "Моя инди", exe: ["MyIndie.exe"] }] });

    setGameShare("off");
    expect(last(sock.sent)).toEqual({ type: "game", name: null, since: null });
    expect(last(configs)).toMatchObject({ enabled: false });

    // Вышел из аккаунта — определение выключено, настройки следующего — свои.
    auth.user = null;
    auth.listeners.forEach((fn) => fn({ user: null }, { user: { id: "u1" } }));
    expect(last(configs)).toMatchObject({ enabled: false });
    expect(useGamesStore.getState().share).toBe("ask");
  });
});
