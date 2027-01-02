import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  androidLinkUrl, appLinkPath, desktopLinkUrl, linkApp, readLinkChoice, safeLinkPath, saveLinkChoice,
} from "../appLinks";
import { openAppLink, PENDING_LINKS_EVENT, setMessengerReady } from "../openAppLink";
import { takePendingGuestLink, takePendingInvite } from "../../api/stars";

const auth = vi.hoisted(() => ({ token: null as string | null }));
vi.mock("../../store/auth", () => ({ useAuthStore: { getState: () => auth } }));

const memoryStorage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memoryStorage.get(k) ?? null,
  setItem: (k: string, v: string) => void memoryStorage.set(k, String(v)),
  removeItem: (k: string) => void memoryStorage.delete(k),
  clear: () => memoryStorage.clear(),
});

const at = (href: string) => { const u = new URL(href, "https://quazar-msg.ru"); return appLinkPath(u); };

beforeEach(() => { localStorage.clear(); window.history.replaceState(null, "", "/"); });
afterEach(() => { setMessengerReady(false); auth.token = null; });

it("offers only links people share, not ordinary pages or sign-in flows", () => {
  expect(at("/invite/Ab_9-x")).toBe("/invite/Ab_9-x");
  expect(at("/guest/code123")).toBe("/guest/code123");
  expect(at("/connect#pair=1")).toBe("/connect#pair=1");
  expect(at("/?star=s&channel=c&message=m")).toBe("/?star=s&channel=c&message=m");
  expect(at("/?inbox=n1")).toBe("/?inbox=n1");
  expect(at("/invite/x?qz_app=missing")).toBe("/invite/x");
  for (const href of ["/", "/?foo=1", "/connect", "/auth", "/auth/yandex#code=1", "/oauth/authorize?client_id=x", "/help/rooms", "/invite/a/b"]) {
    expect(at(href), href).toBeNull();
  }
  for (const to of ["//evil.example/invite/x", "https://evil.example/invite/x", "\\\\evil", "/invite/../auth", 42]) {
    expect(safeLinkPath(to), String(to)).toBeNull();
  }
});

it("builds app addresses for the desktop and Android apps", () => {
  expect(desktopLinkUrl("/invite/x?a=1")).toBe("quazar-desktop://app/open?to=%2Finvite%2Fx%3Fa%3D1");
  const intent = androidLinkUrl("https://quazar-msg.ru", "/invite/abc")!;
  expect(intent.startsWith("intent://quazar-msg.ru/invite/abc#Intent;scheme=https;package=ru.quazarmsg.app;")).toBe(true);
  expect(decodeURIComponent(intent.match(/S\.browser_fallback_url=([^;]+)/)![1])).toBe("https://quazar-msg.ru/invite/abc?qz_app=missing");
  // Экранов для этих ссылок в приложении для Android нет.
  for (const path of ["/connect#pair=1", "/guest/abc", "/?star=s&channel=c"]) expect(androidLinkUrl("https://quazar-msg.ru", path), path).toBeNull();
  expect(linkApp({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" })).toBe("desktop");
  expect(linkApp({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 })).toBe("desktop");
  expect(linkApp({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8)" })).toBe("android");
  expect(linkApp({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" })).toBeNull();
  expect(linkApp({ userAgent: "Mozilla/5.0 (X11; Linux x86_64)" })).toBeNull();
});

it("remembers the choice per browser", () => {
  expect(readLinkChoice()).toBe("ask");
  saveLinkChoice("app"); expect(readLinkChoice()).toBe("app");
  saveLinkChoice("ask"); expect(readLinkChoice()).toBe("ask");
});

it("opens links inside a running app without reloading it", () => {
  const events: string[] = [];
  const listen = (name: string) => window.addEventListener(name, e => events.push(`${name}:${JSON.stringify((e as CustomEvent).detail ?? null)}`));
  ["quazar-open-star", "quazar-open-inbox", PENDING_LINKS_EVENT].forEach(listen);
  const assign = vi.fn();
  auth.token = "t";
  setMessengerReady(true);
  expect(openAppLink("/invite/abc", assign)).toBe(true);
  expect(takePendingInvite()).toBe("abc");
  expect(openAppLink("/guest/g1", assign)).toBe(true);
  expect(takePendingGuestLink()).toBe("g1");
  expect(openAppLink("/?star=s&channel=c&message=m", assign)).toBe(true);
  expect(openAppLink("/?inbox=n", assign)).toBe(true);
  expect(openAppLink("/connect#pair=1", assign)).toBe(true);
  expect(assign).toHaveBeenCalledWith("/connect#pair=1");
  expect(openAppLink("https://evil.example/invite/x", assign)).toBe(false);
  expect(events).toEqual([
    `${PENDING_LINKS_EVENT}:null`, `${PENDING_LINKS_EVENT}:null`,
    'quazar-open-star:{"starId":"s","channelId":"c","messageId":"m"}',
    'quazar-open-inbox:{"notificationId":"n","starId":null,"channelId":null}',
  ]);
});

it("leaves the link in the address until the messenger is ready, and sends guests without an account to the guest page", () => {
  const assign = vi.fn();
  auth.token = "t";
  openAppLink("/?star=s&channel=c", assign);
  expect(window.location.pathname + window.location.search).toBe("/?star=s&channel=c");
  auth.token = null;
  openAppLink("/guest/g2", assign);
  expect(assign).toHaveBeenCalledWith("/guest/g2");
  expect(takePendingGuestLink()).toBeNull();
});
