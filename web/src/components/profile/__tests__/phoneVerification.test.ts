import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ setToken: vi.fn(), setUser: vi.fn(), user: { id: "me", phone: "+79160001122", phone_verified_at: null as string | null } }));
vi.mock("../../../store/auth", () => ({ useAuthStore: Object.assign(
  (selector: (state: typeof auth) => unknown) => selector(auth), { getState: () => auth },
) }));
vi.mock("../../../api/phoneVerification", () => ({ phoneVerificationApi: { start: vi.fn(), status: vi.fn(), completeLogin: vi.fn() } }));
vi.mock("../../../api/auth", () => ({ authApi: { providers: vi.fn(), register: vi.fn(), checkUsername: vi.fn(), login: vi.fn(), phoneOptions: vi.fn(), signInMethods: vi.fn(), codeLoginStart: vi.fn(), codeLoginComplete: vi.fn() } }));
vi.mock("../../../api/users", () => ({ usersApi: { me: vi.fn() } }));
vi.mock("../../../auth/reauth", () => ({ reauthCode: () => null }));

const { phoneVerificationApi } = await import("../../../api/phoneVerification");
const { authApi } = await import("../../../api/auth");
const { usersApi } = await import("../../../api/users");
const { default: PhoneVerification } = await import("../PhoneVerification");
const { default: PhoneVerificationSetting } = await import("../PhoneVerificationSetting");
const { default: AuthPage } = await import("../../../pages/AuthPage");
const { default: SignInSettings } = await import("../SignInSettings");

let host: HTMLDivElement, root: Root;
const phone = "+79160001122", token = "test-browser-token".repeat(3);
const pending = () => ({ state: "pending" as const, phone, call_phone: "+79863067372",
  verification_token: token, expires_at: new Date(Date.now() + 300_000).toISOString() });
function button(text: string) {
  const el = [...host.querySelectorAll("button")].find(node => node.textContent?.trim() === text);
  if (!el) throw new Error(`Missing button: ${text}`);
  return el;
}
async function change(selector: string, value: string) {
  const el = host.querySelector<HTMLInputElement>(selector)!;
  expect(el).not.toBeNull();
  await act(async () => { el.value = value; Simulate.change(el); });
}
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); sessionStorage.clear();
  auth.user.phone_verified_at = null;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  vi.mocked(authApi.providers).mockResolvedValue({ yandex: false, phone_verification: true });
  vi.mocked(authApi.phoneOptions).mockResolvedValue({password_login_allowed: false});
  vi.mocked(authApi.checkUsername).mockResolvedValue({ available: true, reason: null });
  vi.mocked(phoneVerificationApi.start).mockImplementation(async () => pending());
  vi.mocked(phoneVerificationApi.status).mockImplementation(async () => ({ ...pending(), verification_token: null, state: "verified" }));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); sessionStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("starts verification only after a click and exposes the provider's dial number", async () => {
  const verified = vi.fn();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValueOnce(undefined);
  await act(async () => root.render(createElement(PhoneVerification, { phone, onVerified: verified })));
  expect(phoneVerificationApi.start).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Позвоните на него с указанного телефона");
  await act(async () => button("Подтвердить телефон звонком").click());
  expect(phoneVerificationApi.start).toHaveBeenCalledWith(phone, false);
  expect(host.querySelector("a")?.getAttribute("href")).toBe("tel:+79863067372");
  expect(host.textContent).toContain("Позвоните с номера");
  expect(host.textContent).toContain("Звонок из России бесплатный");
  expect([...host.querySelectorAll("p")].slice(-3).map(p => p.textContent)).toEqual([
    "Если вы за компьютером, наберите проверочный номер на телефоне.",
    "Робот скажет, что ваш номер подтверждён.",
    "Через 5 секунд вы станете частью Quazar.",
  ]);
  await act(async () => button("Скопировать номер").click());
  expect(copy).toHaveBeenCalledWith("+79863067372");
  expect(host.textContent).toContain("Номер скопирован");
  copy.mockRestore();
  expect(host.textContent).not.toContain("Ждём звонок");
  expect(verified).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(phoneVerificationApi.status).toHaveBeenCalledWith(token, false);
  expect(verified).toHaveBeenCalledWith(token);
  expect(host.textContent).toContain("Телефон подтверждён");
});

it("resumes a pending verification after page reload without creating another paid request", async () => {
  sessionStorage.setItem(`quazar-phone-check:false:${phone}`, JSON.stringify(pending()));
  const verified = vi.fn();
  await act(async () => root.render(createElement(PhoneVerification, { phone, onVerified: verified })));
  expect(host.querySelector("a")?.getAttribute("href")).toBe("tel:+79863067372");
  expect(verified).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(verified).toHaveBeenCalledWith(token);
  expect(phoneVerificationApi.start).not.toHaveBeenCalled();
});

