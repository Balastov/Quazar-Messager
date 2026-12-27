import { androidApkUrl, androidFeedVersion, detectDownloadOS, type BrowserPlatform } from "./desktopDownloads";

/**
 * Адреса из QR-кодов «Quazar на телефон». В коде — не сам файл, а постоянная страница сайта: номер версии
 * есть в имени APK, а старые файлы сервер удаляет. Поэтому код можно и напечатать — он не устареет, даже
 * если сменится приложение или появится App Store. Всегда основной сайт, даже из приложения для компьютера.
 */
export type PhoneOS = "android" | "iphone";
export const PHONE_APP_URLS: Record<PhoneOS, string> = {
  android: "https://quazar-msg.ru/get/android",
  iphone: "https://quazar-msg.ru/get/iphone",
};

/** Какую страницу показать: из адреса, а по короткой ссылке /get — по самому телефону. */
export function phonePage(param: string | undefined, browser: BrowserPlatform): PhoneOS {
  if (param === "android" || param === "iphone") return param;
  return detectDownloadOS(browser) === "mobile" ? "iphone" : "android";
}

/** Ссылка на APK, который сейчас опубликован. Запасной версии нет: её файла на сервере может уже не быть. */
export async function currentApk(signal: AbortSignal): Promise<{ version: string; url: string }> {
  const response = await fetch("/desktop-updates/android/latest.json", { signal, cache: "no-store", credentials: "omit" });
  const version = response.ok ? androidFeedVersion(await response.json()) : null;
  if (!version) throw new Error("Android update feed unavailable");
  return { version, url: androidApkUrl({ version }) };
}
