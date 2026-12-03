import { expect, it, vi } from "vitest";

vi.mock("../../sounds/starSounds", () => ({ playStarSound: vi.fn(async () => {}) }));
const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k),
});

const { autoRecordRoomName } = await import("../recording");

const event = { star_id: "s1", channel_id: "p1" };
const ready = { voiceStatus: "connected", voiceChannelId: "p1", recording: false, capable: true };
const rooms = (_s: string, c: string) => (c === "p1" ? "Переговорная" : undefined);

it("запись по брони включаю сам, только если я в этой комнате и браузер умеет писать", () => {
  expect(autoRecordRoomName(event, ready, rooms)).toBe("Переговорная");
  expect(autoRecordRoomName(event, { ...ready, voiceChannelId: "p2" }, rooms)).toBeNull();
  expect(autoRecordRoomName(event, { ...ready, voiceStatus: "connecting" }, rooms)).toBeNull();
  expect(autoRecordRoomName(event, { ...ready, capable: false }, rooms)).toBeNull();
  expect(autoRecordRoomName(event, { ...ready, recording: true }, rooms)).toBeNull();
  expect(autoRecordRoomName({ ...event, channel_id: "p9" }, { ...ready, voiceChannelId: "p9" }, rooms)).toBe("Комната");
});
