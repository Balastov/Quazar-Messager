import {beforeEach, expect, it, vi} from "vitest";

const handlers: ((event: any) => void)[] = [];
vi.mock("../../ws/socket", () => ({socket: {on: (fn: (event: any) => void) => {handlers.push(fn); return () => {};}, onStatus: () => () => {}}}));
const api = vi.hoisted(() => ({list: vi.fn(), read: vi.fn(), readAll: vi.fn()}));
vi.mock("../../api/inbox", () => ({inboxApi: api}));
const notifyInbox = vi.hoisted(() => vi.fn());
vi.mock("../../notifications/notify", () => ({notifyInbox}));
const openChannelLink = vi.hoisted(() => vi.fn());
const jumpTo = vi.hoisted(() => vi.fn());
const openTasks = vi.hoisted(() => vi.fn());
vi.mock("../stars", () => ({useStarsStore: {getState: () => ({openChannelLink, jumpTo, openTasks})}}));
const openMessage = vi.hoisted(() => vi.fn());
vi.mock("../chat", () => ({useChatStore: {getState: () => ({openMessage})}}));
const chatUi = vi.hoisted(() => ({ setTab: vi.fn(), setMobileChatOpen: vi.fn() }));
vi.mock("../ui", () => ({useUiStore: {getState: () => chatUi}}));
const {useInboxStore} = await import("../inbox");

const item = (id: string, read = false) => ({
  id, kind: "booking_invite", title: `Встреча ${id}`, body: "«Переговорная»", created_at: "2026-11-19T10:00:00Z",
  read_at: read ? "2026-11-19T10:05:00Z" : null, data: {star_id: "star", channel_id: "room", booking_id: "b"},
});
const emit = (event: object) => handlers.forEach((fn) => fn(event));

beforeEach(() => {
  vi.clearAllMocks();
  useInboxStore.getState().reset();
});

it("shows a new notification live and raises the counter", () => {
  emit({type: "inbox_new", notification: item("n1"), unread: 1});
  emit({type: "inbox_new", notification: item("n1"), unread: 1});
  expect(useInboxStore.getState().items.map((i) => i.id)).toEqual(["n1"]);
  expect(useInboxStore.getState().unread).toBe(1);
  expect(notifyInbox).toHaveBeenCalledWith({id: "n1", kind: "booking_invite", title: "Встреча n1", body: "«Переговорная»", starId: "star", channelId: "room"});
});

it("opening marks it read, lowers the counter and goes to the room", async () => {
  api.list.mockResolvedValue({items: [item("a"), item("b"), item("c", true)], unread: 2});
  await useInboxStore.getState().load();
  api.read.mockResolvedValue({unread: 1});
  await useInboxStore.getState().open(useInboxStore.getState().items[0]);
  expect(api.read).toHaveBeenCalledWith("a");
  expect(useInboxStore.getState().unread).toBe(1);
  expect(useInboxStore.getState().items[0].read_at).not.toBeNull();
  expect(openChannelLink).toHaveBeenCalledWith("star", "room");
  // Прочитанное ещё раз не уменьшает счётчик.
  api.read.mockResolvedValue({unread: 1});
  await useInboxStore.getState().markRead("a");
  expect(useInboxStore.getState().unread).toBe(1);
});

it("follows reads made on another device", async () => {
  api.list.mockResolvedValue({items: [item("a"), item("b")], unread: 2});
  await useInboxStore.getState().load();
  emit({type: "inbox_read", ids: ["b"], unread: 1});
  expect(useInboxStore.getState().items.find((i) => i.id === "b")!.read_at).not.toBeNull();
  emit({type: "inbox_read", ids: null, unread: 0});
  expect(useInboxStore.getState().items.every((i) => i.read_at)).toBe(true);
  expect(useInboxStore.getState().unread).toBe(0);
});

