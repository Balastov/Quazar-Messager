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
const { useDeviceThemeStore } = await import("../../../store/themeDevice");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Оформление системы — светлое.
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("light"), addEventListener() {}, removeEventListener() {} }));
  updateMe.mockReset();
  memory.clear();
  useDeviceThemeStore.setState({ user: null, prefs: null });
  useAuthStore.setState({ token: "t", user: { id: "me", username: "bob", theme: "quazar", theme_mode: "dark", theme_light: null, theme_dark: "quazar" } as never });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const radio = (group: string, name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>(`[aria-label="${group}"] [role="radio"]`)].find((b) => b.textContent?.includes(name))!;
const user = () => useAuthStore.getState().user!;
const device = () => useDeviceThemeStore.getState();

describe("Настройки → Оформление → Тема", () => {
  it("shows the mode switch and both branches with the last theme in each", async () => {
    await act(async () => root.render(createElement(AppearanceSection)));
    const modes = [...host.querySelectorAll('[aria-label="Оформление"] [role="radio"]')].map((r) => r.textContent);
    expect(modes).toEqual(["Светлая", "Тёмная", "Как в системе"]);
    expect(radio("Оформление", "Тёмная").getAttribute("aria-checked")).toBe("true");
    const names = (g: string) => [...host.querySelectorAll(`[aria-label="${g}"] [role="radio"]`)].map((r) => r.querySelector('[class*="themeName"]')?.textContent);
    expect(names("Светлые темы")).toEqual(["Пульсар", "Венера", "Ледяная комета", "Солнечный ветер", "Аврора"]);
    expect(names("Тёмные темы")).toEqual(["Квазар", "Тёмная материя", "Туманность", "Марс", "Чёрная дыра (OLED)"]);
    expect(radio("Тёмные темы", "Квазар").getAttribute("aria-checked")).toBe("true");
    expect(radio("Светлые темы", "Пульсар").getAttribute("aria-checked")).toBe("false"); // в светлой ещё не выбирали
  });

  it("switches the mode on this device and sends it to the account for new devices", async () => {
    updateMe.mockResolvedValue({});
    await act(async () => root.render(createElement(AppearanceSection)));
    await act(async () => radio("Оформление", "Как в системе").click());
    expect(device()).toMatchObject({ user: "me", prefs: { mode: "system", light: null, dark: "quazar" } });
    expect(user().theme_mode).toBe("system");
    expect(updateMe).toHaveBeenCalledWith({ theme_mode: "system" }); // в светлой ветке выбирать нечего — выберет случайную
    expect(host.textContent).toContain("Сейчас в системе светлое оформление");
  });

  it("a theme of the other branch in a fixed mode switches the branch too", async () => {
    updateMe.mockResolvedValue({});
    await act(async () => root.render(createElement(AppearanceSection)));
    await act(async () => radio("Светлые темы", "Пульсар").click());
    expect(updateMe).toHaveBeenCalledWith({ theme_light: "pulsar", theme_mode: "light", theme: "pulsar" });
    expect(device().prefs).toEqual({ mode: "light", light: "pulsar", dark: "quazar" });
    expect(user()).toMatchObject({ theme_mode: "light", theme_light: "pulsar", theme_dark: "quazar", theme: "pulsar" });
    expect(radio("Оформление", "Светлая").getAttribute("aria-checked")).toBe("true");
  });

  it("in system mode a theme of the other branch is only remembered", async () => {
    updateMe.mockResolvedValue({});
    useAuthStore.setState({ user: { ...user(), theme: "pulsar", theme_mode: "system", theme_light: "pulsar" } });
    await act(async () => root.render(createElement(AppearanceSection)));
    await act(async () => radio("Тёмные темы", "Тёмная материя").click());
    expect(updateMe).toHaveBeenCalledWith({ theme_dark: "dark_matter" });
    expect(user()).toMatchObject({ theme_mode: "system", theme_dark: "dark_matter", theme: "pulsar" });
  });

  it("keeps the choice on this device when the account save fails", async () => {
    updateMe.mockRejectedValue(new Error("Нет сети"));
    await act(async () => root.render(createElement(AppearanceSection)));
    await act(async () => radio("Тёмные темы", "Тёмная материя").click());
    expect(device().prefs).toEqual({ mode: "dark", light: null, dark: "dark_matter" });
    expect(radio("Тёмные темы", "Тёмная материя").getAttribute("aria-checked")).toBe("true");
    expect(user()).toMatchObject({ theme: "quazar", theme_dark: "quazar" }); // аккаунт не изменился
  });

  it("shows this device's choice, not the account's", async () => {
    useDeviceThemeStore.getState().set("me", { mode: "light", light: "aurora", dark: null });
    await act(async () => root.render(createElement(AppearanceSection)));
    expect(radio("Оформление", "Светлая").getAttribute("aria-checked")).toBe("true");
    expect(radio("Светлые темы", "Аврора").getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain("Запоминается на этом устройстве");
  });
});
