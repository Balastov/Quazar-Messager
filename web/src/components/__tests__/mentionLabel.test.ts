import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import LinkifiedText, { type MentionKind } from "../LinkifiedText";

let root: Root, host: HTMLDivElement;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("shows the person's name instead of @nickname and keeps the nickname in the tooltip", async () => {
  const kind: MentionKind = (name) => (["anna", "vera", "все"].includes(name.toLowerCase()) ? "other" : null);
  kind.label = (name) => ({ anna: "Анна Петрова", vera: "vera" } as Record<string, string>)[name.toLowerCase()];
  await act(async () => root.render(createElement(LinkifiedText, { text: "@anna и @vera, @все, @nobody", mention: kind, mentionClassName: "m" })));
  expect(host.textContent).toBe("@Анна Петрова и @vera, @все, @nobody");
  const spans = [...host.querySelectorAll("span.m")];
  expect(spans.map((s) => s.textContent)).toEqual(["@Анна Петрова", "@vera", "@все"]);
  expect(spans.map((s) => s.getAttribute("title"))).toEqual(["@anna", null, null]);
});
