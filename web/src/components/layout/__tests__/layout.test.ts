import {act, createElement} from "react";
import {createRoot, type Root} from "react-dom/client";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
const memory = new Map<string, string>();
const storage = {getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k)};
vi.stubGlobal("localStorage", storage);
const {clampPane, CONTENT_MIN, fitMembers, MEMBERS_COLLAPSED, useLayoutStore} = await import("../../../store/layout");
const {default: PaneResizer} = await import("../PaneResizer");
const {useDesktopShortcuts} = await import("../../../navigation/useDesktopShortcuts");
const {useChatStore} = await import("../../../store/chat");
const {useUiStore} = await import("../../../store/ui");

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", storage);
  useLayoutStore.setState({chatListWidth: null, chatListCollapsed: false, channelsCollapsed: false, quickSwitchOpen: false});
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();});

it("keeps a pane within its limits and leaves room for the content", () => {
  expect(clampPane(100, 240, 480)).toBe(240);
  expect(clampPane(900, 240, 480)).toBe(480);
  expect(clampPane(400, 240, 480, 700)).toBe(700 - CONTENT_MIN);
  // Окно совсем узкое — не меньше минимума.
  expect(clampPane(400, 240, 480, 300)).toBe(240);
});

it("gives way to the room chat: narrower first, then avatars only", () => {
  expect(fitMembers(280, 900)).toBe(280);
  expect(fitMembers(400, 250.6)).toBe(250);
  expect(fitMembers(280, 180)).toBe(MEMBERS_COLLAPSED);
  expect(fitMembers(MEMBERS_COLLAPSED, 20)).toBe(MEMBERS_COLLAPSED);
});

it("resizes with the keyboard and resets on double click", async () => {
  const commits: number[] = [];
  let reset = 0;
  await act(async () => root.render(createElement(PaneResizer, {
    label: "Ширина списка чатов", width: 320, min: 240, max: () => 400,
    onChange: () => {}, onCommit: (w: number) => commits.push(w), onReset: () => reset++,
  })));
  const handle = host.querySelector<HTMLElement>('[role="separator"]')!;
  expect(handle.getAttribute("aria-valuenow")).toBe("320");
  handle.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowRight", bubbles: true}));
  handle.dispatchEvent(new KeyboardEvent("keydown", {key: "End", bubbles: true}));
  handle.dispatchEvent(new KeyboardEvent("keydown", {key: "Home", bubbles: true}));
  handle.dispatchEvent(new MouseEvent("dblclick", {bubbles: true}));
  expect(commits).toEqual([344, 400, 240]);
  expect(reset).toBe(1);
});

it("drags a right-hand pane by its left edge and skips the gap down to avatars", async () => {
  const commits: number[] = [];
  const show = (width: number) => act(async () => root.render(createElement(PaneResizer, {
    label: "Ширина участников", side: "left", width, min: 72, gap: 200, max: () => 480,
    onChange: () => {}, onCommit: (w: number) => commits.push(w), onReset: () => {},
  })));
  const press = (key: string) => host.querySelector('[role="separator"]')!.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true}));
  await show(280);
  press("ArrowLeft");
  await show(200);
  press("ArrowRight");
  await show(72);
  press("ArrowLeft");
  expect(commits).toEqual([304, 72, 200]);
});

function Shortcuts() {
  useDesktopShortcuts(true);
  return createElement("div", null,
    createElement("button", {"data-chat-id": "a", onClick: () => useChatStore.setState({activeChatId: "a"})}),
    createElement("button", {"data-chat-id": "b", onClick: () => useChatStore.setState({activeChatId: "b"})}),
  );
}

it("handles Ctrl+K, Ctrl+\\ and Alt+arrows", async () => {
  useUiStore.setState({tab: "chats", peerOverlayOpen: true});
  useChatStore.setState({activeChatId: "a"});
  await act(async () => root.render(createElement(Shortcuts)));
  const key = (init: KeyboardEventInit) => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", {bubbles: true, cancelable: true, ...init})));
  await key({key: "\\", code: "Backslash", ctrlKey: true});
  expect(useLayoutStore.getState().chatListCollapsed).toBe(true);
  await key({key: "ArrowDown", altKey: true});
  expect(useChatStore.getState().activeChatId).toBe("b");
  await key({key: "ArrowUp", altKey: true});
  expect(useChatStore.getState().activeChatId).toBe("a");
  await key({key: "Escape"});
  expect(useUiStore.getState().peerOverlayOpen).toBe(false);
  await key({key: "л", code: "KeyK", ctrlKey: true});
  expect(useLayoutStore.getState().quickSwitchOpen).toBe(true);
  useUiStore.setState({tab: "stars"});
  useLayoutStore.setState({quickSwitchOpen: false});
  await key({key: "\\", code: "Backslash", metaKey: true});
  expect(useLayoutStore.getState().channelsCollapsed).toBe(true);
});
