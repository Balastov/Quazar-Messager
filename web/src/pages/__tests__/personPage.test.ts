import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PersonState } from "../../api/person";

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
});
vi.mock("../../api/client", () => ({ http: { get: vi.fn(), post: vi.fn(), put: vi.fn(async () => ({})), defaults: { headers: { common: {} } }, interceptors: { response: { use: vi.fn() }, request: { use: vi.fn() } } } }));
const { http } = await import("../../api/client");
const { default: PersonPage } = await import("../PersonPage");
const { mergePage } = await import("../GuestChat");

const KEY = { identity: "guest-p1", secret: "s" };
let state: PersonState;
let calls: string[];
let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  memory.clear();
  calls = [];
  state = { code: "abc", star_name: "Английский", teacher_name: "Анна", approved: true, name: "Соня", status: "idle", channel_id: null, busy: false,
    rooms: [{ channel_id: "room", others: [], starts_at: null, ends_at: null }] };
  vi.mocked(http.post).mockImplementation(async (url: string) => {
    calls.push(url);
    if (url.endsWith("/device")) return { data: KEY };
    if (url.endsWith("/state")) return { data: state };
    if (url.endsWith("/knock")) { state = { ...state, status: "waiting", channel_id: state.approved ? "room" : null, busy: true }; return { data: state }; }
    if (url.endsWith("/leave")) { state = { ...state, status: "idle", channel_id: null }; return { data: undefined }; }
    if (url.endsWith("/chat")) return { data: { messages: [], more: false } };
    throw new Error(url);
  });
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
});

const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const press = async (text: string) => {
  const button = [...document.querySelectorAll("button")].find((b) => b.textContent === text);
  expect(button, text).toBeTruthy();
  await act(async () => { button!.click(); });
  await tick(1);
};
const open = async (fresh: boolean) => {
  vi.mocked(http.get).mockResolvedValue({ data: { star_name: "Английский", teacher_name: "Анна", fresh } });
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ["/visit/abc"] },
    createElement(Routes, null, createElement(Route, { path: "/visit/:code", element: createElement(PersonPage) })))));
  await tick(1);
};

it("первое устройство запоминает без имени, «Войти» ставит в Очередь и не говорит, кто у учителя", async () => {
  await open(true);
  expect(calls).toEqual([]); // просто открыть ссылку — ещё не прийти
  await press("Открыть мою Комнату");
  expect(JSON.parse(memory.get("quazar-visit:abc")!)).toEqual(KEY);
  await press("Войти");
  expect(box.textContent).toContain("Вы в Очереди");
  expect(box.textContent).toContain("Учитель пока занят");
});

it("пропало место в Очереди — просится снова сама; «Не ждать» — больше нет", async () => {
  memory.set("quazar-visit:abc", JSON.stringify(KEY));
  await open(true);
  await press("Войти");
  state = { ...state, status: "idle", channel_id: null };
  await tick(3100);
  expect(calls.filter((c) => c.endsWith("/knock"))).toHaveLength(2);
  await press("Не ждать");
  await tick(6100);
  expect(calls.filter((c) => c.endsWith("/knock"))).toHaveLength(2);
  expect(box.textContent).not.toContain("Вы в Очереди");
});

it("новое устройство не видит ни чата, ни доски, пока учитель не решил", async () => {
  memory.set("quazar-visit:abc", JSON.stringify(KEY));
  state = { ...state, approved: false, name: "Папа", rooms: [], status: "waiting" };
  await open(false);
  expect(box.textContent).toContain("скоро решит");
  expect(box.textContent).not.toContain("Чат и файлы");
  expect(box.textContent).not.toContain("Доска");
  expect(calls.some((c) => c.includes("/chat"))).toBe(false);
});

it("учитель выдал свою ссылку — ключ переезжает на неё, чужая его забывает", async () => {
  memory.set("quazar-visit:abc", JSON.stringify(KEY));
  state = { ...state, code: "own" };
  await open(false);
  expect(memory.has("quazar-visit:abc")).toBe(false);
  expect(JSON.parse(memory.get("quazar-visit:own")!)).toEqual(KEY);
});

it("новая страница чата убирает удалённое и не трогает загруженное раньше", () => {
  const m = (id: string, at: string) => ({ id, created_at: at }) as Parameters<typeof mergePage>[0][number];
  const shown = [m("a", "1"), m("b", "2"), m("c", "3")];
  expect(mergePage(shown, [m("b", "2"), m("d", "4")], true).map((x) => x.id)).toEqual(["a", "b", "d"]);
  expect(mergePage(shown, [m("c", "3")], false).map((x) => x.id)).toEqual(["c"]);
});
