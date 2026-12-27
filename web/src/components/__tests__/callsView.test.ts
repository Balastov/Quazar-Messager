import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CallHistoryItem } from "../../api/types";

const mocks = vi.hoisted(() => ({ audio: vi.fn(), video: vi.fn(), history: [] as unknown[] }));
const user = (id: string, name: string) => ({ user: { id, username: id, display_name: name } });
vi.mock("../InboxBell", () => ({ default: () => null }));
vi.mock("../UserAvatar", () => ({ default: () => null }));
vi.mock("../../store/auth", () => ({ useAuthStore: (pick: (st: unknown) => unknown) => pick({ user: { id: "me" } }) }));
vi.mock("../../store/chat", () => ({ useChatStore: (pick: (st: unknown) => unknown) =>
  pick({ chats: [{ id: "chat", type: "direct", members: [user("me", "Я"), user("anna", "Анна")] }] }) }));
vi.mock("../../store/call", () => ({ useCallStore: (pick: (st: unknown) => unknown) => pick({ history: mocks.history,
  loadHistory: vi.fn(), startAudioCall: mocks.audio, startVideoCall: mocks.video, phase: "idle" }) }));

const { useProfileStore } = await import("../../store/profile");
const { default: CallsView } = await import("../CallsView");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const call = (id: string, out: boolean, status: string, extra: Partial<CallHistoryItem> = {}): CallHistoryItem => ({
  id, chat_id: "chat", caller_id: out ? "me" : "anna", callee_id: out ? "anna" : "me", media: "audio", status,
  started_at: new Date().toISOString(), answered_at: null, ended_at: null, duration_sec: null, ...extra });
let host: HTMLDivElement;
let root: Root;
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!;
const history = () => host.querySelector('section[aria-label="История звонков"]')!;

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.history = [call("1", true, "ended", { duration_sec: 253 }), call("2", false, "missed"), call("3", true, "missed"),
    call("4", false, "rejected"), call("5", false, "busy", { started_at: "2020-03-05T09:00:00Z" })];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(CallsView)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("groups calls by day and describes them in plain words", () => {
  expect([...history().querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["Сегодня", "5 марта 2020 г."]);
  expect([...history().querySelectorAll('svg[role="img"] + span')].map((el) => el.textContent))
    .toEqual(["4 мин", "Пропущен", "Нет ответа", "Вы отклонили", "Вы были заняты"]);
});

it("keeps only calls I did not pick up under «Пропущенные»", async () => {
  await act(async () => button("Пропущенные").click());
  expect([...history().querySelectorAll('svg[role="img"] + span')].map((el) => el.textContent))
    .toEqual(["Пропущен", "Вы были заняты"]);
});

it("offers both an audio and a video call back from the history", async () => {
  await act(async () => history().querySelector<HTMLButtonElement>('button[title="Аудиозвонок"]')!.click());
  await act(async () => history().querySelector<HTMLButtonElement>('button[title="Видеозвонок"]')!.click());
  expect(mocks.audio).toHaveBeenCalledWith("chat", "anna");
  expect(mocks.video).toHaveBeenCalledWith("chat", "anna");
});

it("opens the person's card from the contacts", async () => {
  const contacts = host.querySelector('section[aria-label="Контакты"]')!;
  await act(async () => contacts.querySelector<HTMLButtonElement>('button[title="Карточка: Анна"]')!.click());
  expect(useProfileStore.getState().target).toMatchObject({ userId: "anna", hint: { username: "anna" } });
});
