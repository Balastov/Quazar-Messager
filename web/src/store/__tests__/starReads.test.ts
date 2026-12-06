import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
});
const ws = vi.hoisted(() => ({ handlers: new Set<(event: { type: string }) => void>() }));
vi.mock("../../ws/socket", () => ({ socket: {
  on: (fn: (event: { type: string }) => void) => { ws.handlers.add(fn); return () => ws.handlers.delete(fn); },
  onStatus: () => () => {}, send: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), isOpen: () => true,
} }));

const { starsApi } = await import("../../api/stars");
const { readCount, useStarReadsStore } = await import("../starReads");
const { useAuthStore } = await import("../auth");
const { default: StarReadersDialog } = await import("../../components/constellation/StarReadersDialog");

const emit = (event: object) => { for (const fn of ws.handlers) fn(event as { type: string }); };
const msg = (at: string, sender = "me") => ({ created_at: at, sender: { id: sender } });

beforeEach(() => {
  useStarReadsStore.getState().reset();
  vi.restoreAllMocks();
});

describe("прочитали N из M", () => {
  it("считает по отметкам, без автора; равная отметка — прочитано", () => {
    const reads = { audience: ["me", "a", "b", "c"], marks: { a: "2026-12-06T10:00:00.123456+00:00", b: "2026-12-06T09:00:00Z", me: "2026-12-06T12:00:00Z" } };
    expect(readCount(reads, msg("2026-12-06T10:00:00.123456+00:00"))).toEqual({ read: 1, total: 3 });
    expect(readCount(reads, msg("2026-12-06T08:00:00Z"))).toEqual({ read: 2, total: 3 });
    expect(readCount(undefined, msg("2026-12-06T08:00:00Z"))).toBeNull();
  });

  it("загрузка, события пачкой (только вперёд) и сброс при смене аккаунта", async () => {
    vi.spyOn(starsApi, "channelReads").mockResolvedValue({ audience: ["me", "a", "b"], marks: { a: "2026-12-06T09:00:00Z" } });
    // Событие до загрузки — канал не открыт, игнорируем.
    emit({ type: "star_channel_reads", channel_id: "ch", marks: { b: "2026-12-06T09:00:00Z" } });
    await useStarReadsStore.getState().load("star", "ch");
    expect(starsApi.channelReads).toHaveBeenCalledWith("star", "ch");
    emit({ type: "star_channel_reads", channel_id: "ch", marks: { a: "2026-12-06T08:00:00Z", b: "2026-12-06T11:00:00Z" } });
    expect(useStarReadsStore.getState().byChannel.ch.marks).toEqual({ a: "2026-12-06T09:00:00Z", b: "2026-12-06T11:00:00Z" });
    expect(readCount(useStarReadsStore.getState().byChannel.ch, msg("2026-12-06T10:00:00Z"))).toEqual({ read: 1, total: 2 });
    useAuthStore.setState({ user: { id: "me" } as never });
    useAuthStore.setState({ user: { id: "other" } as never });
    expect(useStarReadsStore.getState().byChannel).toEqual({});
  });
});

describe("окно «Кто прочитал» в Звезде", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  it("показывает прочитавших и ещё не прочитавших и обновляется по событию канала", async () => {
    const user = (id: string, name: string) => ({ id, username: id, display_name: name, avatar_url: null });
    const readers = vi.spyOn(starsApi, "messageReaders")
      .mockResolvedValueOnce({ read: [user("a", "Анна")], unread: [user("b", "Борис"), user("c", "Вера")] } as never)
      .mockResolvedValueOnce({ read: [user("a", "Анна"), user("b", "Борис")], unread: [user("c", "Вера")] } as never);
    const message = { id: "m1", star_id: "star", channel_id: "ch", thread_id: null } as never;
    await act(async () => root.render(createElement(StarReadersDialog, { message, onClose: () => {} })));
    expect(readers).toHaveBeenCalledWith("star", "ch", "m1");
    expect(document.body.textContent).toContain("Прочитали · 1");
    expect(document.body.textContent).toContain("Ещё не прочитали · 2");
    await act(async () => {
      emit({ type: "star_channel_reads", channel_id: "other", marks: {} });
      emit({ type: "star_channel_reads", channel_id: "ch", marks: { b: "2026-12-06T11:00:00Z" } });
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(readers).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain("Прочитали · 2");
  });
});
