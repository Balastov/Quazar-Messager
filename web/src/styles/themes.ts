/**
 * Темы оформления — одна на аккаунт (users.theme), переключаются на всех устройствах сразу
 * (user_updated). Цвета — styles/theme.css («Квазар») и styles/themes.css (остальные).
 * Последняя тема запоминается на устройстве, чтобы до ответа сервера не мелькал «Квазар».
 */

export type ThemeId = "quazar" | "dark_matter" | "pulsar";

export interface ThemeInfo {
  id: ThemeId;
  name: string;
  hint: string;
  /** Для превью в настройках: фон, входящий и свой пузырь, текст. */
  preview: { background: string; incoming: string; outgoing: string; text: string; ownText: string };
  /** Цвет панели браузера и системной строки (meta theme-color). */
  chrome: string;
}

export const THEMES: ThemeInfo[] = [
  {
    id: "quazar",
    name: "Квазар",
    hint: "Яркий космос — как всегда",
    preview: {
      background: "radial-gradient(circle at 30% 20%, #5b2a9c 0%, #1a0f33 55%, #07060f 100%)",
      incoming: "rgba(40, 34, 62, 0.95)",
      outgoing: "linear-gradient(135deg, #9d4edd 0%, #7b2cbf 55%, #5a189a 100%)",
      text: "#f4f1ff",
      ownText: "#fff",
    },
    chrome: "#07060f",
  },
  {
    id: "dark_matter",
    name: "Тёмная материя",
    hint: "Спокойная тёмная — для работы весь день",
    preview: {
      background: "linear-gradient(160deg, #1d2230 0%, #13161d 60%, #0e1015 100%)",
      incoming: "#242834",
      outgoing: "linear-gradient(135deg, #5d6cb6 0%, #4d5ba1 100%)",
      text: "#d6d9e1",
      ownText: "#fff",
    },
    chrome: "#101218",
  },
  {
    id: "pulsar",
    name: "Пульсар",
    hint: "Светлая",
    preview: {
      background: "radial-gradient(circle at 20% 10%, #e9d5ff 0%, #f5f1fd 55%, #efebf8 100%)",
      incoming: "#ffffff",
      outgoing: "linear-gradient(135deg, #9d4edd 0%, #7b2cbf 55%, #5a189a 100%)",
      text: "#1f1834",
      ownText: "#fff",
    },
    chrome: "#f4f2fa",
  },
];

export const DEFAULT_THEME: ThemeId = "quazar";
const CACHE_KEY = "quazar-theme";

export function parseTheme(value: unknown): ThemeId {
  return THEMES.some((t) => t.id === value) ? (value as ThemeId) : DEFAULT_THEME;
}

export function themeInfo(id: ThemeId): ThemeInfo {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

/** Тема с прошлого запуска на этом устройстве. */
export function cachedTheme(): ThemeId {
  try {
    return parseTheme(localStorage.getItem(CACHE_KEY));
  } catch {
    return DEFAULT_THEME;
  }
}

/** Включить тему: data-theme на <html>, цвет панели браузера, запомнить на устройстве. */
export function applyTheme(id: ThemeId, doc: Document = document): void {
  const root = doc.documentElement;
  if (id === DEFAULT_THEME) root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", id);
  for (const meta of doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.content = themeInfo(id).chrome;
  }
  try {
    localStorage.setItem(CACHE_KEY, id);
  } catch {
    // Приватный режим — при следующем запуске тема придёт с сервера.
  }
}
