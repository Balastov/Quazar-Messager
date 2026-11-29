import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
});

const state = { contacts: { loaded: true, syncedAt: null as string | null }, e2e: { status: "ready", restorePromptOpen: false } };
vi.mock("../../store/contacts", () => ({ useContactsStore: (pick: (s: unknown) => unknown) => pick(state.contacts) }));
vi.mock("../../store/e2e", () => ({ useE2EStore: (pick: (s: unknown) => unknown) => pick(state.e2e) }));
vi.mock("../../utils/device", () => ({ isMobileDevice: () => true }));
vi.mock("../ContactsImport", () => ({ default: () => null }));

const { default: ContactsPrompt } = await import("../ContactsPrompt");
const { handleBack } = await import("../../platform/backButton");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  memory.clear();
  state.contacts = { loaded: true, syncedAt: null };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const prompt = () => host.querySelector('[aria-label="Найти знакомых"]');

describe("«Найти знакомых?» и «Назад»", () => {
  it("closes like «Не сейчас» and is not asked again", async () => {
    await act(async () => root.render(createElement(ContactsPrompt)));
    expect(prompt()).not.toBeNull();
    let handled = false;
    await act(async () => {
      handled = handleBack();
    });
    expect(handled).toBe(true);
    expect(prompt()).toBeNull();
    expect(memory.get("quazar-contacts-asked")).toBe("1");
    expect(handleBack()).toBe(false); // больше ничего не открыто
  });

  it("does not take Back while hidden (contacts were already imported)", async () => {
    state.contacts = { loaded: true, syncedAt: "2026-11-01T00:00:00Z" };
    await act(async () => root.render(createElement(ContactsPrompt)));
    expect(prompt()).toBeNull();
    expect(handleBack()).toBe(false);
  });
});
