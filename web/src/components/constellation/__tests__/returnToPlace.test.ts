import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const memoryStorage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memoryStorage.get(k) ?? null,
  setItem: (k: string, v: string) => void memoryStorage.set(k, String(v)),
  removeItem: (k: string) => void memoryStorage.delete(k),
  clear: () => memoryStorage.clear(),
});

const mocks = vi.hoisted(() => ({ join: vi.fn(), openChannelLink: vi.fn(), refreshStar: vi.fn() }));
vi.mock("../../../store/voice", async () => {
  const { create } = await import("zustand");
  return { useVoiceStore: create(() => ({ status: "idle", starId: null as string | null, channelId: null as string | null, join: mocks.join })) };
});
vi.mock("../../../store/call", async () => {
  const { create } = await import("zustand");
  return { useCallStore: create(() => ({ phase: "idle" })) };
});
vi.mock("../../../store/auth", async () => {
  const { create } = await import("zustand");
  return { useAuthStore: create(() => ({ user: { id: "me" } })) };
});
vi.mock("../../../store/stars", async () => {
  const { create } = await import("zustand");
  return { useStarsStore: create(() => ({ details: {} as Record<string, unknown>, refreshStar: mocks.refreshStar, openChannelLink: mocks.openChannelLink })) };
});

import ReturnToPlace, { peopleText } from "../ReturnToPlace";
import { LAST_PLACE_KEY, LAST_PLACE_TTL, readLastPlace, trackLastPlace } from "../../../store/lastPlace";
import { useVoiceStore } from "../../../store/voice";
import { useStarsStore } from "../../../store/stars";
import type { StarDetail } from "../../../api/stars";

let host: HTMLDivElement, root: Root;
const member = (id: string, first: string) => ({ user: { id, username: id, display_name: first } });
const star = (voice: Record<string, unknown[]>) => ({
  id: "s1", name: "Квазар", kind: "work", channels: [{ id: "c1", name: "Переговорная" }],
  members: [member("me", "Я"), member("anya", "Аня"), member("gleb", "Глеб")], voice,
}) as unknown as StarDetail;
const remember = (at = Date.now()) => memoryStorage.set(LAST_PLACE_KEY, JSON.stringify({ userId: "me", starId: "s1", channelId: "c1", at }));
const render = () => act(async () => root.render(createElement(ReturnToPlace)));
const card = () => document.querySelector("[data-return-to-place]");
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); memoryStorage.clear();
  useVoiceStore.setState({ status: "idle", starId: null, channelId: null });
  useStarsStore.setState({ details: {} });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it("offers to return while people are still in the room and rejoins on click", async () => {
  remember();
  await render();
  expect(mocks.refreshStar).toHaveBeenCalledWith("s1");
  await act(async () => useStarsStore.setState({ details: { s1: star({ c1: [{ user_id: "me" }, { user_id: "anya" }, { user_id: "gleb" }] }) } }));
  expect(card()?.textContent).toContain("Вернуться в Комнату «Переговорная»?");
  expect(card()?.textContent).toContain("Сейчас там: Аня, Глеб.");
  await act(async () => button("Вернуться").click());
  expect(mocks.openChannelLink).toHaveBeenCalledWith("s1", "c1");
  expect(mocks.join).toHaveBeenCalledWith("s1", "c1");
  expect(card()).toBeNull();
  expect(memoryStorage.has(LAST_PLACE_KEY)).toBe(false);
});

it("forgets the room once everyone left, on «Не сейчас» and after 12 hours", async () => {
  remember();
  useStarsStore.setState({ details: { s1: star({ c1: [{ user_id: "me" }] }) } });
  await render();
  expect(card()).toBeNull();
  expect(memoryStorage.has(LAST_PLACE_KEY)).toBe(false);
  await act(async () => root.render(null));

  remember();
  useStarsStore.setState({ details: { s1: star({ c1: [{ user_id: "anya" }] }) } });
  await render();
  await act(async () => button("Не сейчас").click());
  expect(card()).toBeNull();
  expect(memoryStorage.has(LAST_PLACE_KEY)).toBe(false);

  remember(Date.now() - LAST_PLACE_TTL - 1);
  expect(readLastPlace("me")).toBeNull();
  remember();
  expect(readLastPlace("someone-else")).toBeNull();
});

it("remembers the room only while the page closes, not when the person leaves", () => {
  const stop = trackLastPlace("me");
  useVoiceStore.setState({ status: "connected", starId: "s1", channelId: "c1" });
  expect(readLastPlace("me")).toMatchObject({ starId: "s1", channelId: "c1" });
  useVoiceStore.setState({ status: "idle" });
  expect(readLastPlace("me")).toBeNull();

  useVoiceStore.setState({ status: "connected", starId: "s1", channelId: "c1" });
  window.dispatchEvent(new Event("pagehide"));
  useVoiceStore.setState({ status: "idle" });
  expect(readLastPlace("me")).toMatchObject({ starId: "s1", channelId: "c1" });
  stop();
});

it("names people briefly, also when the room hides who is inside", () => {
  expect(peopleText(["Аня", "Глеб", "Вера", "Олег"], 0)).toBe("Аня, Глеб, Вера и ещё 1");
  expect(peopleText([], 3)).toBe("3 человека");
  expect(peopleText([], 5)).toBe("5 человек");
});
