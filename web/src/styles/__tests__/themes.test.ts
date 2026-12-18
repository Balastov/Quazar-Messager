import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeBranch, applyTheme, cachedTheme, parseTheme, prefsOf, themeForBranch, THEMES, themesOf } from "../themes";

const memory = new Map<string, string>();

beforeEach(() => {
  memory.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, v),
    removeItem: (k: string) => void memory.delete(k),
  });
  document.head.innerHTML = '<meta name="theme-color" content="#07060f">';
  document.documentElement.removeAttribute("data-theme");
});

afterEach(() => vi.unstubAllGlobals());

describe("темы оформления", () => {
  it("three themes, Quazar by default and for anything unknown", () => {
    expect(THEMES.map((t) => [t.id, t.name])).toEqual([
      ["quazar", "Квазар"],
      ["dark_matter", "Тёмная материя"],
      ["pulsar", "Пульсар"],
    ]);
    expect(parseTheme(undefined)).toBe("quazar");
    expect(parseTheme("neon")).toBe("quazar");
    expect(parseTheme("pulsar")).toBe("pulsar");
    expect(cachedTheme()).toBe("quazar");
  });

  it("switches <html data-theme>, the browser bar colour and remembers it on the device", () => {
    applyTheme("pulsar");
    expect(document.documentElement.getAttribute("data-theme")).toBe("pulsar");
    expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content).toBe("#f4f2fa");
    expect(cachedTheme()).toBe("pulsar");

    applyTheme("dark_matter");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark_matter");

    // «Квазар» — без атрибута: его цвета — значения по умолчанию в theme.css.
    applyTheme("quazar");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content).toBe("#07060f");
    expect(cachedTheme()).toBe("quazar");
  });

  it("two branches: Pulsar is light, Quazar and Dark matter are dark", () => {
    expect(themesOf("light").map((t) => t.id)).toEqual(["pulsar"]);
    expect(themesOf("dark").map((t) => t.id)).toEqual(["quazar", "dark_matter"]);
  });

  it("reads mode and branch themes from the profile, old servers by the branch of the theme", () => {
    expect(prefsOf({ theme: "quazar", theme_mode: "system", theme_light: null, theme_dark: "dark_matter" })).toEqual({
      mode: "system",
      light: null,
      dark: "dark_matter",
    });
    // Тема не из своей ветки — как будто не выбирали.
    expect(prefsOf({ theme: "quazar", theme_mode: "dark", theme_light: "quazar", theme_dark: "pulsar" })).toEqual({ mode: "dark", light: null, dark: null });
    expect(prefsOf({ theme: "pulsar" })).toEqual({ mode: "light", light: "pulsar", dark: null });
    expect(prefsOf({ theme: "dark_matter" })).toEqual({ mode: "dark", light: null, dark: "dark_matter" });
  });

  it("system mode follows the OS; a branch never chosen gets a random theme that must be saved", () => {
    expect(activeBranch("system", "light")).toBe("light");
    expect(activeBranch("system", "dark")).toBe("dark");
    expect(activeBranch("dark", "light")).toBe("dark");
    const prefs = { mode: "system" as const, light: null, dark: "dark_matter" as const };
    expect(themeForBranch(prefs, "dark")).toEqual({ id: "dark_matter", picked: false });
    expect(themeForBranch(prefs, "light", () => 0.99)).toEqual({ id: "pulsar", picked: true });
    const noDark = { mode: "dark" as const, light: null, dark: null };
    expect(themeForBranch(noDark, "dark", () => 0).id).toBe("quazar");
    expect(themeForBranch(noDark, "dark", () => 0.7).id).toBe("dark_matter");
  });
});
