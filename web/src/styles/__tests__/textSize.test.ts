import { describe, expect, it } from "vitest";
import { applyTextSize, clampTextSize, defaultTextSize, TEXT_SIZE_MAX, TEXT_SIZE_MIN } from "../textSize";

describe("«Размер текста»", () => {
  it("turns the chosen message size into the font scale", () => {
    const root = document.createElement("div");
    applyTextSize(14, root);
    expect(root.style.getPropertyValue("--qz-text-scale")).toBe("1.0000");
    applyTextSize(17, root);
    expect(Number(root.style.getPropertyValue("--qz-text-scale"))).toBeCloseTo(17 / 14, 4);
  });

  it("lets the layout decide when nothing is chosen", () => {
    const root = document.createElement("div");
    applyTextSize(18, root);
    applyTextSize(null, root);
    expect(root.style.getPropertyValue("--qz-text-scale")).toBe("");
    expect(defaultTextSize(true)).toBe(16);
    expect(defaultTextSize(false)).toBe(14);
  });

  it("keeps the size within the slider range", () => {
    expect(clampTextSize(3)).toBe(TEXT_SIZE_MIN);
    expect(clampTextSize(99)).toBe(TEXT_SIZE_MAX);
    expect(clampTextSize(15.6)).toBe(16);
    const root = document.createElement("div");
    applyTextSize(99, root);
    expect(Number(root.style.getPropertyValue("--qz-text-scale"))).toBeCloseTo(TEXT_SIZE_MAX / 14, 4);
  });
});
