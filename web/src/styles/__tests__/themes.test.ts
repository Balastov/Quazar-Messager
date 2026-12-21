import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeBranch, applyTheme, cachedTheme, FREE_THEMES, isPremiumTheme, parseTheme, prefsOf, themeForBranch, THEMES, themesOf } from "../themes";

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
  it("five themes in each branch, Quazar by default and for anything unknown", () => {
    expect(THEMES.map((t) => [t.id, t.name])).toEqual([
      ["quazar", "Квазар"],
      ["dark_matter", "Тёмная материя"],
      ["nebula", "Туманность"],
      ["mars", "Марс"],
      ["black_hole", "Чёрная дыра (OLED)"],
      ["pulsar", "Пульсар"],
      ["venus", "Венера"],
      ["ice_comet", "Ледяная комета"],
      ["solar_wind", "Солнечный ветер"],
      ["aurora", "Аврора"],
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
    // Общие правила светлых тем (тёмный звонок, светлые календари) — по ветке, а не по id.
    expect(document.documentElement.getAttribute("data-qz-branch")).toBe("light");
    applyTheme("aurora");
    expect(document.documentElement.getAttribute("data-qz-branch")).toBe("light");

    applyTheme("dark_matter");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark_matter");
    expect(document.documentElement.hasAttribute("data-qz-branch")).toBe(false);

    // «Квазар» — без атрибута: его цвета — значения по умолчанию в theme.css.
    applyTheme("quazar");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content).toBe("#07060f");
    expect(cachedTheme()).toBe("quazar");
  });

  it("two branches of five themes", () => {
    expect(themesOf("light").map((t) => t.id)).toEqual(["pulsar", "venus", "ice_comet", "solar_wind", "aurora"]);
    expect(themesOf("dark").map((t) => t.id)).toEqual(["quazar", "dark_matter", "nebula", "mars", "black_hole"]);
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
    expect(themeForBranch(prefs, "light", () => 0.99)).toEqual({ id: "aurora", picked: true });
    const noDark = { mode: "dark" as const, light: null, dark: null };
    expect(themeForBranch(noDark, "dark", () => 0).id).toBe("quazar");
    expect(themeForBranch(noDark, "dark", () => 0.3).id).toBe("dark_matter");
  });

  it("without Quazar Premium a random theme comes only from the free ones", () => {
    const empty = { mode: "dark" as const, light: null, dark: null };
    for (const r of [0, 0.3, 0.6, 0.99]) {
      expect(FREE_THEMES.has(themeForBranch(empty, "dark", () => r, false).id)).toBe(true);
      expect(FREE_THEMES.has(themeForBranch(empty, "light", () => r, false).id)).toBe(true);
    }
    expect(themeForBranch(empty, "dark", () => 0.99, true).id).toBe("black_hole");
    expect([...FREE_THEMES].sort()).toEqual(["aurora", "dark_matter", "pulsar", "quazar"]);
    expect(isPremiumTheme("nebula")).toBe(true);
    expect(isPremiumTheme("dark_matter")).toBe(false);
  });
});
