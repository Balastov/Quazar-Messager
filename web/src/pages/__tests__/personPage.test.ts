import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PersonState } from "../../api/person";

const memory = new Map<string, string>(), tab = new Map<string, string>();
const storage = (map: Map<string, string>) => ({
  getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v),
  removeItem: (k: string) => void map.delete(k),
});
vi.stubGlobal("localStorage", storage(memory));
vi.stubGlobal("sessionStorage", storage(tab));
vi.mock("../../api/client", () => ({ http: { get: vi.fn(), post: vi.fn(), put: vi.fn(async () => ({})), defaults: { headers: { common: {} } }, interceptors: { response: { use: vi.fn() }, request: { use: vi.fn() } } } }));
const { http } = await import("../../api/client");
const { default: PersonPage } = await import("../PersonPage");
const { mergePage } = await import("../GuestChat");

const KEY = { identity: "guest-p1", secret: "s" };
const SAVED = "quazar-visit:star";
const saved = (...names: string[]) => memory.set(SAVED, JSON.stringify(names.map((name, i) => ({ identity: `guest-p${i + 1}`, secret: "s", name }))));
let state: PersonState;
let calls: string[];
let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  memory.clear();
  tab.clear();
  calls = [];
  state = { star_name: "Английский", teacher_name: "Анна", approved: true, name: "Соня", status: "idle", channel_id: null, busy: false,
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
const open = async (known_as: string | null = null) => {
  vi.mocked(http.get).mockResolvedValue({ data: { star_name: "Английский", teacher_name: "Анна", star_id: "star", known_as } });
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ["/visit/abc"] },
    createElement(Routes, null, createElement(Route, { path: "/visit/:code", element: createElement(PersonPage) })))));
  await tick(1);
};

const introduce = async (name: string) => {
  const input = box.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await tick(1);
};
const opened = () => vi.mocked(http.post).mock.calls.filter(([url]) => url.endsWith("/device")).slice(-1)[0]?.[1];

it("незнакомый называет имя, сразу ждёт и до решения не видит ни чата, ни доски", async () => {
  state = { ...state, approved: false, name: "Папа", rooms: [] };
  await open();
  expect(calls).toEqual([]); // просто открыть ссылку — ещё не прийти
  await introduce("Папа");
  expect(opened()).toEqual({ name: "Папа", other: false });
  expect(box.textContent).toContain("Вы в Очереди");
  expect(box.textContent).toContain("скоро решит");
  expect(box.textContent).not.toMatch(/Чат и файлы|Доска/);
  expect(calls.some((c) => c.includes("/chat"))).toBe(false);
  // Учитель записал иначе — запоминаем его имя.
  state = { ...state, approved: true, name: "Соня" };
  await tick(3100);
  expect(JSON.parse(memory.get(SAVED)!)).toEqual([{ ...KEY, name: "Соня" }]);
});

it("знакомого переспрашивает и до ответа ничего не открывает; «Войти» не говорит, кто у учителя", async () => {
  saved("Соня");
  await open();
  expect(box.textContent).toContain("Вы Соня?");
  expect(calls).toEqual([]);
  await press("Да, это я");
  await press("Войти");
  expect(box.textContent).toContain("Вы в Очереди");
  expect(box.textContent).toContain("Учитель пока занят");
});

it("общий планшет: «Это не я» — знакомимся заново, а потом выбираем, кто пришёл", async () => {
  saved("Соня");
  await open("Соня");
  await press("Это не я");
  state = { ...state, approved: false, name: "Петя", rooms: [] };
  vi.mocked(http.post).mockImplementationOnce(async (url: string) => { calls.push(url); return { data: { identity: "guest-p2", secret: "t" } }; });
  await introduce("Петя");
  expect(opened()).toEqual({ name: "Петя", other: true });
  expect(JSON.parse(memory.get(SAVED)!).map((p: { name: string }) => p.name)).toEqual(["Петя", "Соня"]);
  await act(async () => root.unmount());
  root = createRoot(box);
  tab.clear();
  await open("Петя");
  expect(box.textContent).toContain("Кто пришёл?");
  expect([...box.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Петя", "Соня", "Меня здесь нет"]);
});

it("браузер стёр ключ, но сервер узнал — имя заново не спрашиваем", async () => {
  await open("Соня");
  await press("Да, это я");
  expect(opened()).toEqual({ name: "", other: false });
  expect(box.textContent).toContain("Ваша Комната");
});

it("устройство отвязали — знакомимся заново", async () => {
  saved("Соня");
  tab.set(SAVED, KEY.identity); // обновили страницу: в этой вкладке уже ответили
  await open();
  expect(box.textContent).toContain("Ваша Комната");
  vi.mocked(http.post).mockRejectedValueOnce(Object.assign(new Error(), { isAxiosError: true, response: { status: 410 } }));
  await tick(3100);
  expect(box.textContent).toContain("Попроситься к учителю");
  expect(memory.get(SAVED)).toBe("[]");
});

it("пропало место в Очереди — просится снова сама; «Не ждать» — больше нет", async () => {
  saved("Соня");
  await open();
  await press("Да, это я");
  await press("Войти");
  state = { ...state, status: "idle", channel_id: null };
  await tick(3100);
  expect(calls.filter((c) => c.endsWith("/knock"))).toHaveLength(2);
  await press("Не ждать");
  await tick(6100);
  expect(calls.filter((c) => c.endsWith("/knock"))).toHaveLength(2);
  expect(box.textContent).not.toContain("Вы в Очереди");
});

it("новая страница чата убирает удалённое и не трогает загруженное раньше", () => {
  const m = (id: string, at: string) => ({ id, created_at: at }) as Parameters<typeof mergePage>[0][number];
  const shown = [m("a", "1"), m("b", "2"), m("c", "3")];
  expect(mergePage(shown, [m("b", "2"), m("d", "4")], true).map((x) => x.id)).toEqual(["a", "b", "d"]);
  expect(mergePage(shown, [m("c", "3")], false).map((x) => x.id)).toEqual(["c"]);
});
