import { desktopFeedVersion } from "./desktopReleases";

/** android — телефон или планшет на Android (для него есть APK), mobile — остальные (iPhone, iPad…). */
export type DownloadOS = "windows" | "mac" | "android" | "mobile" | "other";
export interface BrowserPlatform {
  userAgent: string; platform?: string; maxTouchPoints?: number;
  userAgentData?: { platform?: string; mobile?: boolean };
}

// Ссылки на скачивание берём с сервера: /desktop-updates/ — те же файлы, что раздаёт автообновление
// (их кладёт туда desktop-release.yml при публикации тега desktop-v<ver>-pilot.N). Поэтому после
// публикации сборок сайт сам показывает новую версию, отдельная выкладка не нужна.
// Ниже — запасные ссылки на случай, если сервер обновлений не ответил. Обновлять их при каждом
// выпуске НЕ нужно: старый выпуск на GitHub остаётся рабочим.
export const DESKTOP_RELEASE = { version: "3.2.0", tag: "desktop-v3.2.0-pilot.1" };
const RELEASE_BASE = `https://github.com/Balastov/Quazar-Messager/releases/download/${DESKTOP_RELEASE.tag}`;
// Сборка для Android; null — ещё не выпускали (сайт пишет «почти готово»). Своя версия, не как у
// DESKTOP_RELEASE: APK выпускают только когда меняется само приложение (интерфейс оно берёт с сайта).
// 3.2.0 — экран «Нет связи», если сервер недоступен; 2.21.0 — ответ из уведомления, Direct Share, ключи доступа; 2.19.0 — ссылки на Quazar открываются в приложении; 2.17.0 — значки с коротким лучом; 2.16.0 — значки «Q-jet»; 2.14.0 — «Назад» и новый значок; 2.13.0 — Quazar в меню «Поделиться» (2.6.0 — звонки на весь экран; 2.3.0 Google Play Защита заблокировала, её пропустили).
export const ANDROID_RELEASE: { version: string } | null = { version: "3.2.0" };
export function androidApkUrl(release: { version: string }): string {
  return `https://quazar-msg.ru/desktop-updates/android/Quazar-${release.version}-android.apk`;
}
// «Quazar Next» — новое нативное приложение (native/android). Пока его предлагаем только владельцам ресурса.
// Адрес постоянный: файл заменяет .github/workflows/native.yml при каждой сборке из main.
export const ANDROID_NEXT_URL = "https://github.com/Balastov/Quazar-Messager/releases/download/quazar-next/Quazar-Next.apk";
export interface Installer { name: string; url: string }
export interface DesktopInstallers { windows: Installer; macArm: Installer; macIntel: Installer }
const INSTALLER_NAMES = { windows: "Windows x64", macArm: "Mac с чипом Apple (M1 и новее)", macIntel: "Mac с процессором Intel" };
export const DESKTOP_INSTALLERS: DesktopInstallers = {
  windows: { name: INSTALLER_NAMES.windows, url: `${RELEASE_BASE}/Quazar-${DESKTOP_RELEASE.version}-win-x64.exe` },
  macArm: { name: INSTALLER_NAMES.macArm, url: `${RELEASE_BASE}/Quazar-${DESKTOP_RELEASE.version}-mac-arm64.dmg` },
  macIntel: { name: INSTALLER_NAMES.macIntel, url: `${RELEASE_BASE}/Quazar-${DESKTOP_RELEASE.version}-mac-x64.dmg` },
};

export interface Downloads { installers: DesktopInstallers; android: { version: string } | null }
export const BUILT_IN_DOWNLOADS: Downloads = { installers: DESKTOP_INSTALLERS, android: ANDROID_RELEASE };

const VERSION = /^\d+\.\d+\.\d+$/;
/** Версия из latest.json для Android. Ссылку на APK строим сами по своему адресу, из файла её не берём. */
export function androidFeedVersion(feed: unknown): string | null {
  const version = (feed as { version?: unknown } | null)?.version;
  return typeof version === "string" && VERSION.test(version) ? version : null;
}

/**
 * Что сейчас опубликовано на сервере обновлений. Канал, который не ответил или прислал что-то не то,
 * остаётся со встроенной ссылкой. Mac — только когда оба процессора выпущены с одной версией.
 */
