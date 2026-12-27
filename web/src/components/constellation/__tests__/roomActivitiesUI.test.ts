import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StarDetail, StarChannel } from "../../../api/stars";
import type { RoomSnapshot } from "../../../api/roomActivities";

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, value: string) => void memory.set(k, value), removeItem: (k: string) => void memory.delete(k) });
vi.mock("../../../ws/socket", () => ({ socket: { on: () => () => {}, onStatus: () => () => {}, send: vi.fn(), isOpen: () => true } }));
vi.mock("../../../api/roomActivities", () => ({ roomActivitiesApi: {
  get: vi.fn(), putItem: vi.fn(), deleteItem: vi.fn(), clearBoard: vi.fn(), pointers: vi.fn(), focus: vi.fn(),
  video: vi.fn(), uploadVideo: vi.fn(), deleteVideo: vi.fn(), videoBlob: vi.fn(),
  addLink: vi.fn(), linkMeta: vi.fn(), deleteLink: vi.fn(),
} }));

const { emptyRoom, mergeRoomSnapshot, useRoomActivities } = await import("../../../store/roomActivities");
const { roomActivitiesApi } = await import("../../../api/roomActivities");
const { useAuthStore } = await import("../../../store/auth");
const { useVoiceStore } = await import("../../../store/voice");
const { default: RoomActivities } = await import("../RoomActivities");
const { starsApi } = await import("../../../api/stars");
const { default: RoomBoard } = await import("../RoomBoard");
const { default: FocusOrbit } = await import("../FocusOrbit");
const { default: RoomVideo } = await import("../RoomVideo");
const { default: ActivityFrame } = await import("../ActivityFrame");

let host: HTMLDivElement;
let root: Root;
const channel = { id: "room", star_id: "star", kind: "planet", name: "Комната" } as StarChannel;
const detail = { id: "star", name: "Звезда", kind: "work", my_role: "member", rules_accepted: true,
  channels: [channel], members: [
    { user: { id: "me", username: "me", display_name: "Анна" }, role: "member" },
    { user: { id: "alice", username: "alice", display_name: "Алиса" }, role: "member" },
  ], voice: { room: [{ user_id: "me", is_host: false }, { user_id: "alice", is_host: true }] },
} as unknown as StarDetail;