it("never treats a provider error or an expired verification as success", async () => {
  const verified = vi.fn();
  vi.mocked(phoneVerificationApi.status).mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce({ ...pending(), state: "expired" });
  await act(async () => root.render(createElement(PhoneVerification, { phone, onVerified: verified })));
  await act(async () => button("Подтвердить телефон звонком").click());
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(verified).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(8000));
  expect(host.textContent).toContain("Время проверки истекло");
  expect(verified).not.toHaveBeenCalled();
  expect(button("Подтвердить телефон звонком")).toBeDefined();
});

it("ignores a late result for the previous phone and stops polling after unmount", async () => {
  let finish!: (value: ReturnType<typeof pending>) => void;
  vi.mocked(phoneVerificationApi.start).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const verified = vi.fn();
  await act(async () => root.render(createElement(PhoneVerification, { phone, onVerified: verified })));
  await act(async () => button("Подтвердить телефон звонком").click());
  await act(async () => root.render(createElement(PhoneVerification, { phone: "+79160001123", onVerified: verified })));
  await act(async () => finish(pending()));
  expect(host.querySelector("a")).toBeNull();
  await act(async () => root.render(null));
  await act(async () => vi.advanceTimersByTimeAsync(20_000));
  expect(phoneVerificationApi.status).not.toHaveBeenCalled();
  expect(verified).not.toHaveBeenCalled();
});

it("confirms the phone before collecting a nickname and never sends a registration password", async () => {
  vi.mocked(authApi.register).mockResolvedValue({ access_token: "fresh-session", token_type: "bearer" });
  await act(async () => root.render(createElement(MemoryRouter, { future: { v7_startTransition: true, v7_relativeSplatPath: true } }, createElement(AuthPage))));
  await act(async () => button("Создать аккаунт").click());
  expect(host.textContent).toContain("Шаг 1 из 2");
  expect(host.textContent).not.toContain("Пароль для регистрации не нужен");
  expect(host.querySelector('input[type="password"]')).toBeNull();
  expect(host.querySelector('input[autocomplete="username"]')).toBeNull();
  await change('input[type="tel"]', phone);
  await act(async () => button("Подтвердить телефон звонком").click());
  expect(authApi.register).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(host.textContent).toContain("Шаг 2 из 2");
  expect(host.textContent).toContain("Никнейм — обязательно");
  expect(host.textContent).toContain("@anna_ivanova");
  const optionalFields = host.querySelector("fieldset");
  expect(optionalFields?.querySelector("legend")?.textContent).toBe("Необязательные поля");
  expect(optionalFields?.querySelectorAll("input:not([required])")).toHaveLength(3);
  expect(host.textContent).toContain("другие пользователи увидят его в вашем профиле");
  expect(host.textContent).toContain("Настройки → Конфиденциальность");
  expect(host.textContent).toContain("Введите никнейм");
  await change('input[autocomplete="username"]', "new_user");
  expect(host.textContent).toContain("Проверяем никнейм");
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(host.textContent).toContain("Никнейм свободен");
  expect(button("Создать аккаунт").disabled).toBe(true);
  await act(async () => button("Нет").click());
  await act(async () => Simulate.submit(host.querySelector("form")!));
  expect(authApi.register).toHaveBeenCalledWith(expect.objectContaining({ phone, phone_verification_token: token, phone_discoverable: false }));
  expect(authApi.register).toHaveBeenCalledWith(expect.not.objectContaining({password: expect.anything()}));
  expect(auth.setToken).toHaveBeenCalledWith("fresh-session");
});

it("explains a failed nickname lookup and retries without changing the nickname", async () => {
  vi.mocked(authApi.checkUsername).mockRejectedValueOnce(new Error("network unavailable"));
  await act(async () => root.render(createElement(MemoryRouter, { future: { v7_startTransition: true, v7_relativeSplatPath: true } }, createElement(AuthPage))));
  await act(async () => button("Создать аккаунт").click());
  await change('input[type="tel"]', phone);
  await act(async () => button("Подтвердить телефон звонком").click());
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  await act(async () => button("Нет").click());
  await change('input[autocomplete="username"]', "new_user");
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(host.textContent).toContain("Не удалось проверить никнейм");
  expect(button("Создать аккаунт").disabled).toBe(true);
  await act(async () => button("Повторить проверку").click());
  expect(host.textContent).toContain("Проверяем никнейм");
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(authApi.checkUsername).toHaveBeenCalledTimes(2);
  expect(authApi.checkUsername).toHaveBeenLastCalledWith("new_user");
  expect(button("Создать аккаунт").disabled).toBe(false);
});

