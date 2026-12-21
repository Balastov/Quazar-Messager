import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
});
let light = false;
let onSystemChange: (() => void) | null = null;
vi.stubGlobal("matchMedia", () => ({
  get matches() {
    return light;
  },
  addEventListener: (_: string, fn: () => void) => (onSystemChange = fn),
  removeEventListener() {},
}));
const updateMe = vi.fn();
vi.mock("../../api/users", () => ({ usersApi: { updateMe: (...a: unknown[]) => updateMe(...a) } }));

const { startThemeSync } = await import("../themeSync");
const { useAuthStore } = await import("../../store/auth");
const { setDeviceThemePrefs, useDeviceThemeStore } = await import("../../store/themeDevice");

const html = () => document.documentElement.getAttribute("data-theme") ?? "quazar";

beforeEach(() => {
  updateMe.mockReset().mockResolvedValue({});
});

afterEach(() => vi.restoreAllMocks());

describe("тема на экране", () => {
  it("follows the system, keeps the last theme of a branch and saves a random one once", () => {
    vi.spyOn(Math, "random").mockReturnValue(0); // случайная светлая — первая, «Пульсар»
    useAuthStore.setState({
      token: "t",
      user: { id: "me", username: "bob", theme: "dark_matter", theme_mode: "system", theme_light: null, theme_dark: "dark_matter" } as never,
    });
    startThemeSync();
    expect(html()).toBe("dark_matter");
    expect(updateMe).not.toHaveBeenCalled();

    // Днём система светлая — в светлой ветке не выбирали: случайная, и сразу в аккаунт.
    light = true;
    onSystemChange!();
    expect(html()).toBe("pulsar");
    expect(updateMe).toHaveBeenCalledTimes(1);
    expect(updateMe).toHaveBeenCalledWith({ theme_light: "pulsar", theme: "pulsar" });
    expect(useAuthStore.getState().user).toMatchObject({ theme_light: "pulsar" });

    // Вечером — обратно последняя тёмная, ничего не сохраняем.
    light = false;
    onSystemChange!();
    expect(html()).toBe("dark_matter");
    expect(updateMe).toHaveBeenCalledTimes(1);

    // Постоянный режим на этом устройстве — система не важна.
    setDeviceThemePrefs("me", { mode: "light" });
    expect(html()).toBe("pulsar");
    expect(JSON.parse(memory.get("quazar-theme-prefs")!)).toEqual({ theme_mode: "light", theme_light: "pulsar", theme_dark: "dark_matter" });
  });

  it("keeps this device's theme when another device changes the account", () => {
    // Выше этот пользователь выбрал на устройстве светлую «Пульсар».
    expect(html()).toBe("pulsar");
    // На другом устройстве выбрали тёмную — аккаунт поменялся, а здесь остаётся своя.
    useAuthStore.setState({
      user: { ...useAuthStore.getState().user!, theme: "quazar", theme_mode: "dark", theme_dark: "quazar" },
    });
    expect(html()).toBe("pulsar");
    expect(JSON.parse(memory.get("quazar-theme-device")!)).toMatchObject({ user: "me", theme_mode: "light" });
  });

  it("starts a new person on this device from their account", () => {
    useAuthStore.setState({
      user: { id: "other", username: "ann", theme: "aurora", theme_mode: "light", theme_light: "aurora", theme_dark: null } as never,
    });
    expect(html()).toBe("aurora");
    expect(useDeviceThemeStore.getState()).toMatchObject({ user: "other", prefs: { mode: "light", light: "aurora", dark: null } });
    expect(updateMe).not.toHaveBeenCalled();
  });
});
