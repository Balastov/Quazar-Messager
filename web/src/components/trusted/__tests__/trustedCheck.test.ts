import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TrustedCheck from "../TrustedCheck";
import type { TrustedAttempt } from "../../../api/trustedPhones";

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const attempt = (method: TrustedAttempt["method"]): TrustedAttempt => ({
  method, token: "t".repeat(43), phone: "+79001112233", call_phone: method === "call" ? "+79863067372" : null,
  expires_at: new Date(Date.now() + 600_000).toISOString(), resend_at: new Date(Date.now() + 60_000).toISOString(),
});

it("a call check says loudly that the trusted number must call, not yours", async () => {
  await act(async () => root.render(createElement(TrustedCheck, {
    attempt: attempt("call"), purpose: "login" as const, check: vi.fn(async () => ({ state: "pending" as const })), onVerified: vi.fn(), onResend: vi.fn(), onRestart: vi.fn(),
  })));
  const warning = host.querySelector("[role=note]");
  expect(warning?.textContent).toContain("Звонить должен доверенный номер, а не ваш!");
  expect(warning?.textContent).toContain("+7 (900) 111-22-33");
  expect(warning?.textContent).toContain("+7 (986) 306-73-72");
  // Ссылки tel: нет: с этого устройства звонить бессмысленно — нужен доверенный телефон.
  expect(host.querySelector("a[href^='tel:']")).toBeNull();
});

it("a bot code is checked once all six digits are typed", async () => {
  const check = vi.fn(async () => ({ state: "verified" as const }));
  const onVerified = vi.fn();
  await act(async () => root.render(createElement(TrustedCheck, {
    attempt: attempt("bot"), purpose: "login" as const, check, onVerified, onResend: vi.fn(), onRestart: vi.fn(),
  })));
  const facts = host.querySelector("[role=note]")?.textContent ?? "";
  for (const word of ["Кому пришёл", "Какой код", "Когда", "Зачем", "Куда передать", "Quazar_Admin_bot", "+7 (900) 111-22-33"]) expect(facts).toContain(word);
  const input = host.querySelector("input")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setValue.call(input, "123 45"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  expect(check).not.toHaveBeenCalled();
  await act(async () => { setValue.call(input, "123 456"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  expect(check).toHaveBeenCalledWith("t".repeat(43), "123456");
  expect(onVerified).toHaveBeenCalled();
});
