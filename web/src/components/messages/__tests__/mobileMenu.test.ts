import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MessageMenu from "../MessageMenu";
import { ReactionChips, SWIPE_REPLY_PX, useMessageMenuTrigger } from "../parts";

let root: Root, host: HTMLDivElement, phone: boolean;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  phone = true;
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: phone, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.useRealTimers(); });

const actions = [
  { label: "Ответить", onClick: vi.fn() },
  { label: "Удалить у всех", danger: true, onClick: vi.fn() },
  { label: "Копировать текст", onClick: vi.fn() },
];

it("opens as a bottom sheet on a phone: preview on top, dangerous actions last and apart", async () => {
  await act(async () => root.render(createElement(MessageMenu, { at: { x: 10, y: 10 }, reaction: null, actions, preview: "Привет", onClose: vi.fn() })));
  const menu = document.querySelector('[role="menu"]')!;
  expect(menu.className).toMatch(/menuSheet/);
  expect(document.body.textContent).toContain("Привет");
  const labels = [...menu.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent);
  expect(labels).toEqual(["Ответить", "Копировать текст", "Удалить у всех"]);
  expect(menu.querySelector('[class*="sheetDangerGroup"]')?.textContent).toBe("Удалить у всех");
});

it("stays a popup at the pointer on a computer", async () => {
  phone = false;
  await act(async () => root.render(createElement(MessageMenu, { at: { x: 10, y: 10 }, reaction: null, actions, preview: "Привет", onClose: vi.fn() })));
  const menu = document.querySelector('[role="menu"]') as HTMLElement;
  expect(menu.className).not.toMatch(/menuSheet/);
  expect(document.body.textContent).not.toContain("Привет");
});

it("shows seven reactions and the rest on demand; my far one is visible at once", async () => {
  phone = false;
  const onPick = vi.fn();
  const show = (current: string | null) => act(async () => root.render(createElement(MessageMenu, { key: String(current), at: { x: 10, y: 10 }, reaction: { current, onPick }, actions, onClose: vi.fn() })));
  const count = () => document.querySelectorAll('[aria-label="Реакции"] img').length;
  await show(null);
  expect(count()).toBe(7);
  await act(async () => (document.querySelector('[aria-label="Все реакции"]') as HTMLElement).click());
  expect(count()).toBe(24);
  await act(async () => (document.querySelector('[aria-label="Реакция 🚀"]') as HTMLElement).click());
  expect(onPick).toHaveBeenCalledWith("🚀");
  await show("😴");
  expect(document.querySelector('[aria-label="Убрать 😴"]')).toBeTruthy();
});

it("animates a chip added in front of me, not the ones from history", async () => {
  phone = false;
  const show = (emojis: string[]) => act(async () => root.render(createElement(ReactionChips, {
    groups: emojis.map((emoji) => ({ emoji, count: 1, mine: false, userIds: ["a"] })), nameOf: () => "Аня",
  })));
  const src = (emoji: string) => document.querySelector(`img[alt="${emoji}"]`)!.getAttribute("src");
  await show(["🔥"]);
  expect(src("🔥")).not.toBe("/reactions/1f525.webp");
  await show(["🔥", "🚀"]);
  expect(src("🚀")).toBe("/reactions/1f680.webp");
  expect(src("🔥")).not.toBe("/reactions/1f525.webp");
});

function Bubble({ onReply, onOpen }: { onReply: () => void; onOpen: (x: number, y: number) => void }) {
  const trigger = useMessageMenuTrigger(onOpen, onReply);
  return createElement("div", { id: "bubble", ...trigger }, "текст");
}

const touch = (type: string, x: number, y: number) => {
  const el = document.getElementById("bubble")!;
  const point = { clientX: x, clientY: y, identifier: 1, target: el };
  const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & { touches: unknown[]; changedTouches: unknown[] };
  Object.assign(ev, { touches: type === "touchend" ? [] : [point], changedTouches: [point] });
  el.dispatchEvent(ev);
  return ev;
};

it("replies on a left swipe past the threshold and springs back", async () => {
  const onReply = vi.fn(), onOpen = vi.fn();
  await act(async () => root.render(createElement(Bubble, { onReply, onOpen })));
  await act(async () => { touch("touchstart", 300, 100); touch("touchmove", 280, 102); touch("touchmove", 300 - SWIPE_REPLY_PX - 10, 104); });
  const el = document.getElementById("bubble")!;
  expect(el.style.transform).toMatch(/translateX\(-/);
  await act(async () => { touch("touchend", 300 - SWIPE_REPLY_PX - 10, 104); });
  expect(onReply).toHaveBeenCalledOnce();
  expect(el.style.transform).toBe("");
});

it("ignores a short swipe, a right swipe (back gesture) and vertical scrolling", async () => {
  const onReply = vi.fn(), onOpen = vi.fn();
  await act(async () => root.render(createElement(Bubble, { onReply, onOpen })));
  await act(async () => { touch("touchstart", 300, 100); touch("touchmove", 270, 100); touch("touchend", 270, 100); });
  await act(async () => { touch("touchstart", 100, 100); touch("touchmove", 200, 100); touch("touchend", 200, 100); });
  await act(async () => { touch("touchstart", 300, 100); touch("touchmove", 290, 200); touch("touchmove", 200, 210); touch("touchend", 200, 210); });
  expect(onReply).not.toHaveBeenCalled();
});

it("long press opens the menu and the lifted finger does not click an item under it", async () => {
  vi.useFakeTimers();
  const onReply = vi.fn(), onOpen = vi.fn();
  await act(async () => root.render(createElement(Bubble, { onReply, onOpen })));
  await act(async () => { touch("touchstart", 50, 60); vi.advanceTimersByTime(500); });
  expect(onOpen).toHaveBeenCalledWith(50, 60);
  let end!: Event;
  await act(async () => { end = touch("touchend", 50, 60); });
  expect(end.defaultPrevented).toBe(true);
  expect(onReply).not.toHaveBeenCalled();
});
