import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const make = (value: Record<string, unknown>) => {
    const listeners = new Set<() => void>();
    return {
      getState: () => value,
      subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
      set: (patch: Record<string, unknown>) => { Object.assign(value, patch); [...listeners].forEach((fn) => fn()); },
    };
  };
  return { voice: make({}), stars: make({ details: {} }), send: vi.fn(async (..._args: unknown[]) => {}), sound: vi.fn() };
});
vi.mock("../../store/voice", () => ({ useVoiceStore: state.voice }));
vi.mock("../../store/stars", () => ({ useStarsStore: state.stars }));
vi.mock("../../api/stars", () => ({ starsApi: { raiseHand: state.send } }));
vi.mock("../../sounds/starSounds", () => ({ playStarSound: state.sound }));

import { trackHands } from "../hands";

/** Сервер показывает: я и остальные, у кого поднята рука. */
const seen = (mine: boolean | undefined, ...raised: string[]) =>
  state.stars.set({ details: { s: { voice: { c: [{ user_id: "me", hand: mine }, ...["bob", "eva"].map((id) => ({ user_id: id, hand: raised.includes(id) }))] } } } });
const speak = (speaking: boolean) => state.voice.set({ peers: [{ isLocal: true, speaking, micOn: true }] });
const up = () => state.voice.getState().handUp;

describe("поднятая рука", () => {
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    state.send.mockClear();
    state.sound.mockClear();
    state.voice.set({ status: "connected", starId: "s", channelId: "c", peers: [], deafened: false, handUp: false,
      setHand: (handUp: boolean) => state.voice.set({ handUp }) });
    seen(false);
    stop = trackHands("me");
  });
  afterEach(() => { stop(); vi.useRealTimers(); });

  it("говорит серверу один раз, пока тот не ответил; не дошло или сервер забыл — повторяет", () => {
    state.voice.set({ handUp: true });
    speak(false);
    vi.advanceTimersByTime(1000);
    expect(state.send.mock.calls).toEqual([["s", "c", true]]);
    vi.advanceTimersByTime(2500);
    expect(state.send).toHaveBeenCalledTimes(2);
    seen(true);
    vi.advanceTimersByTime(10000);
    expect(state.send).toHaveBeenCalledTimes(2);
    seen(false);
    expect(state.send).toHaveBeenCalledTimes(3);
    state.voice.set({ handUp: false });
    seen(true);
    expect(state.send).toHaveBeenLastCalledWith("s", "c", false);
  });

  it("сервер прежней версии не беспокоим", () => {
    seen(undefined);
    state.voice.set({ handUp: true });
    expect(state.send).not.toHaveBeenCalled();
  });

  it("опускается после 5 секунд речи: короткая пауза не мешает, долгая начинает счёт заново", () => {
    speak(true);
    vi.advanceTimersByTime(4000);
    // Подняли, уже разговаривая: считаем с этого момента.
    state.voice.set({ handUp: true });
    vi.advanceTimersByTime(4000);
    speak(false);
    vi.advanceTimersByTime(500);
    expect(up()).toBe(true);
    speak(true);
    vi.advanceTimersByTime(499);
    expect(up()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(up()).toBe(false);

    speak(false);
    state.voice.set({ handUp: true });
    speak(true);
    vi.advanceTimersByTime(3000);
    speak(false);
    vi.advanceTimersByTime(2000);
    speak(true);
    vi.advanceTimersByTime(4900);
    expect(up()).toBe(true);
    vi.advanceTimersByTime(100);
    expect(up()).toBe(false);
  });

  it("звук — только о новых чужих руках в моей комнате", () => {
    expect(state.sound).not.toHaveBeenCalled();
    seen(false, "bob");
    expect(state.sound).toHaveBeenCalledTimes(1);
    seen(true, "bob");
    seen(false, "bob");
    expect(state.sound).toHaveBeenCalledTimes(1);
    state.voice.set({ deafened: true });
    seen(false, "bob", "eva");
    expect(state.sound).toHaveBeenCalledTimes(1);
    // Вошёл, а рука уже поднята, — молчим.
    state.voice.set({ status: "idle", deafened: false });
    state.voice.set({ status: "connected" });
    expect(state.sound).toHaveBeenCalledTimes(1);
  });
});
