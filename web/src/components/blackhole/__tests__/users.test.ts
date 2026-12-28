import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AdminUser, AiSettings, StargazerSettings } from "../../../api/admin";

// Настоящий adminApi: allUsers догружает страницы через подменённый users.
const { adminApi } = await import("../../../api/admin");
const { default: BlackHoleView } = await import("../BlackHoleView");

const user = (patch: Partial<AdminUser>): AdminUser => ({
  id: "u", username: "user", first_name: null, last_name: null, phone: "+79990000000", created_at: "2026-11-01T09:30:00Z",
  last_seen_at: null, is_superuser: false, premium_kind: null, premium_until: null, blocked_at: null, blocked_reason: null,
  online: false, ...patch,
});
const ai = (patch: Partial<AiSettings> = {}): AiSettings => ({
  source: "env",
  cloudflare: { account_id: "a".repeat(32), token_hint: "…abcd", token_unreadable: false },
  speech: { provider: "cloudflare", model: "@cf/openai/whisper-large-v3-turbo", ready: true,
    options: [{ provider: "cloudflare", model: "@cf/openai/whisper-large-v3-turbo", label: "Cloudflare Workers AI · Whisper large v3 turbo" }] },
  chat: { provider: "cloudflare", model: "@cf/openai/gpt-oss-120b", ready: true,
    options: [{ provider: "cloudflare", model: "@cf/openai/gpt-oss-120b", label: "Cloudflare Workers AI · gpt-oss-120b" }] },
  ...patch,
});
let host: HTMLDivElement, root: Root;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => {}); };
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === label)!;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.restoreAllMocks();
  for (const key of ["me", "users", "grantPremium"] as const) vi.spyOn(adminApi, key);
  vi.mocked(adminApi.me).mockResolvedValue({ users: 2, online: 1, blocked: 0, stars: 0, chats: 0, messages_today: 0, open_reports: 0, queued_tickets: 0 });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const open = async () => {
  await act(async () => root.render(createElement(BlackHoleView)));
  await flush();
  // Открывается «Обзор»; список людей — в своём разделе.
  await act(async () => button("Пользователи").click());
  await act(async () => { vi.advanceTimersByTime(300); });
  await flush();
};

it("lists every user with nickname, name, registration, last seen and Premium", async () => {
  vi.mocked(adminApi.users).mockResolvedValue([
    user({ id: "a", username: "alice", first_name: "Алиса", last_name: "Иванова", last_seen_at: "2026-11-15T18:05:00Z", premium_kind: "gift", premium_until: null }),
    // Старый аккаунт без номера и без имени.
    user({ id: "b", username: "bob", phone: null, online: true }),
  ]);
  await open();
  const rows = [...host.querySelectorAll("[class*=row]")].map((row) => row.textContent ?? "");
  const alice = rows.find((text) => text.includes("@alice"))!;
  expect(alice).toContain("Алиса Иванова");
  expect(alice).toContain(`Регистрация: ${new Date("2026-11-01T09:30:00Z").toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}`);
  expect(alice).toContain(`В сети: ${new Date("2026-11-15T18:05:00Z").toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}`);
  expect(alice).toContain("Premium выдан, бессрочно");
  const bob = rows.find((text) => text.includes("@bob"))!;
  expect(bob).toContain("имя не указано");
  expect(bob).toContain("В сети: сейчас");
  expect(bob).toContain("Premium нет");
  expect(host.textContent).toContain("Всего: 2");
});

it("loads the list page by page until the end", async () => {
  const many = Array.from({ length: 200 }, (_, i) => user({ id: `p${i}`, username: `user${String(i).padStart(3, "0")}` }));
  vi.mocked(adminApi.users).mockImplementation(async ({ offset = 0 }) => (offset === 0 ? many : [user({ id: "last", username: "zed" })]));
  await open();
  expect(vi.mocked(adminApi.users).mock.calls.map(([params]) => params.offset)).toEqual([0, 200]);
  expect(host.textContent).toContain("Всего: 201");
  expect(host.textContent).toContain("@zed");
});

