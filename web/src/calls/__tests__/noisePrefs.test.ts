import { beforeEach, describe, expect, it, vi } from "vitest";

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
  clear: () => memory.clear(),
});
import {
  GATE_DEFAULT_DB,
  GATE_MAX_DB,
  GATE_MIN_DB,
  engineFailedOnThisDevice,
  getMicGateLevelPref,
  getMicGatePref,
  getNoiseEnginePref,
  migrateGateOn,
  migrateNoisePrefs,
  setMicGatePref,
  setNoiseEnginePref,
  subscribeNoisePrefs,
} from "../noiseSuppression";

beforeEach(() => localStorage.clear());

describe("noise engine preference", () => {
  it("defaults to RNNoise and remembers GTCRN", () => {
    expect(getNoiseEnginePref()).toBe("rnnoise");
    setNoiseEnginePref("gtcrn");
    expect(getNoiseEnginePref()).toBe("gtcrn");
    localStorage.setItem("quazar_noise_engine", "something-else");
    expect(getNoiseEnginePref()).toBe("rnnoise");
  });

  it("notifies subscribers about the new engine", () => {
    const seen: string[] = [];
    const off = subscribeNoisePrefs(() => seen.push(getNoiseEnginePref()));
    setNoiseEnginePref("rnnoise");
    off();
    setNoiseEnginePref("gtcrn");
    expect(seen).toEqual(["rnnoise"]);
  });

  it("choosing an engine again gives it another chance on this device", () => {
    localStorage.setItem("quazar_noise_engine_failed", "gtcrn");
    expect(engineFailedOnThisDevice("gtcrn")).toBe(true);
    expect(engineFailedOnThisDevice("rnnoise")).toBe(false);
    setNoiseEnginePref("gtcrn");
    expect(engineFailedOnThisDevice("gtcrn")).toBe(false);
  });
});

describe("microphone gate preference", () => {
  it("is on at −45 dB by default", () => {
    expect(GATE_DEFAULT_DB).toBe(-45);
    expect(getMicGatePref()).toBe(-45);
    expect(getMicGateLevelPref()).toBe(-45);
    setMicGatePref(null);
    expect(getMicGatePref()).toBeNull();
    expect(getMicGateLevelPref()).toBe(-45);
  });

  it("clamps the threshold and keeps the slider value when turned off", () => {
    setMicGatePref(-5);
    expect(getMicGatePref()).toBe(GATE_MAX_DB);
    setMicGatePref(-200);
    expect(getMicGatePref()).toBe(GATE_MIN_DB);
    setMicGatePref(-44.6);
    expect(getMicGatePref()).toBe(-45);
    setMicGatePref(null);
    expect(getMicGatePref()).toBeNull();
    expect(getMicGateLevelPref()).toBe(-45);
  });
});

describe("one-time switch to RNNoise −45 dB", () => {
  const prefs = () => [
    localStorage.getItem("quazar_noise_engine"),
    localStorage.getItem("quazar_mic_gate"),
  ];

  it("moves GTCRN without the gate to RNNoise with the gate at −45 dB", () => {
    localStorage.setItem("quazar_noise_engine", "gtcrn");
    localStorage.setItem("quazar_mic_gate", "off");
    localStorage.setItem("quazar_mic_gate_level", "-30");
    migrateNoisePrefs();
    expect(getNoiseEnginePref()).toBe("rnnoise");
    expect(getMicGatePref()).toBe(-45);
    expect(getMicGateLevelPref()).toBe(-45);
  });

  it("covers people who never touched the old GTCRN default", () => {
    migrateNoisePrefs();
    expect(prefs()).toEqual(["rnnoise", "-45"]);
  });

  it("keeps GTCRN with the gate on, RNNoise users and people with suppression off", () => {
    localStorage.setItem("quazar_noise_engine", "gtcrn");
    localStorage.setItem("quazar_mic_gate", "-40");
    migrateNoisePrefs();
    expect(prefs()).toEqual(["gtcrn", "-40"]);

    localStorage.clear();
    localStorage.setItem("quazar_noise_engine", "rnnoise");
    localStorage.setItem("quazar_mic_gate", "off");
    migrateNoisePrefs();
    expect(prefs()).toEqual(["rnnoise", "off"]);

    localStorage.clear();
    localStorage.setItem("quazar_noise_suppression", "0");
    localStorage.setItem("quazar_noise_engine", "gtcrn");
    localStorage.setItem("quazar_mic_gate", "off");
    migrateNoisePrefs();
    expect(prefs()).toEqual(["gtcrn", "off"]);
  });

  it("runs only once, so GTCRN can be picked again", () => {
    localStorage.setItem("quazar_noise_engine", "gtcrn");
    migrateNoisePrefs();
    setNoiseEnginePref("gtcrn");
    setMicGatePref(null);
    migrateNoisePrefs();
    expect(prefs()).toEqual(["gtcrn", "off"]);
  });
});

describe("one-time gate switch-on after the toolbar button was removed", () => {
  const prefs = () => [
    localStorage.getItem("quazar_noise_suppression"),
    localStorage.getItem("quazar_mic_gate"),
  ];

  it("turns the gate back on at the last slider level and keeps the engine", () => {
    localStorage.setItem("quazar_noise_engine", "gtcrn");
    localStorage.setItem("quazar_mic_gate", "off");
    localStorage.setItem("quazar_mic_gate_level", "-38");
    migrateGateOn();
    expect(getMicGatePref()).toBe(-38);
    expect(getNoiseEnginePref()).toBe("gtcrn");
  });

  it("turns suppression back on and falls back to −45 dB", () => {
    localStorage.setItem("quazar_noise_suppression", "0");
    localStorage.setItem("quazar_mic_gate", "off");
    migrateGateOn();
    expect(prefs()).toEqual(["1", "-45"]);
  });

  it("leaves untouched and already-on settings alone", () => {
    migrateGateOn();
    expect(prefs()).toEqual([null, null]);
    expect(getMicGatePref()).toBe(-45);

    localStorage.clear();
    localStorage.setItem("quazar_mic_gate", "-30");
    migrateGateOn();
    expect(prefs()).toEqual([null, "-30"]);
  });

  it("runs only once, so the gate can be switched off again", () => {
    localStorage.setItem("quazar_mic_gate", "off");
    migrateGateOn();
    setMicGatePref(null);
    migrateGateOn();
    expect(getMicGatePref()).toBeNull();
  });
});