function state(): RoomSnapshot {
  return { star_id: "star", channel_id: "room", revision: 0, server_time: new Date().toISOString(),
    board: [], focus: null, video: null, videos: [], pointers_sharer_id: null };
}
function setRoom(snapshot: RoomSnapshot) {
  useRoomActivities.setState({ userId: "me", rooms: { room: mergeRoomSnapshot(emptyRoom("star", "room"), snapshot) } });
}
function button(text: string) {
  const result = [...host.querySelectorAll("button")].find((el) => el.textContent === text);
  if (!result) throw new Error(`Button missing: ${text}`);
  return result;
}
function Board() {
  const room = useRoomActivities((st) => st.rooms.room);
  return createElement(RoomBoard, { starId: "star", channelId: "room", room, readOnly: false, canClear: false });
}
function Focus() {
  const room = useRoomActivities((st) => st.rooms.room);
  return createElement(FocusOrbit, { detail, channel, room, readOnly: false });
}
function Video() {
  const room = useRoomActivities((st) => st.rooms.room);
  return createElement(RoomVideo, { detail, channel, room, readOnly: false });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  useAuthStore.setState({ user: { id: "me", username: "me" } as never });
  useVoiceStore.setState({ status: "connected", starId: "star", channelId: "room", deafened: false });
  setRoom(state());
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:quazar-test");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("room activities interface", () => {
  it("saves a note from the editor and renders text safely on the shared board", async () => {
    vi.mocked(roomActivitiesApi.putItem).mockImplementation(async (_star, _room, id, body) => ({ ...body, id, revision: 1, updated_by: "me" }));
    await act(async () => root.render(createElement(Board)));
    const input = host.querySelector("textarea")!;
    await act(async () => { input.value = "План <script>alert(1)</script>"; Simulate.change(input); });
    await act(async () => button("Добавить заметку").click());
    expect(roomActivitiesApi.putItem).toHaveBeenCalledOnce();
    expect(roomActivitiesApi.putItem).toHaveBeenCalledWith("star", "room", expect.any(String), expect.objectContaining({ kind: "note", text: "План <script>alert(1)</script>" }));
    expect(host.querySelector("svg")?.textContent).toContain("План");
    expect(host.querySelector("script")).toBeNull();
  });

  it("turns a pointer stroke into a persisted object and can undo that drawing", async () => {
    vi.mocked(roomActivitiesApi.putItem).mockImplementation(async (_star, _room, id, body) => ({ ...body, id, revision: 1, updated_by: "me" }));
    vi.mocked(roomActivitiesApi.deleteItem).mockResolvedValue({ revision: 2 });
    await act(async () => root.render(createElement(Board)));
    const svg = host.querySelector("svg")!;
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 1200, height: 700 } as DOMRect);
    await act(async () => svg.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 10, clientY: 20 })));
    await act(async () => svg.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 100, clientY: 120 })));
    await act(async () => svg.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1 })));
    expect(roomActivitiesApi.putItem).toHaveBeenCalledWith("star", "room", expect.any(String), expect.objectContaining({
      kind: "stroke", points: [{ x: 10, y: 20 }, { x: 100, y: 120 }],
    }));
    expect(svg.querySelector("polyline")).not.toBeNull();
    await act(async () => button("Отменить мой рисунок").click());
    expect(svg.querySelector("polyline")).toBeNull();
  });

  it("starts a shared focus session with the chosen work and break durations", async () => {
    const next = { ...state(), revision: 1, focus: { owner_id: "me", version: 1, phase: "work" as const,
      running: true, work_seconds: 1500, break_seconds: 300, remaining_seconds: 1500,
      ends_at: new Date(Date.now() + 1500000).toISOString() } };
    vi.mocked(roomActivitiesApi.focus).mockResolvedValue(next);
    await act(async () => root.render(createElement(Focus)));
    await act(async () => button("25 / 5").click());
    // Цикл «работа — перерыв» включён по умолчанию.
    expect(host.querySelector('[aria-label="Цикл работы и перерыва включён"]')?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => button("Начать").click());
    expect(roomActivitiesApi.focus).toHaveBeenCalledWith("star", "room", "start", 0, 25, 5, true);
    expect(host.textContent).toContain("Фокус");
    // Ни автора, ни «общий таймер комнаты · по кругу» — только фаза и время.
    expect(host.textContent).not.toContain("Анна");
    expect(host.textContent).not.toContain("общий таймер");
    expect(host.textContent).not.toContain("по кругу");
    // Кнопки плеера (панель управления открыта с «Начать»): пауза, к перерыву, завершить (красная).
    const control = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    expect(control("Пауза").disabled).toBe(false);
    expect(control("Пауза").textContent).toBe("");
    expect(control("К перерыву").querySelector("svg")).not.toBeNull();
    expect(control("Завершить").className).toMatch(/playerStop/);
    vi.mocked(roomActivitiesApi.focus).mockResolvedValue({ ...next, revision: 2, focus: { ...next.focus, version: 2, running: false } });
    await act(async () => control("Пауза").click());
    expect(roomActivitiesApi.focus).toHaveBeenLastCalledWith("star", "room", "pause", 1, 25, 5, true);
    expect(control("Продолжить")).not.toBeNull();
    expect(host.querySelector('[role="timer"]')?.getAttribute("aria-label")).toMatch(/^На паузе/);
  });

  it("starts right away from «Начать», also after a session whose controls were left open", async () => {
    const session = (phase: "work" | "done", version: number) => ({ ...state(), revision: version, focus: {
      owner_id: "me", version, phase, running: phase === "work", work_seconds: 1500, break_seconds: 300,
      remaining_seconds: phase === "work" ? 1500 : 0,
      ends_at: phase === "work" ? new Date(Date.now() + 1500000).toISOString() : null } });
    await act(async () => root.render(createElement(Focus)));
    vi.mocked(roomActivitiesApi.focus).mockResolvedValue(session("work", 1));
    await act(async () => button("Начать").click());
    expect(roomActivitiesApi.focus).toHaveBeenLastCalledWith("star", "room", "start", 0, 25, 5, true);
    vi.mocked(roomActivitiesApi.focus).mockResolvedValue(session("done", 2));
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Завершить"]')!.click());
    vi.mocked(roomActivitiesApi.focus).mockResolvedValue(session("work", 3));
    await act(async () => button("Начать").click());
    expect(roomActivitiesApi.focus).toHaveBeenLastCalledWith("star", "room", "start", 2, 25, 5, true);
    expect(host.querySelector('button[aria-label="Завершить"]')).not.toBeNull();
  });

  it("starts a single round when the loop button is switched off", async () => {
    vi.mocked(roomActivitiesApi.focus).mockResolvedValue({ ...state(), revision: 1 });
    await act(async () => root.render(createElement(Focus)));
    await act(async () => button("25 / 5").click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Цикл работы и перерыва включён"]')!.click());
    expect(host.querySelector('[aria-label="Цикл работы и перерыва выключен"]')?.getAttribute("aria-pressed")).toBe("false");
    await act(async () => button("Начать").click());
    expect(roomActivitiesApi.focus).toHaveBeenCalledWith("star", "room", "start", 0, 25, 5, false);
  });

  it("restarts focus from a break for the controller and after a finished session for anyone", async () => {
    const session = (owner: string, phase: "work" | "break" | "done") => ({ ...state(), revision: 1,
      focus: { owner_id: owner, version: 4, phase, running: phase !== "done", loop: false, work_seconds: 3000,
        break_seconds: 600, remaining_seconds: phase === "done" ? 0 : 300,
        ends_at: phase === "done" ? null : new Date(Date.now() + 300000).toISOString() } });
    const restart = () => host.querySelector<HTMLButtonElement>('[aria-label^="Фокус заново"], [aria-label^="Снова фокус"]');
    vi.mocked(roomActivitiesApi.focus).mockResolvedValue(session("me", "work"));
    // Нет сеанса — нечего начинать заново.
    await act(async () => root.render(createElement(Focus)));
    expect(restart()).toBeNull();
    // Перерыв ведущей Алисы, она в комнате — мне нельзя.
    await act(async () => setRoom(session("alice", "break")));
    expect(restart()?.disabled).toBe(true);
    // Мой перерыв — снова 50 минут фокуса.
    await act(async () => setRoom(session("me", "break")));
    expect(restart()?.getAttribute("aria-label")).toContain("снова 50 мин работы");
    await act(async () => restart()!.click());
    expect(roomActivitiesApi.focus).toHaveBeenLastCalledWith("star", "room", "restart", 4, 25, 5, false);
    // Сеанс Алисы закончился — начать заново с её настройками может любой.
    await act(async () => setRoom({ ...session("alice", "done"), revision: 2 }));
    expect(restart()?.getAttribute("aria-label")).toContain("50 / 10 мин");
    expect(restart()?.disabled).toBe(false);
  });

  it("keeps followers' playback controls locked while personal volume remains available", async () => {
    setRoom({ ...state(), revision: 1, videos: [{ id: "v", name: "Ролик.mp4", mime: "video/mp4", size: 1000, uploader_id: "alice" }],
      video: { owner_id: "alice", version: 1, file_id: "v", playing: false, position: 0,
        updated_at: new Date().toISOString(), shared_controls: false } });
    vi.mocked(roomActivitiesApi.videoBlob).mockResolvedValue(new Blob(["video"], { type: "video/mp4" }));
    await act(async () => root.render(createElement(Video)));
    expect(button("Смотреть вместе").disabled).toBe(true);
    const volume = host.querySelector<HTMLInputElement>('[aria-label="Громкость видео у меня"]')!;
    await act(async () => { volume.value = "12"; Simulate.change(volume); });
    expect(host.querySelector("video")?.volume).toBe(0.12);
    expect(roomActivitiesApi.video).not.toHaveBeenCalled();
  });

  it("plays links on their own page, passes the common position on and shares what a person does in the player", async () => {
    const link = { provider: "rutube" as const, ref: "a".repeat(32), url: `https://rutube.ru/video/${"a".repeat(32)}/`, titled: false };
    setRoom({ ...state(), revision: 1, videos: [{ id: "v", name: "Rutube", mime: "", size: 0, uploader_id: "alice", duration: null, link }],
      video: { owner_id: "alice", version: 7, file_id: "v", playing: true, position: 40,
        updated_at: new Date().toISOString(), shared_controls: true } });
    vi.mocked(roomActivitiesApi.linkMeta).mockResolvedValue(state());
    vi.mocked(roomActivitiesApi.video).mockResolvedValue(state());
    vi.mocked(roomActivitiesApi.deleteLink).mockResolvedValue(state());
    await act(async () => root.render(createElement(Video)));
    const frame = host.querySelector("iframe")!;
    expect(new URL(frame.src).pathname).toBe("/watch.html");
    expect(roomActivitiesApi.videoBlob).not.toHaveBeenCalled();
    const posted = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    const say = (data: object) => act(async () => {
      window.dispatchEvent(new MessageEvent("message", { data: { quazar: "watch", ...data }, source: frame.contentWindow as Window }));
    });
    await say({ type: "hello" });
    const sent = posted.mock.lastCall![0] as { can: boolean; target: { version: number; playing: boolean; position: number } };
    expect(sent.can).toBe(true);
    expect(sent.target).toMatchObject({ version: 7, playing: true });
    expect(sent.target.position).toBeCloseTo(40, 0);
    // Название и длительность сервер узнаёт от плеера — один раз.
    const known = { type: "status", ready: true, title: "Кино", duration: 100, tap: false, silent: false, error: null };
    await say(known); await say({ ...known, tap: true });
    expect(roomActivitiesApi.linkMeta).toHaveBeenCalledTimes(1);
    expect(roomActivitiesApi.linkMeta).toHaveBeenCalledWith("star", "room", "v", { title: "Кино", duration: 100 });
    expect(host.textContent).toContain("нажмите на само видео");
    await say({ type: "user", action: "pause", position: 55 });
    expect(roomActivitiesApi.video).toHaveBeenLastCalledWith("star", "room", { action: "pause", version: 7, position: 55, duration: 100 });
    // Чужое окно плеером не притворится.
    window.dispatchEvent(new MessageEvent("message", { data: { quazar: "watch", type: "ended" }, source: window }));
    expect(roomActivitiesApi.video).toHaveBeenCalledTimes(1);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Убрать Rutube"]')!.click());
    expect(roomActivitiesApi.deleteLink).toHaveBeenCalledWith("star", "room", "v");
  });

  it("adds a link and keeps it in the field when the server refuses", async () => {
    setRoom(state());
    vi.mocked(roomActivitiesApi.addLink).mockRejectedValueOnce(new Error("нет")).mockResolvedValueOnce(state());
    await act(async () => root.render(createElement(Video)));
    const field = host.querySelector<HTMLInputElement>('[aria-label="Ссылка на видео"]')!;
    await act(async () => { field.value = " https://youtu.be/dQw4w9WgXcQ "; Simulate.change(field); });
    await act(async () => Simulate.submit(field.form!));
    expect(field.value).toContain("youtu.be");
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await act(async () => Simulate.submit(field.form!));
    expect(roomActivitiesApi.addLink).toHaveBeenLastCalledWith("star", "room", "https://youtu.be/dQw4w9WgXcQ");
    expect(field.value).toBe("");
  });

  it("retains the conversation controls in an expanded board/video stage", async () => {
    await act(async () => root.render(createElement(ActivityFrame, { title: "Общая доска",
      controls: createElement("button", { "aria-label": "Микрофон" }, "Микрофон"),
      children: createElement("div", null, "Доска") })));
    const frame = host.querySelector("[data-activity-frame]")!;
    Object.defineProperty(frame, "requestFullscreen", { configurable: true, value: undefined });
    await act(async () => button("На весь экран").click());
    const mic = document.querySelector('[aria-label="Микрофон"]');
    expect(mic).not.toBeNull();
    expect(mic?.closest("[class]")?.textContent).toContain("Микрофон");
    expect(document.body.textContent).toContain("Свернуть");
  });

  it("preserves an unsaved board draft while expanding and restoring the stage", async () => {
    await act(async () => root.render(createElement(ActivityFrame, { title: "Общая доска",
      controls: createElement("button", null, "Микрофон"), children: createElement(Board) })));
    const input = host.querySelector("textarea")!;
    await act(async () => { input.value = "Ещё не сохранённая заметка"; Simulate.change(input); });
    const frame = host.querySelector("[data-activity-frame]")!;
    Object.defineProperty(frame, "requestFullscreen", { configurable: true, value: undefined });
    await act(async () => button("На весь экран").click());
    expect(document.querySelector("textarea")).toBe(input);
    expect(input.value).toBe("Ещё не сохранённая заметка");
    const restore = [...document.querySelectorAll("button")].find((el) => el.textContent === "Свернуть")!;
    await act(async () => restore.click());
    expect(host.querySelector("textarea")).toBe(input);
    expect(input.value).toBe("Ещё не сохранённая заметка");
  });
});