it("saves the server-wide recording switch from the settings tab", async () => {
  vi.mocked(adminApi.users).mockResolvedValue([]);
  const tracks = { enabled: false, capture_unavailable_reason: null, transcription_unavailable_reason: "Модель Silero недоступна." };
  vi.spyOn(adminApi, "settings").mockResolvedValue({ recording_tracks: tracks, ai: ai() });
  const save = vi.spyOn(adminApi, "setRecordingTracks").mockResolvedValue({ ...tracks, enabled: true });

  await open();
  await act(async () => button("Настройки сервера").click());
  const toggle = host.querySelector<HTMLInputElement>('[role="switch"]')!;
  expect(toggle.checked).toBe(false);
  expect(toggle.disabled).toBe(false);
  expect(host.textContent).toContain("Модель Silero недоступна.");
  await act(async () => toggle.click());
  expect(save).toHaveBeenCalledWith(true);
  expect(toggle.checked).toBe(true);
  expect(host.textContent).toContain("Запись дорожек включена.");
});

it("explains why the recording switch cannot be enabled before deployment", async () => {
  vi.mocked(adminApi.users).mockResolvedValue([]);
  vi.spyOn(adminApi, "settings").mockResolvedValue({ recording_tracks: {
    enabled: false, capture_unavailable_reason: "Серверный рекордер не установлен.", transcription_unavailable_reason: null,
  }, ai: ai() });

  await open();
  await act(async () => button("Настройки сервера").click());
  expect(host.querySelector<HTMLInputElement>('[role="switch"]')?.disabled).toBe(true);
  expect(host.textContent).toContain("Серверный рекордер не установлен.");
});

it("AI keys: taken from the environment until saved, the key is never shown, checks report time", async () => {
  vi.mocked(adminApi.users).mockResolvedValue([]);
  const tracks = { enabled: false, capture_unavailable_reason: null, transcription_unavailable_reason: null };
  vi.spyOn(adminApi, "settings").mockResolvedValue({ recording_tracks: tracks, ai: ai() });
  const save = vi.spyOn(adminApi, "setAi").mockResolvedValue(ai({ source: "server", cloudflare: { account_id: "a".repeat(32), token_hint: "…wxyz", token_unreadable: false } }));
  const check = vi.spyOn(adminApi, "checkAi").mockResolvedValue({ seconds: 2.4, reply: "Готово" });

  await open();
  await act(async () => button("Настройки сервера").click());
  expect(host.textContent).toContain("из переменных окружения сервера");
  const tokenInput = host.querySelector<HTMLInputElement>('input[type="password"]')!;
  expect(tokenInput.value).toBe("");
  expect(tokenInput.placeholder).toContain("…abcd");
  // Пока ключи из окружения, сохранить можно и без изменений.
  expect(button("Сохранить").disabled).toBe(false);
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(tokenInput, "panel-token-0123456789wxyz");
    tokenInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // С несохранёнными изменениями «Проверить» ждёт сохранения.
  expect(button("Проверить").disabled).toBe(true);
  await act(async () => button("Сохранить").click());
  await flush();
  expect(save).toHaveBeenCalledWith({
    cloudflare: { account_id: "a".repeat(32), api_token: "panel-token-0123456789wxyz" },
    speech: { provider: "cloudflare", model: "@cf/openai/whisper-large-v3-turbo" },
    chat: { provider: "cloudflare", model: "@cf/openai/gpt-oss-120b" },
  });
  expect(tokenInput.value).toBe("");
  expect(tokenInput.placeholder).toContain("…wxyz");
  expect(button("Сохранить").disabled).toBe(true);
  const [, chatCheck] = [...host.querySelectorAll<HTMLButtonElement>("button")].filter((node) => node.textContent === "Проверить");
  await act(async () => chatCheck.click());
  await flush();
  expect(check).toHaveBeenCalledWith("chat");
  expect(host.textContent).toContain("Работает: ответ за 2,4 с — «Готово»");
});