it("confirms an existing user's number from settings and reloads the updated profile", async () => {
  vi.mocked(usersApi.me).mockResolvedValue({ ...auth.user, phone_verified_at: new Date().toISOString() } as never);
  await act(async () => root.render(createElement(PhoneVerificationSetting)));
  await act(async () => button("Подтвердить телефон звонком").click());
  expect(phoneVerificationApi.start).toHaveBeenCalledWith(phone, true);
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(phoneVerificationApi.status).toHaveBeenCalledWith(token, true);
  expect(auth.setUser).toHaveBeenCalledWith(expect.objectContaining({ phone_verified_at: expect.any(String) }));
});

it("enters a verified account by call and does not offer a password form", async () => {
  vi.mocked(phoneVerificationApi.completeLogin).mockResolvedValue({access_token: "call-session"});
  await act(async () => root.render(createElement(MemoryRouter, {future: {v7_startTransition: true, v7_relativeSplatPath: true}}, createElement(AuthPage))));
  await act(async () => button("Войти").click());
  await change('input[type="tel"]', phone);
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(host.textContent).not.toContain("Войти паролем");
  await act(async () => button("Войти звонком").click());
  expect(phoneVerificationApi.start).toHaveBeenCalledWith(phone, "login");
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(phoneVerificationApi.completeLogin).toHaveBeenCalledWith(token);
  expect(auth.setToken).toHaveBeenCalledWith("call-session");
});

it("keeps call login visible before the phone is complete and enables it only for a full number", async () => {
  await act(async () => root.render(createElement(MemoryRouter, {future: {v7_startTransition: true, v7_relativeSplatPath: true}}, createElement(AuthPage))));
  await act(async () => button("Войти").click());
  expect(button("Войти звонком").disabled).toBe(true);
  expect(host.textContent).toContain("войдите звонком");
  await act(async () => button("Войти звонком").click());
  await change('input[type="tel"]', "+7 (916) 000");
  expect(button("Войти звонком").disabled).toBe(true);
  expect(phoneVerificationApi.start).not.toHaveBeenCalled();
  expect(authApi.phoneOptions).not.toHaveBeenCalled();
  await change('input[type="tel"]', "8 (916) 000-11-22");
  expect(button("Войти звонком").disabled).toBe(false);
  await act(async () => button("Войти звонком").click());
  expect(phoneVerificationApi.start).toHaveBeenCalledWith(phone, "login");
});

it("signs in with a code from Quazar_Admin_bot", async () => {
  vi.mocked(authApi.codeLoginStart).mockResolvedValue({ login_token: token,
    expires_at: new Date(Date.now() + 300_000).toISOString(), resend_at: new Date(Date.now() + 60_000).toISOString() });
  vi.mocked(authApi.codeLoginComplete).mockResolvedValue({ access_token: "session-token", token_type: "bearer" });
  await act(async () => root.render(createElement(MemoryRouter, {future: {v7_startTransition: true, v7_relativeSplatPath: true}}, createElement(AuthPage))));
  await act(async () => button("Войти").click());
  expect(button("Получить код в Quazar").disabled).toBe(true);
  await change('input[type="tel"]', phone);
  await act(async () => button("Получить код в Quazar").click());
  expect(authApi.codeLoginStart).toHaveBeenCalledWith(phone);
  expect(host.textContent).toContain("Quazar_Admin_bot");
  expect(button("Новый код — через 60 с").disabled).toBe(true);
  await change('input[aria-label="Код из сообщения"]', "12 34");
  expect(authApi.codeLoginComplete).not.toHaveBeenCalled();
  await change('input[aria-label="Код из сообщения"]', "12 345");
  expect(authApi.codeLoginComplete).toHaveBeenCalledWith(token, "12345");
  expect(auth.setToken).toHaveBeenCalledWith("session-token");
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(button("Отправить код ещё раз").disabled).toBe(false);
});

it("returns to call login when password access was disabled after checking the login options", async () => {
  vi.mocked(authApi.phoneOptions).mockResolvedValue({password_login_allowed: true});
  vi.mocked(authApi.login).mockRejectedValue({isAxiosError: true, response: {status: 403, data: {
    detail: "Телефон подтверждён. Войдите звонком или через привязанный Яндекс ID",
  }}});
  await act(async () => root.render(createElement(MemoryRouter, {future: {v7_startTransition: true, v7_relativeSplatPath: true}}, createElement(AuthPage))));
  await act(async () => button("Войти").click());
  await change('input[type="tel"]', phone);
  await act(async () => vi.advanceTimersByTimeAsync(300));
  await act(async () => button("Войти паролем — старый аккаунт").click());
  await change('input[type="password"]', "old-password");
  await act(async () => Simulate.submit(host.querySelector("form")!));
  expect(authApi.login).toHaveBeenCalledWith(phone, "old-password");
  expect(host.querySelector('input[type="password"]')).toBeNull();
  expect(button("Войти звонком").disabled).toBe(false);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Войдите звонком");
  expect(host.textContent).not.toContain("Войти паролем — старый аккаунт");
  expect(phoneVerificationApi.start).not.toHaveBeenCalled();
});

