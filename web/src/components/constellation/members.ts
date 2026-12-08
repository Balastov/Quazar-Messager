/**
 * Участники Звезды по статусу: «В сети» (в т.ч. «на встрече», «не беспокоить»), «Отошли»,
 * «Не в сети». Внутри группы — по отображаемому имени, иначе по никнейму.
 */
import type { StarMember } from "../../api/stars";
import { presenceText, type PresenceStatus } from "../../utils/presence";
import { compareUsers } from "../../utils/profile";

export type MemberGroupKey = "online" | "away" | "offline";

export interface MemberRow {
  member: StarMember;
  status: PresenceStatus | undefined;
  room: string | undefined;
  /** «в сети», «отошёл(ла) 12 мин назад», «на встрече до 15:00», «был(а) вчера в 21:40». */
  text: string | null;
  isMe: boolean;
}

export interface MemberGroup {
  key: MemberGroupKey;
  title: string;
  rows: MemberRow[];
}

const TITLES: Record<MemberGroupKey, string> = {
  online: "В сети",
  away: "Отошли",
  offline: "Не в сети",
};

export function groupMembers(
  members: StarMember[],
  byId: Record<string, PresenceStatus>,
  myId: string | undefined,
  { rooms, now = new Date() }: { rooms?: ReadonlyMap<string, string>; now?: Date } = {}
): MemberGroup[] {
  const groups: Record<MemberGroupKey, MemberRow[]> = { online: [], away: [], offline: [] };
  for (const member of members) {
    const isMe = member.user.id === myId;
    const room = rooms?.get(member.user.id);
    let status = byId[member.user.id];
    // Участник голосовой комнаты в сети, даже если статус приложения не успел обновиться.
    if ((room !== undefined && status?.status !== "online") || (isMe && !status)) {
      status = { ...status, status: "online", online: true, awaySince: null, lastSeen: null, manual: status?.manual ?? null };
    }
    const key: MemberGroupKey =
      status?.status === "online" ? "online" : status?.status === "away" ? "away" : "offline";
    groups[key].push({ member, status, room, text: presenceText(status, now), isMe });
  }
  const order = (a: MemberRow, b: MemberRow) =>
    compareUsers(a.member.user, b.member.user);
  return (Object.keys(groups) as MemberGroupKey[])
    .filter((key) => groups[key].length > 0)
    .map((key) => ({ key, title: TITLES[key], rows: groups[key].sort(order) }));
}
