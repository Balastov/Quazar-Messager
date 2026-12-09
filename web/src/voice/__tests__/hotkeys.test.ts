import { beforeEach, describe, expect, it, vi } from "vitest";
import { accelerator, comboLabel, comboOf, hotkey, loadVoiceKeys, parseCombo, saveVoiceKeys, typesText } from "../keys";
import { overlayKeys } from "../../platform/overlay";

const press = (code: string, mods: Partial<KeyboardEventInit> = {}, target: unknown = null) =>
  ({ code, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: false, target, ...mods }) as unknown as KeyboardEvent;
const input = { tagName: "TEXTAREA", isContentEditable: false };
const memory = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v) });

describe("горячие клавиши микрофона и звука, как в Discord", () => {
  beforeEach(() => memory.clear());

  it("записывает нажатое сочетание и ждёт основную клавишу, пока зажаты только модификаторы", () => {
    expect(comboOf(press("ControlLeft", { ctrlKey: true }))).toBeNull();
    expect(comboOf(press("KeyM", { ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+KeyM");
    expect(comboOf(press("F8"))).toBe("F8");
    expect(comboOf(press("Backquote", { altKey: true, metaKey: true }))).toBe("Alt+Meta+Backquote");
    expect(parseCombo("Shift+Ctrl+KeyM")).toBeNull(); // модификаторы — только в своём порядке
    expect(parseCombo("Ctrl+ShiftLeft")).toBeNull();
  });

  it("подписывает сочетания для людей", () => {
    expect(comboLabel("Ctrl+Shift+KeyM", false)).toBe("Ctrl+Shift+M");
    expect(comboLabel("Alt+Meta+Backquote", false)).toBe("Alt+Win+Ё / `");
    expect(comboLabel("Alt+Meta+KeyK", true)).toBe("Option+⌘+K");
    expect(comboLabel(null)).toBe("не назначено");
  });

  it("срабатывает на своё сочетание; печатные клавиши — не пока человек пишет", () => {
    const prefs = { ptt: false, pttKey: "Backquote", micKey: "KeyM", deafenKey: "F9" };
    expect(hotkey(press("KeyM"), prefs)).toBe("mic");
    expect(hotkey(press("KeyM", {}, input), prefs)).toBeNull();
    expect(hotkey(press("F9", {}, input), prefs)).toBe("deafen");
    expect(hotkey(press("KeyM", { shiftKey: true }), prefs)).toBeNull();
    expect(hotkey(press("KeyM", { repeat: true }), prefs)).toBeNull();
    // Ctrl+Shift+M больше не микрофон, раз назначили другое; не назначено — не срабатывает.
    expect(hotkey(press("KeyM", { ctrlKey: true, shiftKey: true }), prefs)).toBeNull();
    expect(hotkey(press("F9"), { ...prefs, deafenKey: null })).toBeNull();
  });

  it("в других программах ловит только то, что не мешает печатать", () => {
    expect(typesText("KeyM")).toBe(true);
    expect(typesText("Shift+KeyM")).toBe(true);
    expect(typesText("F8")).toBe(false);
    expect(accelerator("Ctrl+Shift+KeyM")).toBe("Control+Shift+M");
    expect(accelerator("Alt+Meta+Backquote")).toBe("Alt+Super+`");
    expect(accelerator("F8")).toBe("F8");
    expect(accelerator("Ctrl+Numpad5")).toBe("Control+num5");
    expect(accelerator("KeyM")).toBeNull();
    expect(accelerator("Pause")).toBeNull(); // Electron такую клавишу не знает
    expect(overlayKeys({ ptt: false, pttKey: "Backquote", micKey: "F8", deafenKey: "KeyD" })).toEqual({ mic: "F8", deafen: null });
    // С рацией клавиша микрофона не нужна; старые настройки без полей — Ctrl+Shift+M / Ctrl+Shift+D.
    expect(overlayKeys({ ptt: true, pttKey: "Backquote" })).toEqual({ mic: null, deafen: "Control+Shift+D" });
    expect(overlayKeys({ ptt: false, pttKey: "Backquote" })).toEqual({ mic: "Control+Shift+M", deafen: "Control+Shift+D" });
  });

  it("помнит назначенное на этом устройстве, «не назначено» — тоже", () => {
    expect(loadVoiceKeys()).toMatchObject({ micKey: "Ctrl+Shift+KeyM", deafenKey: "Ctrl+Shift+KeyD" });
    saveVoiceKeys({ ptt: false, pttKey: "Backquote", micKey: "F8", deafenKey: null });
    expect(loadVoiceKeys()).toMatchObject({ micKey: "F8", deafenKey: null });
    localStorage.setItem("quazar_voice_keys", JSON.stringify({ micKey: "мусор" }));
    expect(loadVoiceKeys().micKey).toBe("Ctrl+Shift+KeyM");
  });
});