it("offers password login only when the server allows it for an unverified old account", async () => {
  vi.mocked(authApi.phoneOptions).mockResolvedValue({password_login_allowed: true});
  await act(async () => root.render(createElement(MemoryRouter, {future: {v7_startTransition: true, v7_relativeSplatPath: true}}, createElement(AuthPage))));
  await act(async () => button("Войти").click());
  await change('input[type="tel"]', phone);
  await act(async () => vi.advanceTimersByTimeAsync(300));
  await act(async () => button("Войти паролем — старый аккаунт").click());
  expect(host.querySelector('input[type="password"]')).not.toBeNull();
  expect(button("Забыл пароль")).toBeDefined();
});

it("hides password settings for confirmed users and requests a fresh proof before linking Yandex", async () => {
  auth.user.phone_verified_at = "2026-11-02T10:00:00Z";
  vi.mocked(authApi.signInMethods).mockResolvedValue({has_password: true, phone_verified_at: auth.user.phone_verified_at,
    password_login_allowed: false, identities: [], providers: {yandex: true}});
  await act(async () => root.render(createElement(SignInSettings)));
  expect(host.textContent).not.toContain("Изменить пароль");
  expect(host.textContent).not.toContain("Задать пароль");
  expect(host.querySelector('input[type="password"]')).toBeNull();
  await act(async () => button("Привязать Яндекс ID").click());
  expect(button("Привязать Яндекс ID").disabled).toBe(true);
  await act(async () => button("Подтвердить телефон звонком").click());
  expect(phoneVerificationApi.start).toHaveBeenCalledWith(phone, "reauth");
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(button("Привязать Яндекс ID").disabled).toBe(false);
});

it("a foreign number gets a Telegram code to type instead of a call, and wrong codes keep the form", async () => {
  const uk = "+447911123456", verified = vi.fn();
  const sent = { state: "pending" as const, method: "telegram" as const, phone: uk, call_phone: null,
    verification_token: token, expires_at: new Date(Date.now() + 300_000).toISOString() };
  vi.mocked(phoneVerificationApi.start).mockResolvedValue(sent);
  vi.mocked(phoneVerificationApi.status).mockRejectedValueOnce(new Error("Неверный код. Осталось попыток: 4"))
    .mockResolvedValueOnce({ ...sent, verification_token: null, state: "verified" });
  await act(async () => root.render(createElement(PhoneVerification, { phone: uk, onVerified: verified })));
  expect(host.textContent).not.toContain("Позвоните на него");
  await act(async () => button("Подтвердить телефон кодом из Telegram").click());
  expect(phoneVerificationApi.start).toHaveBeenCalledWith(uk, false);
  expect(host.querySelector("a[href^='tel:']")).toBeNull();
  expect(host.textContent).toContain("Telegram");
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  expect(phoneVerificationApi.status).not.toHaveBeenCalled();
  await change("input[aria-label='Код из Telegram']", "12-34 5x6");
  await act(async () => button("Подтвердить").click());
  expect(phoneVerificationApi.status).toHaveBeenLastCalledWith(token, false, "123456");
  expect(host.textContent).toContain("Осталось попыток: 4");
  expect(host.querySelector<HTMLInputElement>("input[aria-label='Код из Telegram']")!.value).toBe("");
  expect(host.querySelector("input[aria-label='Код из Telegram']")).not.toBeNull();
  expect(verified).not.toHaveBeenCalled();
  await change("input[aria-label='Код из Telegram']", "654321");
  await act(async () => button("Подтвердить").click());
  expect(phoneVerificationApi.status).toHaveBeenLastCalledWith(token, false, "654321");
  expect(verified).toHaveBeenCalledWith(token);
});

it("a rejected resend keeps the code already sent", async () => {
  const uk = "+447911123456";
  const sent = { state: "pending" as const, method: "telegram" as const, phone: uk, call_phone: null,
    verification_token: token, expires_at: new Date(Date.now() + 300_000).toISOString() };
  vi.mocked(phoneVerificationApi.start).mockResolvedValueOnce(sent)
    .mockRejectedValueOnce(new Error("Слишком много попыток"));
  await act(async () => root.render(createElement(PhoneVerification, { phone: uk, onVerified: vi.fn() })));
  await act(async () => button("Подтвердить телефон кодом из Telegram").click());
  await act(async () => button("Отправить код ещё раз").click());
  expect(host.textContent).toContain("Слишком много попыток");
  expect(host.querySelector("input[aria-label='Код из Telegram']")).not.toBeNull();
});
