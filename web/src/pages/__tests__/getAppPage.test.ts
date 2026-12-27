import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ token: null as string | null }));
vi.mock("../../store/auth", () => ({ useAuthStore: (select: (st: { token: string | null }) => unknown) => select(auth) }));
const { default: GetAppPage } = await import("../GetAppPage");

const ANDROID = { userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0 Mobile Safari/537.36", platform: "Linux armv8l", maxTouchPoints: 5 };
const IPHONE = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18)", platform: "iPhone", maxTouchPoints: 5 };
const WINDOWS = { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32", maxTouchPoints: 0 };
const APK = "https://quazar-msg.ru/desktop-updates/android/Quazar-9.0.5-android.apk";

let host: HTMLDivElement, root: Root;
const navigate = vi.fn();
async function render(path: string) {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Routes, null,
      createElement(Route, { path: "/get/:os?", element: createElement(GetAppPage, { navigate }) }))));
  });
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", ANDROID);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ version: "9.0.5", url: "https://evil.example/x.apk" }))));
  navigate.mockClear();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("на Android сразу качает последнюю опубликованную версию со своего адреса", async () => {
  await render("/get/android");
  expect(navigate.mock.calls).toEqual([[APK]]);
  expect(host.querySelector("a[download]")?.getAttribute("href")).toBe(APK);
  expect(host.textContent).toContain("Скачиваем Quazar 9.0.5");
});

it("на iPhone и компьютере APK сам не скачивается", async () => {
  for (const browser of [IPHONE, WINDOWS]) {
    vi.stubGlobal("navigator", browser);
    await act(async () => root.render(null));
    await render("/get/android");
    expect(host.querySelector("a[download]")).not.toBeNull();
  }
  expect(navigate).not.toHaveBeenCalled();
});

it("сервер обновлений не ответил — не отдаёт старую ссылку, а предлагает повторить", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response("", { status: 502 }));
  await render("/get/android");
  expect(host.querySelector("a[download]")).toBeNull();
  expect(navigate).not.toHaveBeenCalled();
  await act(async () => host.querySelector("button")!.click());
  expect(navigate.mock.calls).toEqual([[APK]]);
});

it("для iPhone честно говорит, что приложения нет, и объясняет экран «Домой»", async () => {
  vi.stubGlobal("navigator", IPHONE);
  await render("/get/iphone");
  expect(host.textContent).toContain("Приложения в App Store пока нет");
  expect(host.textContent).toContain("На экран „Домой“");
  expect(fetch).not.toHaveBeenCalled();
});

it("короткий адрес /get выбирает страницу по телефону", async () => {
  vi.stubGlobal("navigator", IPHONE);
  await render("/get");
  expect(host.querySelector("h1")?.textContent).toBe("Quazar на iPhone и iPad");
});
