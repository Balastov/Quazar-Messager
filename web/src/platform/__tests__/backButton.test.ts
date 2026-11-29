import { act, createElement, useState } from "react";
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

function Layer({ name, log, active = true, pass = false }: { name: string; log: string[]; active?: boolean; pass?: boolean }) {
  useBackButton(() => {
    log.push(name);
    if (pass) return false;
  }, active);
  return null;
}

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
