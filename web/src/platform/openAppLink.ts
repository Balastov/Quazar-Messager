/**
 * Ссылка на Quazar пришла в уже открытое приложение (десктоп — по quazar-desktop://app/open, Android —
 * по App Links). Открываем её на месте, без перезагрузки: идущий звонок или комната не прервутся.
 */
import { rememberGuestLink, rememberInvite } from "../api/stars";
import { useAuthStore } from "../store/auth";
import { safeLinkPath } from "./appLinks";

/** MessengerPage забирает отложенные приглашения и гостевые ссылки по этому событию. */
export const PENDING_LINKS_EVENT = "quazar-pending-links";

/** MessengerPage подписан на события ссылок; до этого ссылку разберёт он сам из адреса страницы. */
let messengerReady = false;
export function setMessengerReady(ready: boolean): void { messengerReady = ready; }

const emit = (name: string, detail?: unknown) => window.dispatchEvent(new CustomEvent(name, { detail }));

export function openAppLink(to: unknown, assign: (path: string) => void = path => window.location.assign(path)): boolean {
  const path = safeLinkPath(to);
  if (!path) return false;
  const url = new URL(path, "https://link.invalid");
  const signedIn = !!useAuthStore.getState().token;
  const [, kind, code] = url.pathname.match(/^\/(invite|guest)\/([^/]+)/) ?? [];
  if (kind === "invite") {
    // Не вошли — приглашение дождётся входа (его забирает MessengerPage).
    rememberInvite(code);
    emit(PENDING_LINKS_EVENT);
    return true;
  }
  if (kind === "guest" && signedIn) {
    rememberGuestLink(code);
    emit(PENDING_LINKS_EVENT);
    return true;
  }
  if (url.pathname !== "/" || !signedIn) { assign(path); return true; }
  if (!messengerReady) { window.history.replaceState(null, "", path); return true; }
  const p = url.searchParams;
  const starId = p.get("star"), door = p.get("door"), inbox = p.get("inbox");
  if (door && starId && p.get("planet")) {
    emit("quazar-star-door", { starId, channelId: p.get("planet"), door, knockId: p.get("knock"), lobbyChannelId: p.get("lobby"), action: p.get("do") });
  } else if (inbox) {
    emit("quazar-open-inbox", { notificationId: inbox, starId, channelId: p.get("channel") });
  } else if (starId && p.get("channel")) {
    emit("quazar-open-star", { starId, channelId: p.get("channel"), messageId: p.get("message") ?? undefined, threadId: p.get("thread") ?? undefined });
  } else if (p.get("call") && p.get("chat")) {
    emit("quazar-open-call", { callId: p.get("call"), chatId: p.get("chat") });
  } else return false;
  return true;
}
