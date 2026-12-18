import {beforeEach, expect, it, vi} from "vitest";

const handlers: ((event: any) => void)[] = [];
const statusHandlers: ((open: boolean) => void)[] = [];
vi.mock("../../ws/socket", () => ({socket: {
  on: (fn: (event: any) => void) => {handlers.push(fn); return () => {};},
  onStatus: (fn: (open: boolean) => void) => {statusHandlers.push(fn); return () => {};},
}}));
const api = vi.hoisted(() => ({list: vi.fn(), set: vi.fn(), cancel: vi.fn()}));
vi.mock("../../api/messages", () => ({remindersApi: api}));
const {useRemindersStore, reminderFor} = await import("../reminders");

const reminder = (id: string, messageId: string, at: string) => ({
  id, kind: "star", chat_id: null, star_id: "s", channel_id: "c", thread_id: null, message_id: messageId,
  remind_at: at, preview: "текст", place: "#общий", star_name: "Звезда",
});

beforeEach(() => {
  vi.clearAllMocks();
  useRemindersStore.getState().reset();
});

it("setting again on the same message moves it instead of adding a second one", async () => {
  api.list.mockResolvedValue([reminder("a", "m1", "2026-12-18T06:00:00Z")]);
  await useRemindersStore.getState().load();
  api.set.mockResolvedValue(reminder("a", "m1", "2026-12-21T06:00:00Z"));
  await useRemindersStore.getState().set({kind: "star", starId: "s", channelId: "c", messageId: "m1"}, new Date("2026-12-21T06:00:00Z"));
  api.set.mockResolvedValue(reminder("b", "m2", "2026-12-17T06:00:00Z"));
  await useRemindersStore.getState().set({kind: "star", starId: "s", channelId: "c", messageId: "m2"}, new Date("2026-12-17T06:00:00Z"));
  const items = useRemindersStore.getState().items;
  expect(items.map((r) => r.id)).toEqual(["b", "a"]);
  expect(reminderFor(items, "m1")!.remind_at).toBe("2026-12-21T06:00:00Z");
  await useRemindersStore.getState().cancel("a");
  expect(api.cancel).toHaveBeenCalledWith("a");
  expect(reminderFor(useRemindersStore.getState().items, "m1")).toBeUndefined();
});

it("follows changes from other devices and after reconnecting", async () => {
  api.list.mockResolvedValue([]);
  statusHandlers.forEach((fn) => fn(true));
  await vi.waitFor(() => expect(useRemindersStore.getState().loaded).toBe(true));
  api.list.mockResolvedValue([reminder("a", "m1", "2026-12-18T06:00:00Z")]);
  handlers.forEach((fn) => fn({type: "reminders_changed"}));
  await vi.waitFor(() => expect(useRemindersStore.getState().items.map((r) => r.id)).toEqual(["a"]));
});