describe("room layout", () => {
  it("shows people above the tools and keeps the running countdown visible when the tools are collapsed", async () => {
    vi.spyOn(starsApi, "bookings").mockResolvedValue([]);
    vi.spyOn(starsApi, "guestLinks").mockResolvedValue([]);
    const snapshot = { ...state(), focus: { owner_id: "me", version: 1, phase: "work" as const, running: true,
      work_seconds: 1500, break_seconds: 300, remaining_seconds: 1500, ends_at: new Date(Date.now() + 1_500_000).toISOString() } };
    vi.mocked(roomActivitiesApi.get).mockResolvedValue(snapshot);
    setRoom(snapshot);
    await act(async () => root.render(createElement(RoomActivities, { detail: { ...detail, my_permissions: [] }, channel, sharers: [], controls: null, miniControls: null,
      children: createElement("div", { id: "people" }) })));
    const tools = host.querySelector('section[aria-label="Инструменты комнаты"]')!;
    const people = host.querySelector("#people")!;
    expect(people.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const toggle = [...tools.querySelectorAll("button")].find((el) => el.textContent?.startsWith("Свернуть"))!;
    await act(async () => toggle.click());
    const visible = [...host.querySelectorAll('[role="timer"]')].filter((el) => !el.closest("[hidden]"));
    expect(visible).toHaveLength(1);
    expect(visible[0].textContent).toMatch(/Фокус · 2[45]:\d\d/);
  });
});
