/**
 * Рация (push-to-talk) и горячие клавиши комнат и звонков. Настройки — на этом устройстве.
 * В браузере клавиши работают, пока вкладка Quazar в фокусе; приложение для компьютера ловит их
 * и в других программах (accelerator → оверлей десктопа).
 *
 * Сочетание хранится строкой «Ctrl+Alt+Shift+Meta+<KeyboardEvent.code>» (модификаторы — в этом порядке,
 * только нажатые): «Ctrl+Shift+KeyM», «F8», «Alt+Backquote». null — клавиша не назначена.
 */

export interface VoiceKeyPrefs {
  /** Рация: микрофон включён, только пока держишь клавишу. */
  ptt: boolean;
  /** KeyboardEvent.code клавиши рации. */
  pttKey: string;
  /** Включить/выключить микрофон. Нет поля (старые настройки) — по умолчанию. */
  micKey?: string | null;
  /** Выключить/включить звук собеседников (и свой микрофон). */
  deafenKey?: string | null;
}

export type HotkeyAction = "mic" | "deafen";

const KEY = "quazar_voice_keys";
export const DEFAULT_MIC_KEY = "Ctrl+Shift+KeyM";
export const DEFAULT_DEAFEN_KEY = "Ctrl+Shift+KeyD";
const DEFAULTS: Required<VoiceKeyPrefs> = { ptt: false, pttKey: "Backquote", micKey: DEFAULT_MIC_KEY, deafenKey: DEFAULT_DEAFEN_KEY };

const keyOrNull = (value: unknown, fallback: string): string | null =>
  value === null ? null : typeof value === "string" && parseCombo(value) ? value : fallback;

export function loadVoiceKeys(): Required<VoiceKeyPrefs> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<VoiceKeyPrefs>;
    return {
      ptt: typeof saved.ptt === "boolean" ? saved.ptt : DEFAULTS.ptt,
      pttKey: typeof saved.pttKey === "string" && saved.pttKey ? saved.pttKey : DEFAULTS.pttKey,
      micKey: keyOrNull(saved.micKey, DEFAULT_MIC_KEY),
      deafenKey: keyOrNull(saved.deafenKey, DEFAULT_DEAFEN_KEY),
    };
  } catch {
    return DEFAULTS;
  }
}

