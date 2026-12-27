import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesktopBridge } from "../../platform/desktop";
import PhoneAppsButton from "../PhoneApps";

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32", maxTouchPoints: 0 });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete window.quazarDesktop; vi.unstubAllGlobals(); });
const render = () => act(async () => root.render(createElement(PhoneAppsButton)));

it.each([["браузере", false], ["приложении для компьютера", true]])("в %s показывает по коду на каждую систему", async (_, inDesktop) => {
  if (inDesktop) window.quazarDesktop = {} as DesktopBridge;
  await render();
  await act(async () => host.querySelector("button")!.click());
  const codes = [...document.querySelectorAll('[role="dialog"] [role="img"]')];
  expect(codes.map(code => code.getAttribute("aria-label"))).toEqual(["QR-код: Quazar для Android", "QR-код: Quazar для iPhone и iPad"]);
  expect(codes.every(code => code.querySelector("svg"))).toBe(true);
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain("quazar-msg.ru/get/android");
});

it("на телефоне QR не нужен", async () => {
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 14) Mobile", platform: "Linux armv8l", maxTouchPoints: 5 });
  await render();
  expect(host.querySelector("button")).toBeNull();
});
