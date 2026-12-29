/**
 * Темы оформления делятся на две ветки — светлую и тёмную. Режим (светлая / тёмная / как в
 * системе) и последняя тема в каждой ветке хранятся в аккаунте (users.theme_*), поэтому на всех
 * устройствах одинаково (user_updated). В ветке, где тему ещё не выбирали, берётся случайная —
 * один раз, дальше она запоминается. Цвета — styles/theme.css («Квазар») и styles/themes.css.
 * Последние настройки запоминаются на устройстве, чтобы до ответа сервера не мелькал «Квазар».
 * Новая тема: сюда, в themes.css и в ветку в backend/app/schemas/user.py.
 */

export type ThemeId =
  | "quazar"
  | "dark_matter"
  | "nebula"
  | "mars"
  | "black_hole"
  | "pulsar"
  | "venus"
  | "ice_comet"
  | "solar_wind"
  | "aurora";
export type ThemeBranch = "light" | "dark";
/** light/dark — всегда эта ветка; system — как оформление системы на устройстве. */
export type ThemeMode = ThemeBranch | "system";

export interface ThemeInfo {
  id: ThemeId;
  branch: ThemeBranch;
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
    branch: "dark",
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
    branch: "dark",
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
    id: "nebula",
    branch: "dark",
    name: "Туманность",
    hint: "Глубокий синий с бирюзой",
    preview: {
      background: "radial-gradient(circle at 80% 10%, #5a2a55 0%, #0b2533 50%, #040d13 100%)",
      incoming: "rgba(16, 40, 54, 0.9)",
      outgoing: "linear-gradient(135deg, #1e8fc4 0%, #1aa7b8 55%, #23b59c 100%)",
      text: "#e6f4f7",
      ownText: "#fff",
    },
    chrome: "#06141c",
  },
  {
    id: "mars",
    branch: "dark",
    name: "Марс",
    hint: "Графит и медь",
    preview: {
      background: "radial-gradient(circle at 85% 10%, #4a2a1a 0%, #1b1817 55%, #100e0e 100%)",
      incoming: "rgba(40, 36, 34, 0.92)",
      outgoing: "linear-gradient(135deg, #d47440 0%, #b4582a 55%, #91431d 100%)",
      text: "#ece4df",
      ownText: "#fff",
    },
    chrome: "#141212",
  },
  {
    id: "black_hole",
    branch: "dark",
    name: "Чёрная дыра (OLED)",
    hint: "Чистый чёрный — бережёт батарею",
    preview: {
      background: "#000",
      incoming: "#141416",
      outgoing: "#242230",
      text: "#e8e8ec",
      ownText: "#fff",
    },
    chrome: "#000000",
  },
  {
    id: "pulsar",
    branch: "light",
    name: "Пульсар",
    hint: "Светлая с лавандой",
    preview: {
      background: "radial-gradient(circle at 20% 10%, #e9d5ff 0%, #f5f1fd 55%, #efebf8 100%)",
      incoming: "#ffffff",
      outgoing: "linear-gradient(135deg, #f1e8ff 0%, #e3d3ff 100%)",
      text: "#1f1834",
      ownText: "#1f1834",
    },
    chrome: "#f4f2fa",
  },
  {
    id: "venus",
    branch: "light",
    name: "Венера",
    hint: "Тёплая персиковая с кораллом",
    preview: {
      background: "radial-gradient(circle at 20% 10%, #ffc9ad 0%, #fff4ec 55%, #fbece2 100%)",
      incoming: "#ffffff",
      outgoing: "linear-gradient(135deg, #ffe9dc 0%, #ffd6c2 100%)",
      text: "#2d1a13",
      ownText: "#1f100a",
    },
    chrome: "#fdf4ee",
  },
  {
    id: "ice_comet",
    branch: "light",
    name: "Ледяная комета",
    hint: "Холодная бело-голубая",
    preview: {
      background: "radial-gradient(circle at 20% 10%, #cfe3fd 0%, #f6f9fc 55%, #ebf1f7 100%)",
      incoming: "#ffffff",
      outgoing: "linear-gradient(135deg, #e6f1fd 0%, #d4e6fa 100%)",
      text: "#122033",
      ownText: "#0a1524",
    },
    chrome: "#f2f6fa",
  },
  {
    id: "solar_wind",
    branch: "light",
    name: "Солнечный ветер",
    hint: "Кремовая с золотым — мягкая для глаз",
    preview: {
      background: "radial-gradient(circle at 20% 10%, #f3dcae 0%, #fbf7ef 55%, #f3ece0 100%)",
      incoming: "#ffffff",
      outgoing: "linear-gradient(135deg, #f8eedb 0%, #f0e0bf 100%)",
      text: "#2a2216",
      ownText: "#1c160c",
    },
    chrome: "#f8f4ec",
  },
  {
    id: "aurora",
    branch: "light",
    name: "Аврора",
    hint: "Мятная с бирюзой, как полярное сияние",
    preview: {
      background: "radial-gradient(circle at 20% 10%, #b9f0db 0%, #f3fbf8 55%, #e6f5f0 100%)",
      incoming: "#ffffff",
      outgoing: "linear-gradient(135deg, #ddf7ef 0%, #c6efe4 100%)",
      text: "#10261f",
      ownText: "#081813",
    },
    chrome: "#eff9f6",
  },
];

