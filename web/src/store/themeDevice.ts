/**
 * Тема — своя на каждом устройстве: на компьютере можно светлую, на телефоне тёмную.
 * Здесь режим и темы веток этого устройства (для вошедшего пользователя). Аккаунт хранит
 * последний выбор — с него начинает новое устройство (или после переустановки), дальше
 * устройство живёт своим и чужие выборы его не трогают.
 */
import { create } from "zustand";
import { prefsOf, type ThemePrefs } from "../styles/themes";

const KEY = "quazar-theme-device";

interface DeviceTheme {
  /** Чей выбор: на устройство может зайти другой человек — тогда начнём с его аккаунта. */
  user: string | null;
  prefs: ThemePrefs | null;
  set: (user: string, prefs: ThemePrefs) => void;
}

function read(): { user: string; prefs: ThemePrefs } | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { user?: unknown; theme_mode?: unknown; theme_light?: unknown; theme_dark?: unknown };
    return typeof saved.user === "string" ? { user: saved.user, prefs: prefsOf(saved) } : null;
  } catch {
    return null;
  }
}

const initial = read();

export const useDeviceThemeStore = create<DeviceTheme>((set) => ({
  user: initial?.user ?? null,
  prefs: initial?.prefs ?? null,
  set: (user, prefs) => {
    set({ user, prefs });
    try {
      localStorage.setItem(
        KEY,
        JSON.stringify({ user, theme_mode: prefs.mode, theme_light: prefs.light, theme_dark: prefs.dark }),
      );
    } catch {
      // Приватный режим — до перезапуска помним в памяти, потом начнём с аккаунта.
    }
  },
}));

/** Выбор этого устройства для пользователя; null — здесь он ещё не выбирал. */
export function devicePrefsOf(state: Pick<DeviceTheme, "user" | "prefs">, userId: string): ThemePrefs | null {
  return state.user === userId ? state.prefs : null;
}

/**
 * Тема этого устройства. Впервые здесь (или первый запуск после перехода на темы устройства) —
 * берём то, что сейчас в аккаунте, и сразу запоминаем: смена темы на другом устройстве сюда уже
 * не доедет.
 */
export function deviceThemePrefs(user: { id: string } & Parameters<typeof prefsOf>[0]): ThemePrefs {
  const store = useDeviceThemeStore.getState();
  const own = devicePrefsOf(store, user.id);
  if (own) return own;
  const seeded = prefsOf(user);
  store.set(user.id, seeded);
  return seeded;
}

export function setDeviceThemePrefs(userId: string, patch: Partial<ThemePrefs>): ThemePrefs {
  const store = useDeviceThemeStore.getState();
  const base = devicePrefsOf(store, userId) ?? { mode: "system" as const, light: null, dark: null };
  const next = { ...base, ...patch };
  store.set(userId, next);
  return next;
}