export function saveVoiceKeys(prefs: VoiceKeyPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

/** Назначенное сочетание действия (у старых настроек поля нет — значит, по умолчанию). */
export function actionKey(prefs: VoiceKeyPrefs, action: HotkeyAction): string | null {
  const value = action === "mic" ? prefs.micKey : prefs.deafenKey;
  return value === undefined ? (action === "mic" ? DEFAULT_MIC_KEY : DEFAULT_DEAFEN_KEY) : value;
}

/** «`» → «Ё/`», KeyV → «V», Space → «Пробел». */
export function keyLabel(code: string): string {
  if (code === "Backquote") return "Ё / `";
  if (code === "Space") return "Пробел";
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return `Num ${code.slice(6)}`;
  return code.replace(/(Left|Right)$/, " $1");
}

/** Печатают текст — клавиши рации и горячие клавиши не перехватываем. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

export interface Combo {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  code: string;
}

const MODIFIER_CODES = new Set([
  "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight",
  "OSLeft", "OSRight", "CapsLock", "Fn", "FnLock", "NumLock",
]);
const CODE = /^[A-Za-z][A-Za-z0-9]{0,30}$/;

export function parseCombo(value: string): Combo | null {
  const parts = value.split("+");
  const code = parts.pop() ?? "";
  if (!CODE.test(code) || MODIFIER_CODES.has(code)) return null;
  const combo: Combo = { ctrl: false, alt: false, shift: false, meta: false, code };
  const order = ["Ctrl", "Alt", "Shift", "Meta"];
  let last = -1;
  for (const part of parts) {
    const at = order.indexOf(part);
    if (at <= last) return null;
    last = at;
    combo[part.toLowerCase() as "ctrl" | "alt" | "shift" | "meta"] = true;
  }
  return combo;
}

export function comboString(c: Combo): string {
  return [c.ctrl && "Ctrl", c.alt && "Alt", c.shift && "Shift", c.meta && "Meta", c.code].filter(Boolean).join("+");
}

/** Нажатое сочетание; null — пока нажат только модификатор (ждём основную клавишу). */
export function comboOf(e: Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">): string | null {
  if (!e.code || MODIFIER_CODES.has(e.code)) return null;
  return comboString({ ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey, code: e.code });
}

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** «Ctrl+Shift+M», «F8», «Alt+Ё / `»; Meta — «⌘» на Mac и «Win» на остальных. */
export function comboLabel(value: string | null | undefined, mac = isMac()): string {
  const combo = value ? parseCombo(value) : null;
  if (!combo) return "не назначено";
  return [combo.ctrl && "Ctrl", combo.alt && (mac ? "Option" : "Alt"), combo.shift && "Shift", combo.meta && (mac ? "⌘" : "Win"),
    keyLabel(combo.code)].filter(Boolean).join("+");
}

/** Клавиши, которые ничего не печатают: такие можно назначать и без Ctrl/Alt. */
const SILENT = /^(F([1-9]|1[0-9]|2[0-4])|Pause|ScrollLock|PrintScreen|Insert|Media[A-Za-z]+|AudioVolume(Mute|Up|Down))$/;

/**
 * Сочетание печатает или правит текст (буква, цифра, пробел, Enter, стрелки — без Ctrl/Alt/⌘):
 * пока человек пишет, оно не срабатывает, а в других программах его не перехватываем — иначе
 * эту клавишу там было бы не нажать.
 */
export function typesText(value: string): boolean {
  const combo = parseCombo(value);
  return !!combo && !combo.ctrl && !combo.alt && !combo.meta && !SILENT.test(combo.code);
}

const ACCELERATOR_KEYS: Record<string, string> = {
  Space: "Space", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Insert: "Insert", Enter: "Return",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Home: "Home", End: "End",
  PageUp: "PageUp", PageDown: "PageDown", PrintScreen: "PrintScreen", ScrollLock: "Scrolllock",
  Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Semicolon: ";", Quote: "'",
  Comma: ",", Period: ".", Slash: "/", Backquote: "`",
  NumpadAdd: "numadd", NumpadSubtract: "numsub", NumpadMultiply: "nummult", NumpadDivide: "numdiv", NumpadDecimal: "numdec",
  MediaPlayPause: "MediaPlayPause", MediaTrackNext: "MediaNextTrack", MediaTrackPrevious: "MediaPreviousTrack",
  MediaStop: "MediaStop", AudioVolumeMute: "VolumeMute", AudioVolumeUp: "VolumeUp", AudioVolumeDown: "VolumeDown",
};

/**
 * Сочетание для приложения для компьютера (Electron accelerator: «Control+Shift+M», «F8»).
 * null — в других программах его не ловим: печатает текст или Electron такую клавишу не знает.
 */
export function accelerator(value: string | null | undefined): string | null {
  const combo = value ? parseCombo(value) : null;
  if (!combo || typesText(value!)) return null;
  const { code } = combo;
  const key = /^Key[A-Z]$/.test(code) ? code.slice(3)
    : /^Digit[0-9]$/.test(code) ? code.slice(5)
    : /^F([1-9]|1[0-9]|2[0-4])$/.test(code) ? code
    : /^Numpad[0-9]$/.test(code) ? `num${code.slice(6)}`
    : ACCELERATOR_KEYS[code];
  if (!key) return null;
  return [combo.ctrl && "Control", combo.alt && "Alt", combo.shift && "Shift", combo.meta && "Super", key].filter(Boolean).join("+");
}

/** Нажатие совпадает с сочетанием (лишние модификаторы — уже другое сочетание). */
export function matchesCombo(e: Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">, value: string | null | undefined): boolean {
  return !!value && comboOf(e) === value;
}

/** Нажали сочетание микрофона или звука собеседников. Пока печатают, «печатные» клавиши не перехватываем. */
export function hotkey(e: KeyboardEvent, prefs: VoiceKeyPrefs): HotkeyAction | null {
  if (e.repeat) return null;
  for (const action of ["mic", "deafen"] as const) {
    const value = actionKey(prefs, action);
    if (!matchesCombo(e, value)) continue;
    if (typesText(value!) && isTyping(e.target)) return null;
    return action;
  }
  return null;
}
