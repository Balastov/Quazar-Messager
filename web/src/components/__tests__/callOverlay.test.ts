import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, value: string) => void memory.set(k, value), removeItem: (k: string) => void memory.delete(k) });
vi.mock("../../ws/socket", () => ({ socket: { on: () => () => {}, onStatus: () => () => {}, send: vi.fn(), isOpen: () => true } }));

const { useCallStore } = await import("../../store/call");
const { useCallViewStore } = await import("../../store/callView");
const { useChatStore } = await import("../../store/chat");
const { useRemindersStore } = await import("../../store/reminders");
const { useUiStore } = await import("../../store/ui");
const { default: CallOverlay, formatClock, formatDuration } = await import("../CallOverlay");

let host: HTMLDivElement;
let root: Root;

const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const buttonByText = (text: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes(text)) ?? null;

function setCall(patch: Record<string, unknown>) {
  act(() => useCallStore.setState({
    chatId: "chat-1", peerUserId: "u-2", peerUsername: "Марина", media: { audio: true, video: false },
    remoteStream: null, remoteVideo: { video: false, screen: false }, localVideo: null, ...patch,
  } as never));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  Object.defineProperty(HTMLMediaElement.prototype, "srcObject", { configurable: true, get: () => null, set: () => {} });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(createElement(CallOverlay)));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  act(() => useCallStore.setState({ phase: "idle", remoteStream: null } as never));
  act(() => useCallViewStore.setState({ view: "full", capsule: null }));
  vi.restoreAllMocks();
});

describe("звонок 1-1: «Двойная звезда»", () => {
  it("время разговора и длительность пишутся по-человечески", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(768_000)).toBe("12:48");
    expect(formatClock(3_723_000)).toBe("1:02:03");
    expect(formatDuration(45_000)).toBe("45 с");
    expect(formatDuration(860_000)).toBe("14 мин 20 с");
    expect(formatDuration(3_720_000)).toBe("1 ч 2 мин");
  });

  it("«Перезвоню через 10 мин»: отклоняет, пишет собеседнику и ставит напоминание на это сообщение", async () => {
    const reject = vi.fn();
    const sendMessage = vi.fn(async () => "msg-9");
    const setReminder = vi.fn(async () => ({}) as never);
    act(() => useChatStore.setState({ sendMessage } as never));
    act(() => useRemindersStore.setState({ set: setReminder } as never));
    setCall({ phase: "incoming", reject });

    expect(button("Принять")).not.toBeNull();
    const before = Date.now();
    await act(async () => Simulate.click(buttonByText("Перезвоню через 10 мин")!));

    expect(reject).toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith("chat-1", "Не могу говорить, перезвоню через 10 минут");
    expect(setReminder).toHaveBeenCalledTimes(1);
    const [target, at] = setReminder.mock.calls[0] as unknown as [unknown, Date];
    expect(target).toEqual({ kind: "chat", chatId: "chat-1", messageId: "msg-9" });
    expect(at.getTime() - before).toBeGreaterThanOrEqual(10 * 60_000 - 1000);
    expect(at.getTime() - before).toBeLessThan(10 * 60_000 + 5000);
  });

  it("быстрый ответ без напоминания — только сообщение", async () => {
    const sendMessage = vi.fn(async () => "msg-1");
    const setReminder = vi.fn();
    act(() => useChatStore.setState({ sendMessage } as never));
    act(() => useRemindersStore.setState({ set: setReminder } as never));
    setCall({ phase: "incoming", reject: vi.fn() });
    await act(async () => Simulate.click(buttonByText("Не могу, напиши")!));
    expect(sendMessage).toHaveBeenCalledWith("chat-1", "Не могу говорить, напиши, пожалуйста");
    expect(setReminder).not.toHaveBeenCalled();
  });

  it("Esc сворачивает звонок в капсулу, клик по капсуле разворачивает", async () => {
    setCall({ phase: "active" });
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(button("Завершить")).not.toBeNull();

    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(useCallViewStore.getState().view).toBe("mini");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    // В капсуле остаются микрофон и «Завершить».
    expect(button("Выключить микрофон")).not.toBeNull();
    expect(button("Завершить")).not.toBeNull();

    await act(async () => Simulate.click(button("Развернуть звонок")!));
    expect(useCallViewStore.getState().view).toBe("full");
  });

  it("«Чат» на широком окне открывает переписку рядом со звонком", async () => {
    const selectChat = vi.fn(async () => {});
    act(() => useChatStore.setState({ selectChat } as never));
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1400 });
    setCall({ phase: "active" });
    await act(async () => Simulate.click(button("Переписка")!));
    expect(selectChat).toHaveBeenCalledWith("chat-1");
    expect(useUiStore.getState().tab).toBe("chats");
    expect(useCallViewStore.getState().view).toBe("chat");
    expect(host.querySelector('[role="dialog"]')!.className).toMatch(/rootBeside/);
  });

  it("новый звонок всегда открывается на весь экран", () => {
    act(() => useCallViewStore.setState({ view: "mini" }));
    setCall({ phase: "incoming" });
    expect(useCallViewStore.getState().view).toBe("full");
  });

  it("итог: «Перезвонить» звонит тому же человеку тем же видом звонка", async () => {
    const startAudioCall = vi.fn(async () => {});
    setCall({ phase: "active", startAudioCall });
    setCall({ phase: "ended", endReason: "hangup", startAudioCall });
    expect(host.textContent).toContain("Звонок завершён");
    await act(async () => Simulate.click(buttonByText("Перезвонить")!));
    expect(startAudioCall).toHaveBeenCalledWith("chat-1", "u-2");
  });
});
