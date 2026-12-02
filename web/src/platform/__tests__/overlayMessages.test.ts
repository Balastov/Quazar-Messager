/** Сообщения в оверлее десктопа: только пока я в комнате или звонке, одна всплывашка на разговор. */
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StarDetail } from "../../api/stars";
import type { DesktopBridge } from "../desktop";

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) });
vi.mock("../../ws/socket", () => ({ socket: { on: () => () => {}, onStatus: () => () => {}, send: vi.fn(), isOpen: () => true } }));

const { messageToasts, overlayAction, startOverlay } = await import("../overlay");
const { useOverlayMessages, overlayMessage, OVERLAY_MESSAGE_MS } = await import("../overlayMessages");
const { useVoiceStore } = await import("../../store/voice");
const { useStarsStore } = await import("../../store/stars");

const detail = { id: "star", members: [], my_permissions: [], channels: [{ id: "room", kind: "planet", name: "Игровая" }] } as unknown as StarDetail;
const chat = (chatId: string) => ({ chatId });

beforeEach(() => {
  memory.clear();
  useOverlayMessages.setState({ items: [] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

describe("очередь сообщений для оверлея", () => {
  it("одна всплывашка на разговор со счётчиком, новые сверху, не больше трёх, живут 20 секунд", () => {
    const store = useOverlayMessages.getState();
    store.add({ title: "Анна", text: "Привет", target: chat("a") }, 1000);
    store.add({ title: "Боб", text: "Ты где?", target: chat("b") }, 2000);
    store.add({ title: "Анна", text: "Заходи в игру", target: chat("a") }, 3000);
    let { items } = useOverlayMessages.getState();
    expect(items.map((m) => [m.title, m.text, m.count])).toEqual([["Анна", "Заходи в игру", 2], ["Боб", "Ты где?", 1]]);
    store.add({ title: "Гильдия", text: "сбор", target: { starId: "s", channelId: "sat", threadId: null } }, 3500);
    store.add({ title: "Вера", text: "…", target: chat("v") }, 4000);
    items = useOverlayMessages.getState().items;
    expect(items.map((m) => m.title)).toEqual(["Вера", "Гильдия", "Анна"]);
    store.prune(3000 + OVERLAY_MESSAGE_MS);
    expect(useOverlayMessages.getState().items.map((m) => m.title)).toEqual(["Вера", "Гильдия"]);
  });

  it("всплывашки: «💬 Имя · N», текст, «Открыть» и «Скрыть»; будильник — к первому истечению", () => {
    useOverlayMessages.getState().add({ title: "Анна", text: "Привет", target: chat("a") }, 0);
    useOverlayMessages.getState().add({ title: "Анна", text: "Заходи", target: chat("a") }, 5000);
    const { toasts, wakeIn } = messageToasts(useOverlayMessages.getState().items, 6000);
    expect(toasts).toEqual([{ id: "message:chat-a", kind: "message", title: "💬 Анна · 2", sub: "Заходи",
      actions: [{ id: "open", label: "Открыть", tone: "primary" }, { id: "dismiss", label: "Скрыть" }] }]);
    expect(wakeIn).toBe(5000 + OVERLAY_MESSAGE_MS - 6000);
  });

  it("«Открыть» открывает чат или Спутник и убирает всплывашку; «Скрыть» только убирает", async () => {
    const opened: unknown[] = [];
    const onChat = (e: Event) => opened.push(["chat", (e as CustomEvent).detail]);
    const onStar = (e: Event) => opened.push(["star", (e as CustomEvent).detail]);
    window.addEventListener("quazar-open-chat", onChat);
    window.addEventListener("quazar-open-star", onStar);
    overlayMessage({ title: "Анна", text: "Привет", target: chat("a") });
    overlayMessage({ title: "Гильдия", text: "сбор", target: { starId: "s", channelId: "sat", messageId: "m1", threadId: null } });
    await overlayAction({ toast: "message:chat-a", action: "open" }, new Map());
    await overlayAction({ toast: "message:star-sat-", action: "dismiss" }, new Map());
    await overlayAction({ toast: "message:chat-a", action: "open" }, new Map()); // уже убрана — ничего
    expect(opened).toEqual([["chat", { chatId: "a" }]]);
    expect(useOverlayMessages.getState().items).toEqual([]);
    window.removeEventListener("quazar-open-chat", onChat);
    window.removeEventListener("quazar-open-star", onStar);
  });

  it("в оверлей попадают только в комнате или звонке", () => {
    const setOverlay = vi.fn();
    startOverlay({ setOverlay } as unknown as DesktopBridge);
    useVoiceStore.setState({ status: "idle", channelId: null, starId: null, peers: [] });
    act(() => overlayMessage({ title: "Анна", text: "Привет", target: chat("a") }));
    expect(setOverlay).toHaveBeenLastCalledWith(null);
    act(() => {
      useStarsStore.setState({ details: { star: detail } });
      useVoiceStore.setState({ status: "connected", starId: "star", channelId: "room",
        peers: [{ userId: "me", name: "Я", isLocal: true, speaking: false, micOn: true, screenSharing: false, cameraOn: false }] });
    });
    expect(setOverlay).toHaveBeenLastCalledWith(expect.objectContaining({ room: "Игровая",
      toasts: [expect.objectContaining({ id: "message:chat-a", sub: "Привет" })] }));
  });
});