it("drops notifications the server cleaned up after ten days", async () => {
  api.list.mockResolvedValue({items: [item("a"), item("b")], unread: 2});
  await useInboxStore.getState().load();
  emit({type: "inbox_removed", ids: ["a"], unread: 1});
  expect(useInboxStore.getState().items.map((i) => i.id)).toEqual(["b"]);
  expect(useInboxStore.getState().unread).toBe(1);
});

it("opens the exact reply in a thread without a duplicate toast", async () => {
  const reply = { ...item("reply-event"), kind: "thread_reply",
    data: { star_id: "guest-star", channel_id: "shared-channel", message_id: "reply", thread_id: "root" } };
  emit({ type: "inbox_new", notification: reply, unread: 1 });
  api.read.mockResolvedValue({ unread: 0 });
  await useInboxStore.getState().open(reply);
  expect(jumpTo).toHaveBeenCalledWith({ id: "reply", star_id: "guest-star", channel_id: "shared-channel", thread_id: "root" });
  expect(notifyInbox).not.toHaveBeenCalled();
});

it("opens a personal reminder at the original message", async () => {
  const reminder = { ...item("reminder-event"), kind: "reminder",
    data: { chat_id: "chat", message_id: "message" } };
  api.read.mockResolvedValue({ unread: 0 });
  await useInboxStore.getState().open(reminder);
  expect(chatUi.setTab).toHaveBeenCalledWith("chats");
  expect(chatUi.setMobileChatOpen).toHaveBeenCalledWith(true);
  expect(openMessage).toHaveBeenCalledWith("chat", "message");
});

it("opens the task that was assigned rather than its source channel", async () => {
  const task = { ...item("task-event"), kind: "task_assigned",
    data: { star_id: "work-star", task_id: "task-1" } };
  api.read.mockResolvedValue({ unread: 0 });
  await useInboxStore.getState().open(task);
  expect(openTasks).toHaveBeenCalledWith("work-star", "task-1");
  expect(openChannelLink).not.toHaveBeenCalled();
});

it("paginates unread events even when the last visible item was read elsewhere", async () => {
  const items = Array.from({ length: 30 }, (_, i) => item(String(i)));
  api.list.mockResolvedValueOnce({ items, unread: 31 });
  await useInboxStore.getState().load(true);
  emit({ type: "inbox_read", ids: ["29"], unread: 30 });
  expect(useInboxStore.getState().items).toHaveLength(29);
  api.list.mockResolvedValueOnce({ items: [item("older")], unread: 30 });
  await useInboxStore.getState().loadMore();
  expect(api.list).toHaveBeenLastCalledWith(true, items[29]);
  expect(useInboxStore.getState().items).toContainEqual(item("older"));
});

it("a reminder about a satellite message pops up and its toast opens the message itself", async () => {
  const reminder = {
    id: "r1", kind: "reminder", title: "Напоминание о сообщении", body: "#общий: Сдать отчёт", created_at: "2026-12-16T09:00:00Z",
    read_at: null, data: {star_id: "star", channel_id: "sat", message_id: "m1", thread_id: null},
  };
  emit({type: "inbox_new", notification: reminder, unread: 1});
  expect(notifyInbox).toHaveBeenCalledWith({id: "r1", kind: "reminder", title: "Напоминание о сообщении", body: "#общий: Сдать отчёт", starId: "star", channelId: "sat"});
  api.read.mockResolvedValue({unread: 0});
  await useInboxStore.getState().openLink({notificationId: "r1", starId: "star", channelId: "sat"});
  expect(jumpTo).toHaveBeenCalledWith({id: "m1", star_id: "star", channel_id: "sat", thread_id: null});
  expect(openChannelLink).not.toHaveBeenCalled();
});

it("a reminder about a personal chat message is shown by the chat, not a second time here", () => {
  emit({type: "inbox_new", notification: {
    id: "r2", kind: "reminder", title: "Напоминание о сообщении", body: "", created_at: "2026-12-16T09:00:00Z",
    read_at: null, data: {chat_id: "c", message_id: "m"},
  }, unread: 1});
  expect(notifyInbox).not.toHaveBeenCalled();
});
