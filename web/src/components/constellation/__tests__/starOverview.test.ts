import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StarDetail, StarMessage, VoicePresence } from "../../../api/stars";

const memory = new Map<string, string>();
const storage = { getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, value: string) => void memory.set(k, value), removeItem: (k: string) => void memory.delete(k) };
vi.stubGlobal("localStorage", storage);
vi.stubGlobal("sessionStorage", storage);
const listeners = new Set<(event: unknown) => void>();
vi.mock("../../../ws/socket", () => ({ socket: {
  on: (fn: (event: unknown) => void) => { listeners.add(fn); return () => listeners.delete(fn); },
  onStatus: () => () => {}, send: vi.fn(), isOpen: () => true,
} }));

const { starsApi } = await import("../../../api/stars");
const { latestText, liveRooms, peopleLine } = await import("../overview");
const { default: StarOverview } = await import("../StarOverview");
const { useDoorsStore } = await import("../../../store/doors");
const { useUiStore } = await import("../../../store/ui");
const { useHelpStore } = await import("../../../help/store");
const { useAuthStore } = await import("../../../store/auth");
const { defaultView, useStarsStore } = await import("../../../store/stars");

const at = "2026-12-27T10:00:00Z";
const person = (user_id: string, extra: Partial<VoicePresence> = {}) =>
  ({ user_id, joined_at: at, server_muted: false, ...extra }) as VoicePresence;
const star = (voice: Record<string, VoicePresence[]> = {}): StarDetail => ({
  id: "star", name: "Квазар Офис", kind: "work", my_role: "member", my_permissions: [], avatar_url: null,
  channels: [
    { id: "main", kind: "satellite", name: "главный", position: 0 },
    { id: "room", kind: "planet", name: "Переговорная", position: 1, capacity: 2, access: "open", floor_id: "f1" },
    { id: "hall", kind: "planet", name: "Ожидание", position: 2, room_kind: "lobby", access: "open", floor_id: "f1" },
  ],
  floors: [{ id: "f1", name: "1 этаж", position: 0 }, { id: "f2", name: "2 этаж", position: 1 }],
  members: [
    { user: { id: "me", username: "me", display_name: "Анна" }, role: "member" },
    { user: { id: "bob", username: "bob", display_name: "Боб" }, role: "member" },
    { user: { id: "eva", username: "eva", display_name: "Ева" }, role: "member" },
  ],
  voice,
}) as unknown as StarDetail;
const message = (extra: Partial<StarMessage> = {}) => ({
  id: "m1", star_id: "star", channel_id: "main", sender: { id: "bob", username: "bob", display_name: "Боб" },
  text: "**Привет** всем", created_at: at, kind: "text", ...extra,
}) as StarMessage;

let host: HTMLDivElement;
let root: Root;
const onOpenChannel = vi.fn();
const onOpenMap = vi.fn();
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!;
async function show(detail: StarDetail) {
  await act(async () => root.render(createElement(StarOverview, { detail, onOpenChannel, onOpenMap })));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: "me" } as never });
  useUiStore.setState({ starHintSeen: false });
  useHelpStore.setState({ article: null });
  vi.spyOn(starsApi, "latest").mockResolvedValue([message()]);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("«Обзор» Звезды", () => {
  it("с него открывается рабочая Звезда, но не гостю по ссылке и не игровая", () => {
    expect(defaultView({ kind: "work", my_role: "member" })).toBe("overview");
    expect(defaultView({ kind: "work", my_role: "visitor" })).toBe("map");
    expect(defaultView({ kind: "gaming", my_role: "owner" })).toBe("channel");
  });

  it("показывает, кто в Комнате, и впускает к ним", async () => {
    const enterRoom = vi.fn(async () => {});
    useDoorsStore.setState({ enterRoom });
    const detail = star({ room: [person("bob")], hall: [person("eva")] });
    await show(detail);
    expect(liveRooms(detail).map((r) => r.channel.id)).toEqual(["room"]);
    expect(host.textContent).toContain("Боб");
    expect(host.textContent).toContain("Переговорная, 1 этаж");
    act(() => button("Присоединиться").click());
    expect(onOpenChannel).toHaveBeenCalledWith(detail.channels[1]);
    expect(enterRoom).toHaveBeenCalledWith(detail, detail.channels[1]);
  });

  it("в полную Комнату не зовёт, скрытых людей не называет", async () => {
    await show(star({ room: [person("bob"), person("x", { hidden: true })] }));
    expect(button("Мест нет").disabled).toBe(true);
    expect(host.textContent).toContain("Боб и ещё 1");
    expect(peopleLine([], 2)).toBe("Людей внутри: 2");
    expect(peopleLine(["Боб", "Ева"])).toBe("Боб и Ева");
    expect(peopleLine(["Боб", "Ева", "Анна"])).toBe("Боб, Ева и ещё 1");
  });

  it("когда никого нет, ведёт на карту офиса", async () => {
    await show(star());
    act(() => button("Карта офиса").click());
    expect(onOpenMap).toHaveBeenCalled();
  });

  it("последнее в чатах: без разметки, открывает чат и обновляется с новым сообщением", async () => {
    vi.useFakeTimers();
    try {
      await show(star());
      expect(host.textContent).toContain("Боб: Привет всем");
      act(() => button("главный").click());
      expect(onOpenChannel).toHaveBeenCalledWith(expect.objectContaining({ id: "main" }));
      vi.mocked(starsApi.latest).mockResolvedValue([message({ id: "m2", text: "Новое" })]);
      listeners.forEach((fn) => fn({ type: "star_message", star_id: "star", message: message() }));
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(host.textContent).toContain("Боб: Новое");
    } finally {
      vi.useRealTimers();
    }
  });

  it("называет вид сообщения без текста", () => {
    expect(latestText(message({ text: "STK1:cats/1" }))).toBe("Стикер");
    expect(latestText(message({ kind: "file", text: "", file: { id: "f", name: "план.pdf", mime: "", size: 1 } }))).toBe("Файл: план.pdf");
    expect(latestText(message({ kind: "recording", text: "" }))).toBe("Запись встречи");
  });

  it("подсказка: «Подробнее» открывает справку, «Понятно» убирает насовсем", async () => {
    await show(star());
    expect(host.textContent).toContain("Это Звезда");
    act(() => button("Подробнее").click());
    expect(useHelpStore.getState().article).toBe("glossary");
    act(() => button("Понятно").click());
    expect(host.textContent).not.toContain("Это Звезда");
    expect(useUiStore.getState().starHintSeen).toBe(true);
  });

  it("вход в Звезду не помечает прочитанным чат, которого не видно", async () => {
    const seen = vi.spyOn(starsApi, "messages").mockResolvedValue([]);
    useStarsStore.setState({ details: { star: star() }, viewByStar: {}, unread: { main: { starId: "star", count: 3, mentions: 0 } } });
    await useStarsStore.getState().selectStar("star");
    expect(useStarsStore.getState().unread.main?.count).toBe(3);
    expect(useStarsStore.getState().activeChannelByStar.star).toBe("main");
    expect(seen).not.toHaveBeenCalled();
  });
});
