import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
});

const updateMe = vi.fn();
vi.mock("../../../api/users", () => ({ usersApi: { updateMe: (...a: unknown[]) => updateMe(...a) } }));
vi.mock("../../../store/wallpaper", () => ({
  useWallpaperStore: (pick: (s: unknown) => unknown) => pick({ personalUrl: null, setPersonal: vi.fn() }),
}));

const { default: AppearanceSection } = await import("../AppearanceSection");
const { useAuthStore } = await import("../../../store/auth");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  updateMe.mockReset();
  useAuthStore.setState({ token: "t", user: { id: "me", username: "bob", theme: "quazar" } as never });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const option = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent?.includes(name))!;

describe("Настройки → Оформление → Тема", () => {
  it("shows three themes and marks the current one", async () => {
    await act(async () => root.render(createElement(AppearanceSection)));
    const radios = [...host.querySelectorAll('[role="radio"]')];
    expect(radios.map((r) => r.textContent?.match(/Квазар|Тёмная материя|Пульсар/)?.[0])).toEqual(["Квазар", "Тёмная материя", "Пульсар"]);
    expect(option("Квазар").getAttribute("aria-checked")).toBe("true");
  });

  it("switches at once and saves it to the account", async () => {
    updateMe.mockResolvedValue({});
    await act(async () => root.render(createElement(AppearanceSection)));
    await act(async () => option("Пульсар").click());
    expect(useAuthStore.getState().user?.theme).toBe("pulsar");
    expect(updateMe).toHaveBeenCalledWith({ theme: "pulsar" });
    expect(option("Пульсар").getAttribute("aria-checked")).toBe("true");
  });

  it("goes back to the previous theme when the server refuses", async () => {
    await act(async () => root.render(createElement(AppearanceSection)));
    let resolveFail!: (e: Error) => void;
    updateMe.mockReturnValue(new Promise((_, reject) => (resolveFail = reject)));
    await act(async () => option("Тёмная материя").click());
    expect(useAuthStore.getState().user?.theme).toBe("dark_matter"); // сразу, не дожидаясь сервера
    await act(async () => resolveFail(new Error("Нет сети")));
    expect(useAuthStore.getState().user?.theme).toBe("quazar");
    expect(host.textContent).toContain("Нет сети");
  });
});