export async function publishedDownloads(signal: AbortSignal, fallback: Downloads = BUILT_IN_DOWNLOADS): Promise<Downloads> {
  const get = async (path: string) => {
    const response = await fetch(path, { signal, cache: "no-store", credentials: "omit" });
    if (!response.ok) throw new Error(`Update feed unavailable: ${path}`);
    return response.text();
  };
  const [win, arm, intel, android] = await Promise.allSettled([
    get("/desktop-updates/win-x64/latest.yml"), get("/desktop-updates/mac-arm64/latest-mac.yml"),
    get("/desktop-updates/mac-x64/latest-mac.yml"), get("/desktop-updates/android/latest.json"),
  ]);
  const yml = (result: PromiseSettledResult<string>) => result.status === "fulfilled" ? desktopFeedVersion(result.value) : null;
  const installer = (key: keyof DesktopInstallers, channel: string, version: string): Installer =>
    ({ name: INSTALLER_NAMES[key], url: `/desktop-updates/${channel}/Quazar-${version}-${channel}.${channel === "win-x64" ? "exe" : "dmg"}` });
  const installers = { ...fallback.installers };
  const windows = yml(win);
  if (windows) installers.windows = installer("windows", "win-x64", windows);
  const mac = yml(arm);
  if (mac && mac === yml(intel)) { installers.macArm = installer("macArm", "mac-arm64", mac); installers.macIntel = installer("macIntel", "mac-x64", mac); }
  let apk = fallback.android;
  if (android.status === "fulfilled") {
    try { const version = androidFeedVersion(JSON.parse(android.value)); if (version) apk = { version }; } catch { /* Остаётся встроенная. */ }
  }
  return { installers, android: apk };
}

export function detectDownloadOS(browser: BrowserPlatform): DownloadOS {
  const ua = browser.userAgent;
  const platform = browser.userAgentData?.platform || browser.platform || "";
  if (/Android/i.test(platform) || /Android/i.test(ua)) return "android";
  if (browser.userAgentData?.mobile || /iOS|iPhone|iPad|iPod/i.test(platform) ||
      /Android|iPhone|iPad|iPod|Windows Phone|Tablet|Kindle|Silk|PlayBook|BlackBerry|webOS/i.test(ua) ||
      (/Mac/i.test(platform) && (browser.maxTouchPoints ?? 0) > 1)) return "mobile";
  if (/Windows|^Win/i.test(platform) || /Windows NT/i.test(ua)) return "windows";
  if (/Mac/i.test(platform) || /Macintosh/i.test(ua)) return "mac";
  return "other";
}

export const DOWNLOAD_PROMPT_KEY = "quazar.desktop-download-prompt.v1";
export const DOWNLOAD_OFFER_DELAY = 20_000;

// Предложение приложения для Android на сайте и в PWA: при открытии, «Не сейчас» — снова не раньше чем через 48 часов.
export const ANDROID_PROMPT_KEY = "quazar.android-download-prompt.v1";
/** Отказ от обычного приложения не относится к новому: владельцев спрашиваем о нём отдельно. */
export const ANDROID_NEXT_PROMPT_KEY = "quazar.android-next-prompt.v1";
export const ANDROID_OFFER_DELAY = 8_000;
export const ANDROID_REMIND_MS = 48 * 60 * 60_000;
export type AndroidAnswer = "download" | "later";
/** «Скачать» или галочка «Больше не показывать» — больше не предлагаем; «Не сейчас» — через 48 часов. */
export function androidPreference(answer: AndroidAnswer, never: boolean, now = Date.now()): DownloadPreference {
  return { never: never || answer === "download", nextAt: now + ANDROID_REMIND_MS };
}
const DAY = 24 * 60 * 60_000;
export interface DownloadPreference { never: boolean; nextAt: number }
export type DownloadAnswer = "yes" | "later" | "no";
export function downloadPreference(answer: DownloadAnswer, never: boolean, now = Date.now()): DownloadPreference {
  return { never: never || answer === "yes", nextAt: now + (answer === "later" ? 7 : 30) * DAY };
}
export function parseDownloadPreference(value: string | null): DownloadPreference | null {
  try {
    const result = JSON.parse(value ?? "null");
    return result && typeof result.never === "boolean" && Number.isFinite(result.nextAt) && result.nextAt >= 0
      ? { never: result.never, nextAt: result.nextAt } : null;
  } catch { return null; }
}
