import { describe, expect, it } from "vitest";
import type { StarChannel, StarDetail, StarRole } from "../../../api/stars";
import { profileInviteRoom } from "../rules";

const room = (patch: Partial<StarChannel> = {}): StarChannel =>
  ({ id: "room", star_id: "star", kind: "planet", name: "Переговорная", access: "open", room_kind: "meeting", ...patch }) as StarChannel;

const star = (role: StarRole | "visitor", channel: StarChannel, inside: { id: string; host?: boolean }[]) =>
  ({
    id: "star",
    kind: "work",
    my_role: role,
    my_permissions: [],
    channels: [channel, { id: "chat", kind: "text", name: "общий" }],
    members: ["me", "ann", "bob"].map((id) => ({ user: { id }, role: "member" })),
    voice: { [channel.id]: inside.map((p) => ({ user_id: p.id, is_host: !!p.host })) },
  }) as unknown as StarDetail;

const inRoom = { status: "connected", starId: "star", channelId: "room" };

describe("«Позвать» из профиля участника", () => {
  it("зовёт участника Звезды в мою открытую комнату, если его там нет", () => {
    const detail = star("member", room(), [{ id: "me" }]);
    expect(profileInviteRoom(detail, inRoom, "me", "bob")?.id).toBe("room");
  });

  it("не показывается: он уже внутри, это я, он не участник, я посетитель", () => {
    const detail = star("member", room(), [{ id: "me" }, { id: "ann" }]);
    expect(profileInviteRoom(detail, inRoom, "me", "ann")).toBeNull();
    expect(profileInviteRoom(detail, inRoom, "me", "me")).toBeNull();
    expect(profileInviteRoom(detail, inRoom, "me", "stranger")).toBeNull();
    expect(profileInviteRoom(star("visitor", room(), [{ id: "me" }]), inRoom, "me", "bob")).toBeNull();
  });

  it("не показывается, если я не в комнате этой Звезды", () => {
    const detail = star("member", room(), []);
    expect(profileInviteRoom(detail, { status: "idle", starId: null, channelId: null }, "me", "bob")).toBeNull();
    expect(profileInviteRoom(detail, { ...inRoom, starId: "other" }, "me", "bob")).toBeNull();
    expect(profileInviteRoom(undefined, inRoom, "me", "bob")).toBeNull();
  });

  it("в комнату по приглашениям зовёт только главный (или тот, кто впускает)", () => {
    const invite = room({ access: "invite" });
    expect(profileInviteRoom(star("member", invite, [{ id: "ann", host: true }, { id: "me" }]), inRoom, "me", "bob")).toBeNull();
    expect(profileInviteRoom(star("member", invite, [{ id: "me", host: true }]), inRoom, "me", "bob")?.id).toBe("room");
  });
});
