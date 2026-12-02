import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ token: null as string | null }));
vi.mock("../../store/auth", () => ({ useAuthStore: (select: (st: { token: string | null }) => unknown) => select(auth) }));
const { default: HelpPage } = await import("../HelpPage");
const { HELP_ARTICLES } = await import("../../help/articles");
const { useHelpStore, openHelp } = await import("../../help/store");

let host: HTMLDivElement, root: Root;
async function render(path: string) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [path] },
      createElement(Routes, null,
        createElement(Route, { path: "/help", element: createElement(HelpPage) }),
        createElement(Route, { path: "/help/:article", element: createElement(HelpPage) }))));
  });
}
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("справка по рабочим Звёздам", () => {
  it("открывается без входа: статья из адреса, по умолчанию — словарь", async () => {
    await render("/help/office");
    expect(host.querySelector("h2")?.textContent).toBe("Карта офиса");
    expect(host.textContent).toContain("Личный кабинет");
    expect(host.querySelector("a")?.textContent).toBe("Войти");
    act(() => root.unmount()); host.remove();

    await render("/help/нет-такой");
    expect(host.querySelector("h2")?.textContent).toBe("Словарь и роли");
    expect(host.textContent).toContain("воркспейс");
  });

  it("оглавление переключает статьи", async () => {
    await render("/help");
    const rooms = [...host.querySelectorAll("nav button")].find((b) => b.textContent?.startsWith("Типы комнат"))!;
    await act(async () => (rooms as HTMLButtonElement).click());
    expect(host.querySelector("h2")?.textContent).toBe("Типы комнат");
    expect(host.textContent).toContain("Переговорная");
  });

  it("у статей разные адреса, «?» открывает нужную", () => {
    expect(new Set(HELP_ARTICLES.map((a) => a.id)).size).toBe(HELP_ARTICLES.length);
    openHelp("in-room");
    expect(useHelpStore.getState().article).toBe("in-room");
    useHelpStore.getState().close();
    expect(useHelpStore.getState().article).toBeNull();
  });
});
