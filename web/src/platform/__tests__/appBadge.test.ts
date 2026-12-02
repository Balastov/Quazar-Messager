/** Число непрочитанных на значке приложения: чаты + Звёзды, без выключенных; десктоп и PWA. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StarDetail } from "../../api/stars";
import type { DesktopBridge } from "../desktop";

vi.mock("../../ws/socket", () => ({ socket: { on: () => () => {}, onStatus: () => () => {}, send: vi.fn(), isOpen: () => true } }));
const memory = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) });

const { unreadTotals, badgeLabel, startAppBadge } = await import("../appBadge");
const { useUnreadStore } = await import("../../store/unread");
const { useNotifyStore } = await import("../../notifications/levels");
const { useStarsStore } = await import("../../store/stars");

const muted = (scope: "chat" | "star" | "channel", id: string) =>
  ({ [`${scope}:${id}`]: { scope, target_id: id, level: "none" as const, muted_until: null } });
const star = { id: "s", channels: [{ id: "sat", kind: "satellite" }, { id: "room", kind: "planet" }] } as unknown as StarDetail;

beforeEach(() => {
  vi.useFakeTimers();
  useUnreadStore.setState({ counts: {} });
  useNotifyStore.setState({ settings: {} });
  useStarsStore.setState({ unread: {}, details: { s: star } });
  delete window.quazarDesktop;
});
afterEach(() => vi.useRealTimers());

describe("значок приложения", () => {
  it("считает чаты и каналы Звёзд, кроме выключенных — как в меню", () => {
    const counts = { a: 2, b: 5 };
    const stars = { sat: { starId: "s", count: 3 }, room: { starId: "s", count: 4 } };
    expect(unreadTotals(counts, {}, stars, { s: star })).toEqual({ chats: 7, stars: 7 });
    expect(unreadTotals(counts, { ...muted("chat", "b"), ...muted("channel", "room") }, stars, { s: star })).toEqual({ chats: 2, stars: 3 });
    expect(unreadTotals(counts, muted("star", "s"), stars, { s: star }).stars).toBe(0);
  });

  it("кружок на Windows — до «9+»", () => {
    expect([1, 9, 10, 250].map(badgeLabel)).toEqual(["1", "9", "9+", "9+"]);
  });

  it("десктоп получает число при каждом изменении (пачкой), выход обнуляет", () => {
    const setBadge = vi.fn();
    window.quazarDesktop = { platform: "darwin", setBadge } as unknown as DesktopBridge;
    const stop = startAppBadge();
    expect(setBadge).toHaveBeenLastCalledWith({ count: 0, icon: null });
    useUnreadStore.setState({ counts: { a: 2 } });
    useStarsStore.setState({ unread: { sat: { starId: "s", count: 3 } } });
    expect(setBadge).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(300);
    expect(setBadge).toHaveBeenLastCalledWith({ count: 5, icon: null });
    useNotifyStore.setState({ settings: muted("chat", "a") });
    vi.advanceTimersByTime(300);
    expect(setBadge).toHaveBeenLastCalledWith({ count: 3, icon: null });
    stop();
    expect(setBadge).toHaveBeenLastCalledWith({ count: 0, icon: null });
  });

  it("старый десктоп без значка не трогаем; PWA — navigator.setAppBadge", async () => {
    window.quazarDesktop = { platform: "win32" } as unknown as DesktopBridge;
    const setAppBadge = vi.fn(async () => {}), clearAppBadge = vi.fn(async () => {});
    Object.assign(navigator, { setAppBadge, clearAppBadge });
    startAppBadge()();
    expect(setAppBadge).not.toHaveBeenCalled();

    delete window.quazarDesktop;
    useUnreadStore.setState({ counts: { a: 4 } });
    const stop = startAppBadge();
    expect(setAppBadge).toHaveBeenLastCalledWith(4);
    useUnreadStore.setState({ counts: {} });
    vi.advanceTimersByTime(300);
    expect(clearAppBadge).toHaveBeenCalled();
    stop();
  });
});
