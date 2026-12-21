/**
 * Какая тема сейчас на экране: режим и темы веток из профиля (до входа — с прошлого запуска),
 * а в режиме «Как в системе» — ещё и оформление системы, которое может смениться на ходу.
 * Выбор свой на каждом устройстве (store/themeDevice.ts). Случайную тему ветки, где ещё
 * не выбирали, сразу запоминаем на устройстве (и в аккаунте — с неё начнёт новое устройство).
 */
import { usersApi } from "../api/users";
import { useAuthStore } from "../store/auth";
import { deviceThemePrefs, setDeviceThemePrefs, useDeviceThemeStore } from "../store/themeDevice";
import {
  activeBranch,
  applyTheme,
  cachedPrefs,
  cachedTheme,
  cachePrefs,
  systemBranch,
  themeForBranch,
  watchSystemBranch,
  type ThemeBranch,
  type ThemeId,
} from "./themes";

let shown: ThemeId | null = null;
let saving: string | null = null;
/** Примерка темы Quazar Premium в настройках: показываем, но не сохраняем. */
let preview: ThemeId | null = null;

export function setThemePreview(id: ThemeId | null): void {
  if (preview === id) return;
  preview = id;
  refreshTheme();
}

export function themePreview(): ThemeId | null {
  return preview;
}

export function refreshTheme(): void {
  const user = useAuthStore.getState().user;
  if (preview) {
    show(preview);
    return;
  }
  const prefs = user?.theme ? deviceThemePrefs(user) : cachedPrefs();
  if (!prefs) {
    // Первый запуск до входа: то, что показывали в прошлый раз (или «Квазар»).
    show(cachedTheme());
    return;
  }
  const branch = activeBranch(prefs.mode, systemBranch());
  if (!user?.theme) {
    // До входа случайную не выбираем — её некуда сохранить; первая тема ветки.
    show(themeForBranch(prefs, branch, () => 0).id);
    return;
  }
  cachePrefs(prefs);
  const { id, picked } = themeForBranch(prefs, branch, Math.random, !!user.premium?.active);
  show(id);
  if (picked) rememberPick(user.id, branch, id);
}

function show(id: ThemeId): void {
  if (id === shown) return;
  shown = id;
  applyTheme(id);
}

/** Случайную тему ветки запоминаем, чтобы при следующем переключении была она же. */
function rememberPick(userId: string, branch: ThemeBranch, id: ThemeId): void {
  setDeviceThemePrefs(userId, { [branch]: id });
  const key = `${branch}:${id}`;
  if (saving === key) return;
  saving = key;
  const field = branch === "light" ? "theme_light" : "theme_dark";
  const auth = useAuthStore.getState();
  if (auth.user) auth.setUser({ ...auth.user, [field]: id, theme: id });
  usersApi
    .updateMe({ [field]: id, theme: id })
    .catch(() => {
      // Не сохранилось в аккаунте (нет сети) — на устройстве тема уже запомнена.
    })
    .finally(() => {
      if (saving === key) saving = null;
    });
}

/** Тема до первой отрисовки, потом — следим за профилем и за оформлением системы. */
export function startThemeSync(win: Window = window): void {
  refreshTheme();
  let lastUser = useAuthStore.getState().user;
  useAuthStore.subscribe((st) => {
    if (st.user === lastUser) return;
    lastUser = st.user;
    refreshTheme();
  });
  // Тему выбрали в настройках этого устройства.
  useDeviceThemeStore.subscribe(() => refreshTheme());
  watchSystemBranch(() => refreshTheme(), win);
}
