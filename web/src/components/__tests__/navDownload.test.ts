import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DESKTOP_INSTALLERS, type DownloadOS } from "../../platform/desktopDownloads";
import { DesktopDownloadContext } from "../DesktopDownloadContext";
import NavDownload from "../NavDownload";

let host: HTMLDivElement, root: Root;
const downloaded = vi.fn();
const render = (os: DownloadOS | null) => act(async () => root.render(createElement(DesktopDownloadContext.Provider,
  { value: os && { os, installers: DESKTOP_INSTALLERS, open: vi.fn(), downloaded } }, createElement(NavDownload))));
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const openDialog = () => act(async () => host.querySelector("button")!.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); downloaded.mockClear();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it.each([["windows", 1], ["mac", 2], ["other", 3]] as const)("на сайте (%s) открывает сборки и QR-коды", async (os, links) => {
  await render(os);
  expect(host.querySelector("button")?.title).toBe("Скачать приложение");
  await openDialog();
  expect(dialog()!.querySelectorAll("a")).toHaveLength(links);
  expect(dialog()!.querySelectorAll('[role="img"]')).toHaveLength(2);
  await act(async () => Simulate.click(dialog()!.querySelector("a")!));
  expect(downloaded).toHaveBeenCalledOnce();
  expect(dialog()).toBeNull();
});

it("в приложении для компьютера значок есть и открывает QR-коды без сборок", async () => {
  await render(null);
  expect(host.querySelector("button")?.title).toBe("Скачать приложение на телефон");
  await openDialog();
  expect(dialog()!.getAttribute("aria-label")).toBe("Quazar на телефон");
  expect(dialog()!.querySelectorAll('[role="img"]')).toHaveLength(2);
  expect(dialog()!.querySelectorAll("a")).toHaveLength(0);
});