export const DEFAULT_THEME: ThemeId = "quazar";

/**
 * Темы без Quazar Premium (backend/app/core/premium.py: FREE_THEMES). Остальные можно примерить,
 * а включить — с Premium. Без Premium сервер присылает вместо них «Квазар» или «Пульсар».
 */
export const FREE_THEMES: ReadonlySet<ThemeId> = new Set<ThemeId>(["quazar", "dark_matter", "pulsar", "aurora"]);
export const BRANCH_DEFAULT: Record<ThemeBranch, ThemeId> = { dark: "quazar", light: "pulsar" };

export function isPremiumTheme(id: ThemeId): boolean {
  return !FREE_THEMES.has(id);
}
const CACHE_KEY = "quazar-theme";
const PREFS_KEY = "quazar-theme-prefs";

export const BRANCHES: { id: ThemeBranch; name: string; label: string }[] = [
  { id: "light", name: "Светлая", label: "Светлые темы" },
  { id: "dark", name: "Тёмная", label: "Тёмные темы" },
];

export function themesOf(branch: ThemeBranch): ThemeInfo[] {
  return THEMES.filter((t) => t.branch === branch);
}

/** Режим и последняя тема в каждой ветке (null — в ветке ещё ничего не выбирали). */
export interface ThemePrefs {
  mode: ThemeMode;
  light: ThemeId | null;
  dark: ThemeId | null;
}

function branchTheme(value: unknown, branch: ThemeBranch): ThemeId | null {
  return THEMES.some((t) => t.id === value && t.branch === branch) ? (value as ThemeId) : null;
}

function parseMode(value: unknown): ThemeMode | null {
  return value === "light" || value === "dark" || value === "system" ? value : null;
}

/**
 * Настройки темы из профиля. Сервер до появления веток присылает только theme — тогда режим
 * постоянный, по ветке этой темы, чтобы ничего не поменялось.
 */
export function prefsOf(user: { theme?: unknown; theme_mode?: unknown; theme_light?: unknown; theme_dark?: unknown }): ThemePrefs {
  const mode = parseMode(user.theme_mode);
  if (mode) {
    return { mode, light: branchTheme(user.theme_light, "light"), dark: branchTheme(user.theme_dark, "dark") };
  }
  const theme = themeInfo(parseTheme(user.theme));
  return { mode: theme.branch, light: branchTheme(theme.id, "light"), dark: branchTheme(theme.id, "dark") };
}

/** Светлое ли сейчас оформление системы. Не узнать — считаем тёмным, как привычный «Квазар». */
export function systemBranch(win: Window = window): ThemeBranch {
  try {
    return win.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
  } catch {
    return "dark";
  }
}

/** Оформление системы — и следить, если сменится (день/ночь на телефоне). */
export function watchSystemBranch(onChange: (branch: ThemeBranch) => void, win: Window = window): () => void {
  try {
    const query = win.matchMedia?.("(prefers-color-scheme: light)");
    if (!query?.addEventListener) return () => {};
    const listener = () => onChange(systemBranch(win));
    query.addEventListener("change", listener);
    return () => query.removeEventListener("change", listener);
  } catch {
    // Старый WebView без matchMedia — «Как в системе» будет тёмной.
    return () => {};
  }
}

export function activeBranch(mode: ThemeMode, system: ThemeBranch): ThemeBranch {
  return mode === "system" ? system : mode;
}

/**
 * Тема ветки: последняя выбранная, а если в ветке ещё не выбирали — случайная (picked: её надо
 * запомнить в аккаунте, чтобы она не менялась при каждом переключении).
 */
export function themeForBranch(
  prefs: ThemePrefs,
  branch: ThemeBranch,
  random: () => number = Math.random,
  premium = true,
): { id: ThemeId; picked: boolean } {
  const saved = prefs[branch];
  if (saved) return { id: saved, picked: false };
  // Без Quazar Premium случайная — только из бесплатных.
  const options = themesOf(branch).filter((t) => premium || !isPremiumTheme(t.id));
  const index = Math.min(options.length - 1, Math.floor(random() * options.length));
  return { id: options[index].id, picked: true };
}

/** Настройки темы с прошлого запуска на этом устройстве. */
export function cachedPrefs(): ThemePrefs | null {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? prefsOf(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function cachePrefs(prefs: ThemePrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ theme_mode: prefs.mode, theme_light: prefs.light, theme_dark: prefs.dark }));
  } catch {
    // Приватный режим — при следующем запуске настройки придут с сервера.
  }
}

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

/** Включить тему: data-theme (и data-qz-branch у светлых) на <html>, цвет панели браузера, запомнить на устройстве
 *  (remember: false — только показать: тема гостя не должна менять тему хозяина этого браузера). */
export function applyTheme(id: ThemeId, doc: Document = document, remember = true): void {
  const root = doc.documentElement;
  if (id === DEFAULT_THEME) root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", id);
  // Общие для светлых тем правила (themes.css): тёмный звонок/просмотр, светлые календари.
  if (themeInfo(id).branch === "light") root.setAttribute("data-qz-branch", "light");
  else root.removeAttribute("data-qz-branch");
  for (const meta of doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.content = themeInfo(id).chrome;
  }
  if (!remember) return;
  try {
    localStorage.setItem(CACHE_KEY, id);
  } catch {
    // Приватный режим — при следующем запуске тема придёт с сервера.
  }
}