it("saves Stargazer's own key and routing and clears the key field", async () => {
  vi.mocked(adminApi.users).mockResolvedValue([]);
  const initial: StargazerSettings = {
    revision: 1, primary: null, backup: null,
    providers: [
      { id: "brovibe", label: "BroVibe", model: "pilot", key_saved: false },
      { id: "openai", label: "OpenAI", model: "reserve", key_saved: true },
    ],
  };
  vi.spyOn(adminApi, "settings").mockResolvedValue({
    recording_tracks: { enabled: false, capture_unavailable_reason: null, transcription_unavailable_reason: null },
    ai: ai(), stargazer: initial,
  });
  const save = vi.spyOn(adminApi, "setStargazer").mockResolvedValue({
    ...initial, revision: 2, primary: "brovibe", backup: "openai",
    providers: initial.providers.map((provider) => ({ ...provider, key_saved: true })),
  });
  await open();
  await act(async () => button("Настройки сервера").click());
  const panel = host.querySelector('section[aria-labelledby="server-stargazer-title"]')!;
  const key = panel.querySelector<HTMLInputElement>('input[type="password"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(key, "pilot-key");
    key.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const [, primary, backup] = [...panel.querySelectorAll("select")];
  await act(async () => { primary.value = "brovibe"; primary.dispatchEvent(new Event("change", { bubbles: true })); });
  expect([...backup.options].map((option) => option.value)).toEqual(["", "openai"]);
  await act(async () => { backup.value = "openai"; backup.dispatchEvent(new Event("change", { bubbles: true })); });
  await act(async () => button("Сохранить настройки Звездочёта").click());
  expect(save).toHaveBeenCalledWith({ revision: 1, primary: "brovibe", backup: "openai",
    providers: { brovibe: { model: "pilot", api_key: "pilot-key", remove_key: false } } });
  expect(key.value).toBe("");
  expect(key.placeholder).toBe("Ключ сохранён");
});

it("gifts Premium for a month, a year or forever", async () => {
  vi.mocked(adminApi.users).mockResolvedValue([user({ id: "a", username: "alice" })]);
  vi.mocked(adminApi.grantPremium).mockResolvedValue(user({ id: "a", username: "alice", premium_kind: "gift", premium_until: "2027-11-16T10:00:00Z" }));
  await open();
  await act(async () => button("Выдать Premium").click());
  expect(["1 месяц", "1 год", "Бессрочно"].map((label) => !!button(label))).toEqual([true, true, true]);
  await act(async () => button("1 год").click());
  await flush();
  expect(adminApi.grantPremium).toHaveBeenCalledWith("a", 12);
  expect(host.textContent).toContain("Premium выдан до 16 ноября 2027");
});

const order = () => [...host.querySelectorAll("div[class*=row]")].map((row) => /@(\w+)/.exec(row.textContent ?? "")?.[1]);
const pick = async (label: string, value: string) => {
  const select = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  await act(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
};

it("sorts by registration (earliest on top) by default; order, status and Premium filters", async () => {
  vi.mocked(adminApi.users).mockResolvedValue([
    user({ id: "c", username: "carol", created_at: "2026-11-20T00:00:00Z", presence: "away", online: true }),
    user({ id: "a", username: "alice", created_at: "2026-10-01T00:00:00Z", premium_kind: "gift" }),
    user({ id: "b", username: "bob", created_at: "2026-11-05T00:00:00Z", presence: "online", online: true }),
  ]);
  await open();
  expect(order()).toEqual(["alice", "bob", "carol"]);
  expect(host.textContent).toContain("Сначала самые ранние");
  await act(async () => button("Сначала самые ранние").click());
  expect(order()).toEqual(["carol", "bob", "alice"]);
  await pick("Сортировка", "username");
  expect(order()).toEqual(["alice", "bob", "carol"]);
  expect(host.textContent).toContain("А → Я");
  // Активность: сверху те, кто активен недавно (в сети, потом отошёл, потом по времени ухода).
  await pick("Сортировка", "activity");
  expect(order()).toEqual(["bob", "carol", "alice"]);
  expect(host.textContent).toContain("Сначала недавно активные");

  const chip = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find((b) => b.textContent?.includes(label))!;
  await act(async () => chip("В сети").click());
  await act(async () => chip("Отошёл").click());
  expect(order()).toEqual(["bob", "carol"]);
  expect(chip("В сети").getAttribute("aria-pressed")).toBe("true");
  expect(host.textContent).toContain("Найдено: 2");
  await act(async () => chip("В сети").click());
  expect(order()).toEqual(["carol"]);
  await act(async () => chip("Отошёл").click());
  await pick("Premium", "yes");
  expect(order()).toEqual(["alice"]);
  await pick("Premium", "no");
  expect(order()).toEqual(["bob", "carol"]);
});

it("Stars: a resource owner joins any Star without an invite", async () => {
  const { starsApi } = await import("../../../api/stars");
  vi.spyOn(adminApi, "stars").mockResolvedValue([
    { id: "s1", name: "Чужая", kind: "work", owner_id: "o", owner_name: "olga", member_count: 3, created_at: "2026-11-01T00:00:00Z", i_am_member: false },
    { id: "s2", name: "Своя", kind: "gaming", owner_id: "me", owner_name: "me", member_count: 1, created_at: "2026-11-01T00:00:00Z", i_am_member: true },
  ]);
  const join = vi.spyOn(starsApi, "joinAsSuperuser").mockResolvedValue({ id: "s1", name: "Чужая", kind: "work", members: [], channels: [] } as never);
  await open();
  await act(async () => button("Звёзды").click());
  await act(async () => { vi.advanceTimersByTime(300); });
  await flush();
  const rows = [...host.querySelectorAll("[class*=row]")];
  expect(rows[1].textContent).not.toContain("Вступить");
  await act(async () => button("Вступить").click());
  await flush();
  expect(join).toHaveBeenCalledWith("s1");
  expect(host.querySelectorAll("[class*=row]")[0].textContent).toContain("вы участник");
  expect(button("Вступить")).toBeUndefined();
});

it("blocks a user from its own dialog, without window.prompt; cancel does nothing", async () => {
  const prompt = vi.fn();
  vi.stubGlobal("prompt", prompt);
  vi.mocked(adminApi.users).mockResolvedValue([user({ id: "a", username: "alice" })]);
  const block = vi.spyOn(adminApi, "block").mockResolvedValue(
    user({ id: "a", username: "alice", blocked_at: "2026-12-26T06:00:00Z", blocked_reason: "Спам" }));
  await open();
  // Редкие действия спрятаны за «⋯».
  expect(button("Заблокировать")).toBeUndefined();
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Ещё действия: @alice"]')!.click());
  await act(async () => button("Заблокировать").click());
  await act(async () => button("Отмена").click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(block).not.toHaveBeenCalled();

  await act(async () => button("Заблокировать").click());
  const dialog = document.querySelector('[role="dialog"]')!;
  const input = dialog.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, " Спам ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  await flush();
  expect(block).toHaveBeenCalledWith("a", "Спам");
  expect(prompt).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(button("Разблокировать")).toBeDefined();
});

it("opens with an overview: what is waiting, numbers, and tiles that lead to their sections", async () => {
  vi.mocked(adminApi.me).mockResolvedValue({ users: 148, online: 23, blocked: 1, stars: 19, chats: 312, messages_today: 5, open_reports: 0, queued_tickets: 3, unread_tickets: 1 });
  vi.spyOn(adminApi, "tickets").mockResolvedValue([]);
  await act(async () => root.render(createElement(BlackHoleView)));
  await flush();
  expect(host.querySelector('[data-hole="overview"]')!.getAttribute("aria-current")).toBe("page");
  expect(host.textContent).toContain("3 в очереди");
  expect(host.textContent).toContain("Всё разобрано");
  // Непрочитанное обращение — зелёное число в списке разделов.
  expect(host.querySelector('[data-hole="tickets"]')!.getAttribute("data-fresh")).toBe("true");
  expect(host.querySelector('[data-hole="reports"]')!.getAttribute("data-fresh")).toBeNull();
  const tile = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Обращения3 в очереди")!;
  await act(async () => tile.click());
  await flush();
  expect(host.querySelector('[data-hole="tickets"]')!.getAttribute("aria-current")).toBe("page");
  expect(adminApi.tickets).toHaveBeenCalled();
});
