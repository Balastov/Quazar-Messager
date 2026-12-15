import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ token: null as string | null, setToken: vi.fn() }));
vi.mock("../../store/auth", () => ({ useAuthStore: Object.assign(
  (selector: (state: typeof auth) => unknown) => selector(auth), { getState: () => auth },
) }));
vi.mock("../../api/auth", () => ({ authApi: {
  yandexExchange: vi.fn(), yandexComplete: vi.fn(), checkUsername: vi.fn(),
  providers: vi.fn().mockResolvedValue({ yandex: true, phone_verification: true }),
} }));
vi.mock("../../api/phoneVerification", () => ({ phoneVerificationApi: { start: vi.fn(), status: vi.fn() } }));

const { authApi } = await import("../../api/auth");
const { default: YandexAuthPage } = await import("../YandexAuthPage");

let host: HTMLDivElement, root: Root;
const profile = { username: "anna_p", phone: "+79161234567", email: null, first_name: "Анна", last_name: null, has_avatar: false };

async function render(code: string) {
  window.location.hash = `#code=${code}`;
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ["/auth/yandex"] },
    createElement(Routes, null, createElement(Route, { path: "/auth/yandex", element: createElement(YandexAuthPage) })))));
  await act(async () => { await Promise.resolve(); });
}
function button(text: string) {
  const el = [...host.querySelectorAll("button")].find(node => node.textContent?.trim() === text);
  if (!el) throw new Error(`Missing button: ${text}\n${host.textContent}`);
  return el;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(authApi.checkUsername).mockResolvedValue({ available: true, reason: null });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("номер из Яндекс ID не проверяем звонком: сразу профиль и регистрация без токена проверки", async () => {
  vi.mocked(authApi.yandexExchange).mockResolvedValue({ status: "register", access_token: null,
    profile: { ...profile, phone_confirmed: true } });
  vi.mocked(authApi.yandexComplete).mockResolvedValue({ access_token: "session", token_type: "bearer" });
  await render("confirmed");
  expect(host.textContent).toContain("Настройте профиль");
  expect(host.textContent).toContain("Номер подтверждён в Яндекс ID");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
  await act(async () => button("Нет").click());
  await act(async () => button("Готово").click());
  expect(authApi.yandexComplete).toHaveBeenCalledWith(expect.objectContaining({
    code: "confirmed", phone: "+79161234567", phone_verification_token: undefined }));
  expect(auth.setToken).toHaveBeenCalledWith("session");
});

it("без подтверждённого Яндексом номера сначала проверка телефона", async () => {
  vi.mocked(authApi.yandexExchange).mockResolvedValue({ status: "register", access_token: null,
    profile: { ...profile, phone: null, phone_taken: true } });
  await render("taken");
  expect(host.textContent).toContain("Подтвердите телефон");
  expect(host.textContent).toContain("уже есть в Quazar");
  expect(host.textContent).not.toContain("Настройте профиль");
});
