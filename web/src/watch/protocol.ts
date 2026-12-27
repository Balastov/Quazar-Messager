/** Разговор Quazar со страницей /watch.html (web/watch.html): сайт и приложение для компьютера — через
 * postMessage, Quazar Next — через WebView (native/…/WatchPlayer.kt). */
import type { Provider } from "./players";
import type { Status, Target, UserAction } from "./sync";

export interface ToPlayer { quazar: "watch"; target: Target; can: boolean; volume: number; muted: boolean }
export type FromPlayer = { quazar: "watch" } & (
  | { type: "hello" }
  | ({ type: "status" } & Status)
  | ({ type: "user" } & UserAction)
  | { type: "ended" }
);

export const WATCH_PAGE = "/watch.html";
export function watchUrl(origin: string, provider: Provider, ref: string): string {
  return `${origin}${WATCH_PAGE}#${provider}/${encodeURIComponent(ref)}`;
}
export function readWatchHash(hash: string): { provider: Provider; ref: string } | null {
  const found = /^#(youtube|rutube|vk|vimeo|file)\/(.+)$/.exec(hash);
  if (!found) return null;
  try { return { provider: found[1] as Provider, ref: decodeURIComponent(found[2]) }; } catch { return null; }
}
export function isFromPlayer(value: unknown): value is FromPlayer {
  return !!value && typeof value === "object" && (value as FromPlayer).quazar === "watch" && typeof (value as FromPlayer).type === "string";
}
