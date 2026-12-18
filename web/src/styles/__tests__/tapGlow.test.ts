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

describe("подложка у прозрачных значков", () => {
  function over(el: Element) {
    el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
  }
  function sized(el: HTMLElement, w: number, h: number) {
    el.getBoundingClientRect = () => ({ width: w, height: h, top: 0, left: 0, right: w, bottom: h, x: 0, y: 0, toJSON() {} });
  }

  it("marks a small transparent icon button on hover", () => {
    stop = installTapGlow(document);
    document.body.innerHTML = `<button id="x" style="background: transparent"><span id="in">✕</span></button>`;
    const x = document.getElementById("x")!;
    sized(x, 30, 30);
    over(document.getElementById("in")!);
    expect(x.classList.contains("qz-glow-icon")).toBe(true);
  });

  it("leaves filled, large and avatar buttons alone", () => {
    stop = installTapGlow(document);
    document.body.innerHTML = `
      <button id="red" style="background-color: rgb(229, 72, 77)">✆</button>
      <button id="wide" style="background: none">Сохранить изменения</button>
      <button id="av" style="background: none"><img alt=""></button>
      <button id="initials" style="background: none"><span style="background-color: rgb(91, 101, 168)">АИ</span></button>`;
    const red = document.getElementById("red")!;
    const wide = document.getElementById("wide")!;
    const av = document.getElementById("av")!;
    sized(red, 40, 40);
    sized(wide, 180, 36);
    const initials = document.getElementById("initials")!;
    sized(av, 40, 40);
    sized(initials, 40, 40);
    [red, wide, av, initials].forEach(over);
    expect(initials.classList.contains("qz-glow-icon")).toBe(false);
    expect(red.classList.contains("qz-glow-icon")).toBe(false);
    expect(wide.classList.contains("qz-glow-icon")).toBe(false);
    expect(av.classList.contains("qz-glow-icon")).toBe(false);
  });

  it("marks icons on touch too, before the flash", () => {
    stop = installTapGlow(document);
    document.body.innerHTML = `<button id="x">+</button>`;
    const x = document.getElementById("x")!;
    sized(x, 28, 28);
    press(x, "touch");
    expect(x.classList.contains("qz-glow-icon")).toBe(true);
    expect(x.classList.contains("qz-tap")).toBe(true);
  });
});

describe("подложка не сдвигает вёрстку", () => {
  it("skips an icon whose badge is pinned to an outer block", () => {
    stop = installTapGlow(document);
    document.body.innerHTML = `<button id="bell"><span>🔔</span><span style="position: absolute">3</span></button>`;
    const bell = document.getElementById("bell")!;
    bell.getBoundingClientRect = () => ({ width: 32, height: 32, top: 0, left: 0, right: 32, bottom: 32, x: 0, y: 0, toJSON() {} });
    bell.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    expect(bell.classList.contains("qz-glow-icon")).toBe(false);
    expect(bell.classList.contains("qz-glow-rel")).toBe(false);
  });
});
