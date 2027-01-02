/**
 * Ссылки на Quazar, которыми делятся: приглашение в Звезду, гостевая ссылка в комнату, QR подключения
 * устройства и ссылки из уведомлений (/?star=…). Открыли такую ссылку в браузере, а на устройстве есть
 * приложение — предлагаем открыть её там (как Zoom), выбор можно запомнить.
 *
 * Десктоп получает ссылку как quazar-desktop://app/open?to=<путь> (desktop/src/policy.cjs, openLinkTarget),
 * Android — как обычную https-ссылку (App Links, android/native/.../AndroidManifest.xml).
 */
import { detectDownloadOS, type BrowserPlatform } from "./desktopDownloads";

/** Те же правила, что у десктопа (openLinkTarget): только эти адреса приложение открывает по ссылке. */
const LINK_PATH = /^\/(?:invite\/[A-Za-z0-9_-]{1,64}\/?|guest\/[A-Za-z0-9_-]{1,64}\/?|connect)?$/;
const ROOT_LINK_KEYS = ["star", "door", "inbox", "call"];
export const APP_MISSING_PARAM = "qz_app";
export const ANDROID_PACKAGE = "ru.quazarmsg.app";

/** Путь ссылки, которую стоит предложить открыть в приложении, или null. */
export function appLinkPath(loc: { pathname: string; search: string; hash: string }): string | null {
  if (!LINK_PATH.test(loc.pathname)) return null;
  const params = new URLSearchParams(loc.search);
  params.delete(APP_MISSING_PARAM);
  const search = params.toString() ? `?${params}` : "";
  if (loc.pathname === "/" && !ROOT_LINK_KEYS.some(key => params.has(key))) return null;
  if (loc.pathname === "/connect" && loc.hash.length < 2) return null;
  return loc.pathname + search + loc.hash;
}

/** Android вернул на сайт по browser_fallback_url: приложения нет или оно старое. */
export function appMissing(search: string): boolean {
  return new URLSearchParams(search).get(APP_MISSING_PARAM) === "missing";
}

/** Проверка пути, пришедшего от приложения (десктоп, Android): только наши адреса, без чужого сайта. */
export function safeLinkPath(to: unknown): string | null {
  if (typeof to !== "string" || to.length > 4096 || !to.startsWith("/") || to.startsWith("//") || to.includes("\\")) return null;
  try {
    const url = new URL(to, "https://link.invalid");
    if (url.origin !== "https://link.invalid") return null;
    return appLinkPath(url);
  } catch { return null; }
}

/** Куда можно открыть ссылку из этого браузера: приложение для ПК, для Android или некуда. */
export type LinkApp = "desktop" | "android";
export function linkApp(browser: BrowserPlatform): LinkApp | null {
  const os = detectDownloadOS(browser);
  return os === "windows" || os === "mac" ? "desktop" : os === "android" ? "android" : null;
}

export function desktopLinkUrl(path: string): string {
  return `quazar-desktop://app/open?to=${encodeURIComponent(path)}`;
}

/**
 * Chrome на Android открывает приложение по intent:-ссылке. Нет приложения (или оно старое, без ссылок) —
 * браузер вернётся на ту же страницу с ?qz_app=missing, и мы предложим скачать его.
 */
export function androidLinkUrl(origin: string, path: string): string | null {
  const url = new URL(path, origin);
  // Приложение для Android (native/android) открывает приглашения. Гостевые ссылки, подключение устройства и ссылки из
  // уведомлений остаются на сайте. Страница «Путеводной» (/visit/) не спрашивает: ученику приложение не нужно.
  if (!url.pathname.startsWith("/invite/") || url.hash) return null;
  const fallback = new URL(url.href);
  fallback.searchParams.set(APP_MISSING_PARAM, "missing");
  return `intent://${url.host}${url.pathname}${url.search}${url.hash}#Intent;scheme=https;package=${ANDROID_PACKAGE};` +
    `S.browser_fallback_url=${encodeURIComponent(fallback.href)};end`;
}

/** Запомненный выбор: открывать ссылки в приложении, в браузере или спрашивать. */
export type LinkChoice = "ask" | "app" | "browser";
export const LINK_CHOICE_KEY = "quazar.open-links.v1";
export function readLinkChoice(): LinkChoice {
  try {
    const value = localStorage.getItem(LINK_CHOICE_KEY);
    return value === "app" || value === "browser" ? value : "ask";
  } catch { return "ask"; }
}
export function saveLinkChoice(choice: LinkChoice): void {
  try {
    if (choice === "ask") localStorage.removeItem(LINK_CHOICE_KEY);
    else localStorage.setItem(LINK_CHOICE_KEY, choice);
  } catch { /* Без хранилища просто спросим в следующий раз. */ }
}
