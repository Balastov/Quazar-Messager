import { afterEach, describe, expect, it } from "vitest";
import { installTapGlow } from "../tapGlow";

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  document.body.innerHTML = "";
});

function press(el: Element, pointerType: string) {
  const e = new PointerEvent("pointerdown", { bubbles: true, pointerType });
  el.dispatchEvent(e);
}

describe("вспышка при касании", () => {
  it("flashes the touched button, but not on mouse clicks", () => {
    stop = installTapGlow(document);
    document.body.innerHTML = `<button id="b"><span id="in">Ок</span></button>`;
    const b = document.getElementById("b")!;
    press(document.getElementById("in")!, "mouse");
    expect(b.classList.contains("qz-tap")).toBe(false);
    press(document.getElementById("in")!, "touch");
    expect(b.classList.contains("qz-tap")).toBe(true);
  });

  it("flashes chat rows and skips disabled buttons", () => {
    stop = installTapGlow(document);
    document.body.innerHTML = `<div class="qz-contour" id="row">Чат</div><button id="off" disabled>×</button>`;
    press(document.getElementById("row")!, "touch");
    expect(document.getElementById("row")!.classList.contains("qz-tap")).toBe(true);
    press(document.getElementById("off")!, "pen");
    expect(document.getElementById("off")!.classList.contains("qz-tap")).toBe(false);
  });

  it("removes the class when the flash ends", () => {
    stop = installTapGlow(document);
    document.body.innerHTML = `<button id="b">Ок</button>`;
    const b = document.getElementById("b")!;
    press(b, "touch");
    const end = new Event("animationend", { bubbles: true }) as AnimationEvent;
    Object.defineProperty(end, "animationName", { value: "qz-tap" });
    b.dispatchEvent(end);
    expect(b.classList.contains("qz-tap")).toBe(false);
  });
});
