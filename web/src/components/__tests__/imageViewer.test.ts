import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ImageViewer from "../ImageViewer";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const viewer = () => document.querySelector('[role="dialog"]') as HTMLElement;
const counter = () => viewer().getAttribute("aria-label");
const shown = () => (viewer().querySelector("img") as HTMLImageElement | null)?.getAttribute("src");

const button = (label: string) => viewer().querySelector(`[aria-label="${label}"]`) as HTMLElement;
const percent = () => button("Показать целиком").textContent;

function touch(type: string, x: number, y = 100) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const list = type === "touchend" ? [] : [{ clientX: x, clientY: y }];
  Object.defineProperty(event, "touches", { value: list });
  viewer().dispatchEvent(event);
}

async function swipe(fromX: number, toX: number) {
  await act(async () => {
    touch("touchstart", fromX);
    touch("touchmove", (fromX + toX) / 2);
    touch("touchmove", toX);
    touch("touchend", toX);
  });
}

async function render(props: { count: number; start: number; onClose?: () => void; parent?: Record<string, unknown> }) {
  const load = vi.fn((i: number) => Promise.resolve(`blob:photo-${i}`));
  const viewerEl = createElement(ImageViewer, { count: props.count, start: props.start, load, onClose: props.onClose ?? vi.fn() });
  // Окно — портал внутри пузыря сообщения: проверяем, что его жесты до пузыря не доходят.
  await act(async () => root.render(createElement("div", props.parent ?? {}, viewerEl)));
  return load;
}

describe("ImageViewer", () => {
  it("opens on the tapped photo and preloads its neighbours", async () => {
    const load = await render({ count: 5, start: 2 });
    expect(counter()).toBe("Фото 3 из 5");
    expect(viewer().textContent).toContain("3 / 5");
    expect(shown()).toBe("blob:photo-2");
    expect(load.mock.calls.map(([i]) => i).sort()).toEqual([1, 2, 3]);
  });

  it("swipes left and right, but not past the ends", async () => {
    await render({ count: 3, start: 0 });
    await swipe(300, 150);
    expect(counter()).toBe("Фото 2 из 3");
    expect(shown()).toBe("blob:photo-1");
    await swipe(150, 300);
    expect(counter()).toBe("Фото 1 из 3");
    await swipe(150, 300); // первое — дальше некуда
    expect(counter()).toBe("Фото 1 из 3");
    await swipe(300, 280); // слишком короткий сдвиг
    expect(counter()).toBe("Фото 1 из 3");
  });

  it("does not close right after a swipe, closes on a plain tap", async () => {
    const onClose = vi.fn();
    await render({ count: 3, start: 0, onClose });
    await swipe(300, 100);
    await act(async () => viewer().click());
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => new Promise((r) => setTimeout(r, 400)));
    await act(async () => viewer().click());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("has arrows and keyboard navigation; Esc closes", async () => {
    const onClose = vi.fn();
    await render({ count: 2, start: 0, onClose });
    expect(document.querySelector('[aria-label="Предыдущее фото"]')).toBeNull();
    await act(async () => (document.querySelector('[aria-label="Следующее фото"]') as HTMLElement).click());
    expect(counter()).toBe("Фото 2 из 2");
    expect(onClose).not.toHaveBeenCalled(); // стрелка не закрывает
    expect(document.querySelector('[aria-label="Следующее фото"]')).toBeNull();
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" })));
    expect(counter()).toBe("Фото 1 из 2");
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps the message's long-press menu from firing under the viewer", async () => {
    const bubbleTouch = vi.fn();
    const bubbleMenu = vi.fn();
    await render({ count: 2, start: 0, parent: { onTouchStart: bubbleTouch, onContextMenu: bubbleMenu } });
    await act(async () => {
      touch("touchstart", 100);
      viewer().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    expect(bubbleTouch).not.toHaveBeenCalled();
    expect(bubbleMenu).not.toHaveBeenCalled();
  });

  it("shows a single photo without the album counter and arrows", async () => {
    await render({ count: 1, start: 0 });
    expect(counter()).toBe("Картинка");
    expect(viewer().textContent).not.toContain("1 / 1");
    expect(document.querySelector('[aria-label="Следующее фото"]')).toBeNull();
  });

  it("zooms by buttons, keys and wheel, and goes back to the whole photo", async () => {
    await render({ count: 2, start: 0 });
    await act(async () => button("Увеличить").click());
    expect(percent()).toBe("150%");
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "+" })));
    expect(percent()).toBe("225%");
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "0" })));
    expect(percent()).toBe("100%");
    const wheel = new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true });
    await act(async () => viewer().dispatchEvent(wheel));
    expect(wheel.defaultPrevented).toBe(true);
    expect(percent()).toBe("122%");
    await act(async () => button("Следующее фото").click()); // соседнее открывается целиком
    expect(percent()).toBe("100%");
  });

  it("a double click on the photo zooms, a single one closes", async () => {
    const onClose = vi.fn();
    await render({ count: 1, start: 0, onClose });
    const photo = () => viewer().querySelector("img") as HTMLElement;
    await act(async () => {
      photo().click();
      photo().click();
    });
    expect(percent()).toBe("250%");
    await act(async () => photo().click()); // увеличенное одним нажатием не закрывается
    await act(async () => new Promise((r) => setTimeout(r, 350)));
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => button("Показать целиком").click());
    await act(async () => photo().click());
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => new Promise((r) => setTimeout(r, 350)));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
