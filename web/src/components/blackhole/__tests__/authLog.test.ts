import { describe, expect, it } from "vitest";
import type { AdminRoomVisit, AuthEvent } from "../../../api/admin";
import { timeline } from "../AuthLog";

const event = (id: string, at: string): AuthEvent => ({
  id, at, event: "login", reason: "password", label: "Пароль", detail: null, session_id: null, ip: null,
  user_agent: null, client: "web", path: null,
});
const visit = (id: string, joined_at: string): AdminRoomVisit => ({
  id, star_id: "s", star_name: "Офис", star_kind: "work", channel_id: "c", channel_name: "Переговорная",
  joined_at, left_at: null, end_reason: null, end_label: "", end_detail: null, visitor: false,
});

describe("журнал человека в «Чёрной дыре»", () => {
  it("вплетает посещения комнат во входы по времени, новые сверху", () => {
    const merged = timeline(
      [event("login-1", "2026-11-21T09:00:00Z"), event("login-2", "2026-11-21T12:00:00Z")],
      [visit("room-1", "2026-11-21T10:30:00Z")],
    );
    expect(merged.map((e) => e.auth?.id ?? e.visit?.id)).toEqual(["login-2", "room-1", "login-1"]);
  });
});
