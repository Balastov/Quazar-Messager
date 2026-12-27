import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const make = (value: Record<string, unknown>) => {
    const listeners = new Set<() => void>();
    return {
      value,
      getState: () => value,
      subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
      set: (patch: Record<string, unknown>) => { Object.assign(value, patch); listeners.forEach((fn) => fn()); },
    };
  };
  return {
    voice: make({ status: "idle", starId: null, channelId: null, listenOnly: false, micUnavailable: false, micOn: true, deafened: false, keys: { ptt: false } }),
    stars: make({ details: {} }),
    send: vi.fn(async (..._args: unknown[]) => {}),
  };
});
vi.mock("../../store/voice", () => ({ useVoiceStore: state.voice }));
vi.mock("../../store/stars", () => ({ useStarsStore: state.stars }));
vi.mock("../../api/stars", () => ({ starsApi: { shareQuiet: state.send } }));

import { myQuiet, trackQuiet } from "../shareQuiet";

/** Сервер показывает меня в комнате. */
const seen = (me: Record<string, unknown> | null) =>
  state.stars.set({ details: { s: { voice: { c: me ? [{ user_id: "me", ...me }] : [] } } } });

describe("мои микрофон и динамики для списков участников", () => {
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    state.send.mockClear();
    state.voice.set({ status: "connected", starId: "s", channelId: "c", listenOnly: false, micUnavailable: false, micOn: true, deafened: false, keys: { ptt: false } });
    seen(null);
    stop = trackQuiet("me");
  });
  afterEach(() => { stop(); vi.useRealTimers(); });

  it("говорит, только когда сервер показывает другое, и щелчки собирает в один", () => {
    seen({ mic_off: false, sound_off: false });
    vi.advanceTimersByTime(1000);
    expect(state.send).not.toHaveBeenCalled();
    state.voice.set({ micOn: false });
    state.voice.set({ micOn: true });
    state.voice.set({ micOn: false, deafened: true });
    vi.advanceTimersByTime(1000);
    expect(state.send.mock.calls).toEqual([["s", "c", { mic_off: true, sound_off: true }]]);
    seen({ mic_off: true, sound_off: true });
    vi.advanceTimersByTime(1000);
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it("вошёл с выключенным — ждёт, пока сервер увидит в комнате; перезапуск сервера исправляет", () => {
    state.voice.set({ micOn: false });
    vi.advanceTimersByTime(1000);
    expect(state.send).not.toHaveBeenCalled();
    seen({ mic_off: false, sound_off: false });
    vi.advanceTimersByTime(1000);
    expect(state.send).toHaveBeenCalledTimes(1);
    seen({ mic_off: true, sound_off: false });
    seen({ mic_off: false, sound_off: false });
    vi.advanceTimersByTime(1000);
    expect(state.send).toHaveBeenCalledTimes(2);
  });

  it("сервер прежней версии не беспокоим", () => {
    seen({});
    state.voice.set({ micOn: false });
    vi.advanceTimersByTime(1000);
    expect(state.send).not.toHaveBeenCalled();
  });

  it("рация и «Только слушать» — не выключенный микрофон", () => {
    const base = { status: "connected", listenOnly: false, micUnavailable: false, micOn: false, deafened: false, keys: { ptt: true } } as Parameters<typeof myQuiet>[0];
    expect(myQuiet(base)).toEqual({ mic_off: false, sound_off: false });
    expect(myQuiet({ ...base, deafened: true })).toEqual({ mic_off: true, sound_off: true });
    expect(myQuiet({ ...base, listenOnly: true, deafened: true })).toEqual({ mic_off: false, sound_off: true });
    expect(myQuiet({ ...base, micUnavailable: true })!.mic_off).toBe(true);
    expect(myQuiet({ ...base, status: "idle" })).toBeNull();
  });
});
