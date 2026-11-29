import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTheme, cachedTheme, parseTheme, THEMES } from "../themes";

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
});
