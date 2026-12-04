import { describe, expect, it } from "vitest";
import type { AdminUser } from "../../../api/admin";
import { filterUsers, sortUsers } from "../userList";

const user = (patch: Partial<AdminUser>): AdminUser => ({
  id: patch.username ?? "u", username: "user", first_name: null, last_name: null, phone: null, created_at: null,
  last_seen_at: null, is_superuser: false, premium_kind: null, premium_until: null, blocked_at: null, blocked_reason: null,
  online: false, presence: "offline", ...patch,
});
const names = (list: AdminUser[]) => list.map((u) => u.username);

const people = [
  user({ username: "vera", first_name: "Вера", last_name: "Яковлева", created_at: "2026-11-10T00:00:00Z", last_seen_at: "2026-12-01T00:00:00Z" }),
  user({ username: "anna", first_name: "Анна", last_name: "Борисова", created_at: "2026-10-01T00:00:00Z", presence: "online", online: true, premium_kind: "gift" }),
  user({ username: "boris", created_at: "2026-11-20T00:00:00Z", last_seen_at: "2026-11-25T00:00:00Z", premium_kind: "superuser" }),
  user({ username: "zoe", first_name: "Зоя", created_at: null }),
  user({ username: "ivan", first_name: "Иван", created_at: "2026-11-01T00:00:00Z", presence: "away", online: true }),
];

describe("sortUsers", () => {
  it("by registration: earliest first, unknown dates always last", () => {
    expect(names(sortUsers(people, "registered", "asc"))).toEqual(["anna", "ivan", "vera", "boris", "zoe"]);
    expect(names(sortUsers(people, "registered", "desc"))).toEqual(["boris", "vera", "ivan", "anna", "zoe"]);
  });

  it("by name «Имя Фамилия» (no name — last) and by nickname", () => {
    expect(names(sortUsers(people, "name", "asc"))).toEqual(["anna", "vera", "zoe", "ivan", "boris"]);
    expect(names(sortUsers(people, "name", "desc"))).toEqual(["ivan", "zoe", "vera", "anna", "boris"]);
    expect(names(sortUsers(people, "username", "asc"))).toEqual(["anna", "boris", "ivan", "vera", "zoe"]);
  });

  it("by last activity: people in the app now are the most recent, never-seen are last", () => {
    expect(names(sortUsers(people, "activity", "asc"))).toEqual(["boris", "vera", "anna", "ivan", "zoe"]);
    expect(names(sortUsers(people, "activity", "desc"))).toEqual(["anna", "ivan", "vera", "boris", "zoe"]);
  });
});

describe("filterUsers", () => {
  it("presence: several statuses at once; none selected — everyone", () => {
    expect(names(filterUsers(people, new Set(), "all"))).toHaveLength(5);
    expect(names(filterUsers(people, new Set(["online", "away"] as const), "all"))).toEqual(["anna", "ivan"]);
    expect(names(filterUsers(people, new Set(["offline"] as const), "all"))).toEqual(["vera", "boris", "zoe"]);
  });

  it("Premium: with (including the resource owners' own) or without", () => {
    expect(names(filterUsers(people, new Set(), "yes"))).toEqual(["anna", "boris"]);
    expect(names(filterUsers(people, new Set(), "no"))).toEqual(["vera", "zoe", "ivan"]);
    expect(names(filterUsers(people, new Set(["online"] as const), "no"))).toEqual([]);
  });

  it("falls back to the online flag when the server did not send presence", () => {
    const old = user({ username: "old", online: true, presence: undefined });
    expect(names(filterUsers([old], new Set(["online"] as const), "all"))).toEqual(["old"]);
  });
});
