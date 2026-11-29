import { act, createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleBack, installBackButton, useBackButton } from "../backButton";
import Dialog from "../../components/constellation/Dialog";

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

function Layer({ name, log, active = true, pass = false, fallback = false }: { name: string; log: string[]; active?: boolean; pass?: boolean; fallback?: boolean }) {
  useBackButton(() => {
    log.push(name);
    if (pass) return false;
  }, active, { fallback });
  return null;
}

/** История браузера без браузера: записи, pushState, асинхронный back с popstate. */
function fakeWindow() {
  const entries: unknown[] = [{ idx: 0 }];
  let at = 0;
  const listeners: ((e: PopStateEvent) => void)[] = [];
  const win = {
    history: {
      get state() { return entries[at]; },
      get length() { return entries.length; },
      pushState(state: unknown) { entries.splice(at + 1); entries.push(state); at++; },
      back() {
        if (at === 0) { win.left = true; return; }
        at--;
        setTimeout(() => listeners.forEach((l) => l({ state: entries[at] } as PopStateEvent)), 0);
      },
    },
    addEventListener: (_: string, l: (e: PopStateEvent) => void) => listeners.push(l),
    removeEventListener: () => undefined,
    left: false,
    /** Пользователь нажал «Назад». */
    async press() {
      await act(async () => { win.history.back(); await tick(); });
      await act(tick); // эффекты закрытия → запись в истории
    },
    entries,
    get at() { return at; },
  };
  return win;
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe("back button", () => {
  it("closes the most recently opened layer first and reports when nothing is left", async () => {
    const log: string[] = [];
    await act(async () => root.render(createElement("div", null, createElement(Layer, { name: "чат", log }), createElement(Layer, { name: "фото", log }))));
    expect(handleBack()).toBe(true);
    expect(log).toEqual(["фото"]);
    await act(async () => root.render(createElement("div", null, createElement(Layer, { name: "чат", log }))));
    expect(handleBack()).toBe(true);
    expect(log).toEqual(["фото", "чат"]);
    await act(async () => root.render(createElement("div")));
    expect(handleBack()).toBe(false); // свернуть приложение
  });

  it("skips inactive layers and passes on when a layer declines", async () => {
    const log: string[] = [];
    await act(async () =>
      root.render(
        createElement(
          "div",
          null,
          createElement(Layer, { name: "чат", log }),
          createElement(Layer, { name: "широкий экран", log, pass: true }),
          createElement(Layer, { name: "закрытое", log, active: false })
        )
      )
    );
    expect(handleBack()).toBe(true);
    expect(log).toEqual(["широкий экран", "чат"]);
  });

  it("keeps its place when the handler changes on re-render", async () => {
    const log: string[] = [];
    function Changing({ n }: { n: number }) {
      useBackButton(() => void log.push(`старое-${n}`));
      return null;
    }
    await act(async () => root.render(createElement("div", null, createElement(Changing, { n: 1 }), createElement(Layer, { name: "новое", log }))));
    await act(async () => root.render(createElement("div", null, createElement(Changing, { n: 2 }), createElement(Layer, { name: "новое", log }))));
    handleBack();
    expect(log).toEqual(["новое"]);
  });

  it("falls back (tab → chats) only when nothing else is open, whatever opened first", async () => {
    const log: string[] = [];
    // Запасной уровень смонтирован последним — всё равно идёт после экрана.
    await act(async () => root.render(createElement("div", null, createElement(Layer, { name: "экран", log }), createElement(Layer, { name: "в чаты", log, fallback: true }))));
    handleBack();
    expect(log).toEqual(["экран"]);
    await act(async () => root.render(createElement("div", null, createElement(Layer, { name: "в чаты", log, fallback: true }))));
    handleBack();
    expect(log).toEqual(["экран", "в чаты"]);
  });

  it("is what the Android shell calls, and closes a real dialog", async () => {
    installBackButton();
    function App() {
      const [open, setOpen] = useState(true);
      return open ? createElement(Dialog, { title: "Окно", onClose: () => setOpen(false), children: "текст" }) : null;
    }
    await act(async () => root.render(createElement(App)));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    const back = (window as unknown as { quazarBack: () => boolean }).quazarBack;
    let handled = false;
    await act(async () => {
      handled = back();
    });
    expect(handled).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(back()).toBe(false);
  });
});

describe("back in a browser / PWA (history)", () => {
  async function mount(win: ReturnType<typeof fakeWindow>, el: ReactElement) {
    await act(async () => root.render(el));
    await act(tick); // эффекты применились → запись в истории
    void win;
  }

  it("keeps one extra entry while something is open; Back closes the top layer, then leaves", async () => {
    const win = fakeWindow();
    const stop = installBackButton(win as unknown as Window);
    function App() {
      const [layers, setLayers] = useState(["фото", "чат"]);
      const close = (name: string) => setLayers((l) => l.filter((x) => x !== name));
      return createElement("div", null, ...layers.reverse().map((name) => createElement(Closable, { key: name, name, close })));
    }
    function Closable({ name, close }: { name: string; close: (n: string) => void }) {
      useBackButton(() => close(name));
      return createElement("i", null, name);
    }
    await mount(win, createElement(App));
    expect(win.entries).toHaveLength(2); // страница + одна наша запись
    expect(host.textContent).toBe("чатфото");

    await win.press(); // закрыли фото, запись вернулась — чат ещё открыт
    expect(host.textContent).toBe("чат");
    expect(win.at).toBe(1);

    await win.press(); // закрыли чат, записи больше нет
    expect(host.textContent).toBe("");
    expect(win.at).toBe(0);

    await win.press(); // закрывать нечего — браузер уходит со страницы
    expect(win.left).toBe(true);
    stop();
  });

  it("removes its entry when a layer is closed with ✕, without closing anything else", async () => {
    const win = fakeWindow();
    const stop = installBackButton(win as unknown as Window);
    const log: string[] = [];
    await mount(win, createElement("div", null, createElement(Layer, { name: "окно", log })));
    expect(win.at).toBe(1);
    await mount(win, createElement("div")); // закрыли крестиком
    expect(win.at).toBe(0);
    expect(log).toEqual([]); // наш собственный back ничего не закрыл
    expect(win.left).toBe(false);
    stop();
  });

  it("ignores ordinary page navigation", async () => {
    const win = fakeWindow();
    const stop = installBackButton(win as unknown as Window);
    const log: string[] = [];
    win.history.pushState({ idx: 1 }); // роутер перешёл на другую страницу
    await mount(win, createElement("div"));
    await win.press();
    expect(log).toEqual([]);
    expect(win.at).toBe(0);
    stop();
  });

  it("is not used inside the Android app — the shell calls quazarBack itself", async () => {
    const win = { ...fakeWindow(), Capacitor: { getPlatform: () => "android" } };
    const stop = installBackButton(win as unknown as Window);
    await mount(win, createElement("div", null, createElement(Layer, { name: "окно", log: [] })));
    expect(win.entries).toHaveLength(1);
    stop();
  });
});
