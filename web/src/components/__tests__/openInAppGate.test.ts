import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import OpenInAppGate from "../OpenInAppGate";
import { LINK_CHOICE_KEY } from "../../platform/appLinks";
import { DESKTOP_LAUNCH_WAIT } from "../../platform/launchDesktop";

const memoryStorage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memoryStorage.get(k) ?? null,
  setItem: (k: string, v: string) => void memoryStorage.set(k, String(v)),
  removeItem: (k: string) => void memoryStorage.delete(k),
  clear: () => memoryStorage.clear(),
});

let host: HTMLDivElement, root: Root;
const navigate = vi.fn();
const button = (text: string) => [...host.querySelectorAll("button")].find(b => b.textContent?.trim() === text)!;
const render = (link: string | null, missing = false) => act(async () => root.render(createElement(OpenInAppGate, { link, missing, navigate, children: createElement("p", null, "мессенджер") })));

beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  memoryStorage.clear(); navigate.mockClear();
  window.history.replaceState(null, "", "/invite/abc");
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });

it("asks before opening the app and remembers the answer when asked to", async () => {
  await render("/invite/abc");
  expect(host.textContent).toContain("Открыть в приложении Quazar?");
  expect(host.textContent).not.toContain("мессенджер");
  await act(async () => { host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click(); });
  await act(async () => button("Открыть приложение").click());
  expect(navigate).toHaveBeenCalledWith("quazar-desktop://app/open?to=%2Finvite%2Fabc");
  expect(memoryStorage.get(LINK_CHOICE_KEY)).toBe("app");
  await act(async () => { window.dispatchEvent(new Event("blur")); });
  expect(host.textContent).toContain("Ссылка открыта в Quazar");
  await act(async () => button("Продолжить в браузере").click());
  expect(host.textContent).toBe("мессенджер");
});

it("offers the download when nothing opened, and opens at once when the app was remembered", async () => {
  await render("/invite/abc");
  await act(async () => button("Открыть приложение").click());
  await act(async () => { vi.advanceTimersByTime(DESKTOP_LAUNCH_WAIT + 10); });
  expect(host.textContent).toContain("Приложение не открылось");
  expect(memoryStorage.has(LINK_CHOICE_KEY)).toBe(false);
  await act(async () => root.render(null));

  memoryStorage.set(LINK_CHOICE_KEY, "app");
  await render("/invite/abc");
  expect(navigate).toHaveBeenLastCalledWith("quazar-desktop://app/open?to=%2Finvite%2Fabc");
  expect(host.textContent).toContain("Открываем Quazar");
});

it("stays out of the way for ordinary pages, phones without an app and a remembered browser", async () => {
  await render(null);
  expect(host.textContent).toBe("мессенджер");
  await act(async () => root.render(null));
  memoryStorage.set(LINK_CHOICE_KEY, "browser");
  await render("/invite/abc");
  expect(host.textContent).toBe("мессенджер");
  expect(navigate).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  memoryStorage.clear();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)");
  await render("/invite/abc");
  expect(host.textContent).toBe("мессенджер");
});

it("comes back from Android without the app straight to the download offer", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14; Pixel 8)");
  window.history.replaceState(null, "", "/invite/g1?qz_app=missing");
  await render("/invite/g1", true);
  expect(host.textContent).toContain("Quazar для Android не установлен");
  expect(window.location.pathname + window.location.search).toBe("/invite/g1");
  expect(navigate).not.toHaveBeenCalled();
});
