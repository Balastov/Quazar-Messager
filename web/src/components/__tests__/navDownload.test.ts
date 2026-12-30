import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DownloadOS } from "../../platform/desktopDownloads";
import { DesktopDownloadContext } from "../DesktopDownloadContext";
import NavDownload from "../NavDownload";

let host: HTMLDivElement, root: Root;
const open = vi.fn();
const render = (os: DownloadOS | null) => act(async () => root.render(createElement(DesktopDownloadContext.Provider,
  { value: os && { os, open } }, createElement(NavDownload))));
const click = () => act(async () => host.querySelector("button")!.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); open.mockClear();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it.each(["windows", "mac", "other"] as const)("на сайте (%s) значок открывает общее окно скачивания", async os => {
  await render(os);
  expect(host.querySelector("button")?.title).toBe("Скачать приложение");
  await click();
  expect(open).toHaveBeenCalledOnce();
});

it("в приложении для компьютера значок есть и открывает QR-коды без сборок", async () => {
  await render(null);
  expect(host.querySelector("button")?.title).toBe("Скачать приложение на телефон");
  await click();
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.getAttribute("aria-label")).toBe("Quazar на телефон");
  expect(dialog.querySelectorAll('[role="img"]')).toHaveLength(2);
  expect(dialog.querySelectorAll("a")).toHaveLength(0);
});
