import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StarChannel, StarDetail } from "../../../api/stars";
import type { RoomCache } from "../../../store/roomActivities";

const state = vi.hoisted(() => ({
  auth: { user: { id: "me" } },
  stars: { bookings: { star: [] }, loadBookings: vi.fn(), cancelBooking: vi.fn(), setDoorSign: vi.fn() },
  activities: { focus: vi.fn() },
}));
vi.mock("../../../store/auth", () => ({ useAuthStore: (selector: (value: typeof state.auth) => unknown) => selector(state.auth) }));
vi.mock("../../../store/stars", () => ({ useStarsStore: (selector: (value: typeof state.stars) => unknown) => selector(state.stars) }));
vi.mock("../../../store/roomActivities", () => ({ useRoomActivities: (selector: (value: typeof state.activities) => unknown) => selector(state.activities) }));
const memory = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, value) });
const { starsApi } = await import("../../../api/stars");
const { default: RoomTools } = await import("../RoomTools");
const { default: FocusOrbit } = await import("../FocusOrbit");

const channel = { id: "room", star_id: "star", name: "Переговорная", kind: "planet", room_kind: "meeting", access: "open" } as StarChannel;
const detail = { id: "star", kind: "work", my_role: "member", my_permissions: ["invite"], members: [], voice: {} } as unknown as StarDetail;
const room = { ready: true, clockOffset: 0, focus: null } as RoomCache;
let host: HTMLDivElement, root: Root;
function button(text: string) {
  const node = [...host.querySelectorAll("button")].find(el => el.textContent?.trim().startsWith(text));
  if (!node) throw new Error(`Missing button: ${text}`);
  return node;
}
function panel(cache = room) {
  return createElement(RoomTools, { detail, channel,
    focus: createElement(FocusOrbit, { detail, channel, room: cache, readOnly: false }),
  });
}
beforeEach(() => {
  vi.clearAllMocks(); memory.clear(); state.auth.user.id = "me";
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", { getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value) });
  vi.spyOn(starsApi, "guestLinks").mockResolvedValue([]);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const toggle = () => host.querySelector<HTMLButtonElement>("button[aria-controls]")!;
const back = () => host.querySelector<HTMLButtonElement>('button[aria-label="Назад к инструментам"]')!;

it("opens each tool from the menu and keeps unfinished forms through navigation and collapsing", async () => {
  await act(async () => root.render(panel()));
  await act(async () => button("Гости").click());
  expect(toggle().textContent).toBe("Гости");
  const select = host.querySelector("select")!;
  await act(async () => { select.value = "4"; Simulate.change(select); });
  await act(async () => back().click());
  await act(async () => button("Орбита фокуса").click());
  await act(async () => button("25 / 5").click());
  const minutes = host.querySelector<HTMLInputElement>('input[type="number"]')!;
  await act(async () => { minutes.value = "42"; Simulate.change(minutes); });
  const body = document.getElementById(toggle().getAttribute("aria-controls")!)!;
  await act(async () => toggle().click());
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
  expect(toggle().textContent).toContain("брони, гости, фокус");
  expect(body.hidden).toBe(true);
  await act(async () => toggle().click());
  expect(body.hidden).toBe(false);
  // Свернули — в следующий раз снова меню, а не последний инструмент.
  expect(back()).toBeNull();
  expect(host.querySelector("select")).toBe(select);
  expect(select.value).toBe("4");
  expect(host.querySelector('input[type="number"]')).toBe(minutes);
  expect(minutes.value).toBe("42");
  expect(starsApi.guestLinks).toHaveBeenCalledOnce();
  expect(state.activities.focus).not.toHaveBeenCalled();
});

it("remembers collapsing after remount and keeps the preference separate for another account", async () => {
  await act(async () => root.render(panel()));
  await act(async () => toggle().click());
  await act(async () => root.render(null));
  await act(async () => root.render(panel()));
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
  state.auth.user.id = "other";
  await act(async () => root.render(panel()));
  expect(toggle().getAttribute("aria-expanded")).toBe("true");
});

it("starts collapsed in a call so that people stay in view", async () => {
  await act(async () => root.render(createElement(RoomTools, { detail, channel, docked: true })));
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
  expect(toggle().textContent).toContain("брони, гости");
});

it("does not show an empty tools panel outside a work room", async () => {
  await act(async () => root.render(createElement(RoomTools, { detail: { ...detail, kind: "gaming" }, channel })));
  expect(host.querySelector("section")).toBeNull();
});

it("still collapses when browser storage is unavailable", async () => {
  vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } });
  await act(async () => root.render(panel()));
  await act(async () => toggle().click());
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
});
