import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const memory = new Map<string, string>();
const storage = () => ({
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
  clear: () => memory.clear(),
});
vi.stubGlobal("localStorage", storage());
vi.stubGlobal("sessionStorage", storage());

const e2e = vi.hoisted(() => ({ status: "ready" }));
vi.mock("../../store/e2e", () => ({
  useE2EStore: Object.assign((selector: (value: typeof e2e) => unknown) => selector(e2e), { getState: () => e2e }),
}));
const auth = vi.hoisted(() => ({ user: { id: "alice" } }));
vi.mock("../../store/auth", () => ({
  useAuthStore: Object.assign((selector: (value: typeof auth) => unknown) => selector(auth), { getState: () => auth }),
}));
vi.mock("../../api/passkeys", () => ({ passkeysApi: { list: vi.fn(async () => []) } }));
vi.mock("../../auth/passkeys", () => ({
  addPasskey: vi.fn(async () => ({ key_backup: "PKB1:x" })),
  passkeyCancelled: () => false,
  platformPasskeyAvailable: vi.fn(async () => true),
}));
const { addPasskey, platformPasskeyAvailable } = await import("../../auth/passkeys");
const { markFreshLogin, markFreshSignup, signupStepPending } = await import("../../auth/freshLogin");
const { default: PasskeyOffer } = await import("../PasskeyOffer");

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);

beforeEach(() => {
  memory.clear(); vi.clearAllMocks();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it("right after sign-up asks once, as the last step, and holds the tour until answered", async () => {
  markFreshLogin(); markFreshSignup();
  expect(signupStepPending()).toBe(true);
  await act(async () => root.render(createElement(PasskeyOffer)));
  await settle();
  expect(host.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("Последний шаг");
  await act(async () => Simulate.click(button("Входить по Face ID")!));
  await settle();
  expect(addPasskey).toHaveBeenCalledWith("alice");
  expect(host.textContent).toContain("переписка откроется сама");
  await act(async () => Simulate.click(button("Продолжить")!));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(signupStepPending()).toBe(false);
});

it("«Не сейчас» does not come back, and the tour goes on", async () => {
  markFreshLogin(); markFreshSignup();
  await act(async () => root.render(createElement(PasskeyOffer)));
  await settle();
  await act(async () => Simulate.click(button("Не сейчас")!));
  expect(signupStepPending()).toBe(false);
  act(() => root.unmount()); root = createRoot(host);
  markFreshSignup();
  await act(async () => root.render(createElement(PasskeyOffer)));
  await settle();
  expect(host.textContent).toBe("");
  expect(signupStepPending()).toBe(false);
});

it("where Face ID is not available, nothing is shown and the tour is not held", async () => {
  vi.mocked(platformPasskeyAvailable).mockResolvedValueOnce(false);
  markFreshLogin(); markFreshSignup();
  await act(async () => root.render(createElement(PasskeyOffer)));
  await settle();
  expect(host.textContent).toBe("");
  expect(signupStepPending()).toBe(false);
});

it("after an ordinary sign-in it is a quiet banner, not a dialog", async () => {
  markFreshLogin();
  await act(async () => root.render(createElement(PasskeyOffer)));
  await settle();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(host.textContent).toContain("Входить без звонков и кодов?");
});
