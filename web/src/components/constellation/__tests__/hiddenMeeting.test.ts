import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MeetingRecapDialog from "../MeetingRecapDialog";
import RecordingCard from "../RecordingCard";
import { meetingRecapsApi } from "../../../api/meetingRecaps";
import { starsApi, type StarDetail, type StarMessage } from "../../../api/stars";

vi.mock("../../../api/meetingRecaps", () => ({
  meetingRecapsApi: { get: vi.fn(), aiDraft: vi.fn(() => new Promise(() => undefined)), save: vi.fn(), publish: vi.fn() },
}));
vi.mock("../../../api/stars", async (load) => ({
  ...(await load<typeof import("../../../api/stars")>()),
  starsApi: { setRecordingHidden: vi.fn(), fileLink: vi.fn() },
}));

const detail = {
  id: "star", kind: "work", my_role: "member", members: [],
  channels: [
    { id: "room", kind: "planet", name: "Переговорная" },
    { id: "other-room", kind: "planet", name: "Курилка" },
    { id: "general", kind: "satellite", name: "общий" },
  ],
} as unknown as StarDetail;
const view = {
  can_edit: true, hidden: false, can_hide: true, room_id: "room", task_statuses: {}, default_title: "Итоги встречи",
  starts_at: null, ends_at: null,
  recap: { title: "Совет", decisions: "Решили", actions: [], version: 1, published_version: null,
    published_channel_id: null, published_message_id: null },
};
let host: HTMLDivElement, root: Root;

beforeEach(() => {
  vi.clearAllMocks(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("offers the meeting room's Satellite first, but not other rooms", async () => {
  vi.mocked(meetingRecapsApi.get).mockResolvedValue(view as never);
  await act(async () => root.render(createElement(MeetingRecapDialog, { detail, recapId: "rec", onClose: vi.fn() })));
  const options = [...document.querySelectorAll<HTMLOptionElement>("select[aria-label='Спутник для публикации'] option")]
    .map((option) => option.textContent);
  expect(options).toEqual(["Выберите Спутник", "Спутник Комнаты «Переговорная»", "#общий"]);
});

it("closes the recording right away from the recap dialog", async () => {
  vi.mocked(meetingRecapsApi.get).mockResolvedValue(view as never);
  vi.mocked(starsApi.setRecordingHidden).mockResolvedValue({ id: "rec", hidden: true } as never);
  await act(async () => root.render(createElement(MeetingRecapDialog, { detail, recapId: "rec", onClose: vi.fn() })));
  const box = document.querySelector<HTMLInputElement>("input[type=checkbox]")!;
  await act(async () => box.click());
  expect(starsApi.setRecordingHidden).toHaveBeenCalledWith("star", "rec", true);
  expect(document.body.textContent).toContain("Встреча закрыта");
});

it("shows only a stub of a closed meeting to people outside it", async () => {
  const message = {
    id: "m", star_id: "star", channel_id: "room", kind: "recording", text: "Закрытая запись встречи",
    recording: { id: "rec", status: "finished", started_by: "alice", started_at: "2026-12-18T10:00:00Z",
      ended_at: "2026-12-18T11:00:00Z", hidden: true, locked: true },
  } as unknown as StarMessage;
  await act(async () => root.render(createElement(RecordingCard, { message, detail })));
  expect(host.textContent).toContain("Закрытая встреча");
  expect(host.querySelectorAll("button")).toHaveLength(0);
});
