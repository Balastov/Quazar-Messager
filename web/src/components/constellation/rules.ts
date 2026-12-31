/**
 * Правила Созвездия на клиенте — только чтобы показывать доступные кнопки.
 * Решает всё равно сервер (backend/app/core/stars.py).
 */
import { SaveError } from "../../attachments/file";
import axios from "axios";
import { avatarInitials, displayName } from "../../utils/profile";
import type { MyStarRole, RoomKind, StarChannel, StarDetail, StarKind, StarPerm, StarRole, VoicePresence } from "../../api/stars";
import { roleRank } from "../../store/stars";

export const ROLE_LABEL: Record<MyStarRole, string> = {
  owner: "Владелец",
  admin: "Админ",
  moderator: "Модератор",
  member: "Участник",
  visitor: "Гость по ссылке",
};

export const KIND_LABEL: Record<StarKind, string> = {
  gaming: "Игры",
  work: "Работа",
  guide: "Путеводная",
};

export const ROOM_LABEL: Record<RoomKind, string> = {
  coworking: "Коворкинг",
  meeting: "Переговорная",
  smoking: "Курилка",
  kitchen: "Кухня",
  custom: "Другое",
  lobby: "Зал ожидания",
};

/** Типы комнат, которые можно выбрать (зал ожидания создаётся сам). */
export const SELECTABLE_ROOM_KINDS: RoomKind[] = ["coworking", "meeting", "smoking", "kitchen", "custom"];

/** Подпись права: в рабочих Звёздах — Комнаты, в игровых — Планеты. */
export function permLabel(perm: StarPerm, kind: StarKind | undefined): string {
  const work = kind === "work";
  switch (perm) {
    case "invite":
      return "Приглашать людей";
    case "delete_messages":
      return "Удалять чужие сообщения";
    case "kick":
      return "Выгонять участников";
    case "manage_channels":
      return work ? "Создавать и удалять Спутники и Комнаты" : "Создавать и удалять Спутники и Планеты";
    case "voice_moderate":
      return work ? "Выключать микрофон и выводить из Комнат" : "Выключать микрофон и выводить с Планет";
    case "edit_map":
      return "Редактировать карту офиса";
    case "admit":
      return work
        ? "Впускать в Комнаты «По приглашениям» и входить в них без стука"
        : "Впускать на Планеты «По приглашениям» и отправляться на них без стука";
  }
}

export const PERM_ORDER: StarPerm[] = [
  "invite",
  "delete_messages",
  "kick",
  "manage_channels",
  "voice_moderate",
  "edit_map",
  "admit",
];

/** Участнику можно выдать только приглашения. */
export const MEMBER_GRANTABLE: StarPerm[] = ["invite"];

export const GAMING_LIMITS = { satellite: 3, planet: 5 } as const;

/** Лимит Спутников/Планет игровой Звезды — по Quazar Premium владельца (detail.limits);
 * null — без ограничения (рабочая Звезда или Premium без лимита). */
export function channelLimit(detail: StarDetail, kind: "satellite" | "planet"): number | null {
  if (detail.kind !== "gaming") return null;
  const name = kind === "satellite" ? "gaming_satellites" : "gaming_planets";
  const fromServer = detail.limits?.[name];
  return fromServer === undefined ? GAMING_LIMITS[kind] : fromServer;
}

/** Входит ли канал в лимит: временные Планеты и Зал ожидания — нет (как на сервере). */
export function countsTowardLimit(c: { temporary?: boolean; room_kind?: string | null }): boolean {
  return !c.temporary && c.room_kind !== "lobby";
}

export function can(detail: StarDetail | undefined, perm: StarPerm): boolean {
  return !!detail?.my_permissions.includes(perm);
}

export function outranks(a: MyStarRole, b: MyStarRole): boolean {
  return roleRank(a) > roleRank(b);
}

/** Чужой показ экрана останавливают модератор, админ и владелец — у тех, кто ниже рангом. */
export function canStopScreen(detail: StarDetail, target: StarRole): boolean {
  return roleRank(detail.my_role) >= roleRank("moderator") && outranks(detail.my_role, target);
}

export function canKick(detail: StarDetail, target: StarRole): boolean {
  return can(detail, "kick") && outranks(detail.my_role, target);
}

export function canBan(me: MyStarRole, target: StarRole): boolean {
  return (me === "owner" || me === "admin") && outranks(me, target);
}

/** Роли, которые я могу назначить участнику с ролью target (кроме текущей). */
export function assignableRoles(me: MyStarRole, target: StarRole): Exclude<StarRole, "owner">[] {
  if (!outranks(me, target)) return [];
  const roles: Exclude<StarRole, "owner">[] = me === "owner" ? ["admin", "moderator", "member"] : [];
  if (me === "admin" && target !== "admin") roles.push("moderator", "member");
  return roles.filter((r) => r !== target);
}

export type DoorKind = "open" | "invite" | "personal" | "gathering";

export function doorKind(channel: StarChannel): DoorKind {
  if (channel.kind !== "planet" || channel.room_kind === "lobby") return "open";
  return channel.access === "invite" || channel.access === "personal" || channel.access === "gathering"
    ? channel.access
    : "open";
}

/** Подпись закрытой двери: «личный кабинет», «по приглашениям», «для участников сбора». */
export function doorLabel(kind: DoorKind): string {
  return kind === "personal" ? "личный кабинет" : kind === "gathering" ? "для участников сбора" : "по приглашениям";
}

export interface RoomDoor {
  kind: DoorKind;
  /** Главный в комнате «По приглашениям» (первый вошедший). */
  hostId: string | null;
  /** Можно войти без стука и приглашения. */
  entersFreely: boolean;
  /** Отвечать на стук и звать (звать — находясь в комнате). */
  canAnswer: boolean;
}

/** «Скрывать, кто в комнате»: людей, которых мне не показывают, сервер присылает обезличенными местами. */
export function splitHidden(presence: VoicePresence[]): { shown: VoicePresence[]; hidden: number } {
  const shown = presence.filter((p) => !p.hidden);
  return { shown, hidden: presence.length - shown.length };
}

/** Подпись вместо скрытых людей: «Кто внутри — скрыто». */
export const HIDDEN_PEOPLE_HINT = "Кто внутри, видят только те, кто в комнате, а также владелец, админы и модераторы";

/** Правила двери комнаты для меня. Повторяют backend/app/api/doors.py. */
export function roomDoor(detail: StarDetail, channel: StarChannel, myId: string | undefined): RoomDoor {
  const door = baseDoor(detail, channel, myId);
  // Гостевая ссылка — уже приглашение: по ней входят без стука.
  return detail.room_passes?.[channel.id] ? { ...door, entersFreely: true } : door;
}

function baseDoor(detail: StarDetail, channel: StarChannel, myId: string | undefined): RoomDoor {
  const kind = doorKind(channel);
  const presence = detail.voice?.[channel.id] ?? [];
  const hostId = kind === "invite" ? (presence.find((p) => p.is_host)?.user_id ?? null) : null;
  if (kind === "personal") {
    const isOwner = !!myId && channel.cabinet_owner_id === myId;
    return {
      kind,
      hostId,
      entersFreely: isOwner,
      canAnswer: isOwner || detail.my_role === "owner" || detail.my_role === "admin",
    };
  }
  if (kind === "gathering") {
    // Пустая комната сбора не открывается всем: без стука — записавшиеся и организаторы.
    const admit = can(detail, "admit");
    const organizer = !!myId && (channel.gathering_admins ?? []).includes(myId);
    const signedUp = !!myId && (channel.gathering_members ?? []).includes(myId);
    return { kind, hostId, entersFreely: admit || organizer || signedUp, canAnswer: admit || organizer };
  }
  if (kind === "invite") {
    const admit = can(detail, "admit");
    const othersInside = presence.some((p) => p.user_id !== myId);
    return {
      kind,
      hostId,
      entersFreely: admit || !othersInside,
      canAnswer: admit || (!!myId && hostId === myId),
    };
  }
  return { kind, hostId, entersFreely: true, canAnswer: false };
}

/** Буквы вместо картинки — по тем же правилам, что у аватара человека. */
export function initials(name: string): string {
  return avatarInitials(name);
}

export function apiError(err: unknown, fallback = "Не получилось. Попробуйте ещё раз."): string {
  if (err instanceof SaveError) return err.message;
  if (axios.isAxiosError(err)) {
    const detail = err.response?.data?.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg);
    if (detail && typeof detail === "object" && typeof detail.message === "string") return detail.message;
    if (!err.response) return "Нет связи с сервером";
  }
  return fallback;
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const time = d.toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === today.toDateString()) return time;
  return `${d.toLocaleDateString("ru", { day: "numeric", month: "short" })}, ${time}`;
}

/** Имя того, кто в Комнате: из списка участников, иначе — что прислал сервер (гость, посетитель). */
export function presenceName(detail: StarDetail, p: VoicePresence): string {
  return (
    displayName(detail.members.find((m) => m.user.id === p.user_id)?.user) ??
    (p.guest_name?.trim() || p.name?.trim() || "Участник")
  );
}

export function presenceAvatar(detail: StarDetail, p: VoicePresence): string | null {
  return detail.members.find((m) => m.user.id === p.user_id)?.user.avatar_url ?? p.avatar_url ?? null;
}

function untilText(iso: string): string {
  return new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
}

/** Комната видна мне по гостевой ссылке — до какого времени (текстом), иначе null. */
export function passUntil(detail: StarDetail, channelId: string): string | null {
  const at = detail.room_passes?.[channelId];
  return at ? untilText(at) : null;
}

/** Посетителю: до какого времени действует самая долгая из его ссылок. */
export function latestPass(detail: StarDetail): string | null {
  const all = Object.values(detail.room_passes ?? {}).sort();
  return all.length ? untilText(all[all.length - 1]) : null;
}

/** Сколько человек одновременно показывают экран: в Комнате — двое, на игровой Планете — один. */
export function screenLimit(kind: StarKind): number {
  return kind === "gaming" ? 1 : 2;
}

/** Сколько камер одновременно в одной комнате (так же считает сервер). */
export const MAX_CAMERAS = 9;

/**
 * Комната/Планета, куда можно позвать человека из его профиля: я сейчас в ней (в этой Звезде),
 * он участник Звезды и не внутри, а звать в эту комнату мне можно — как кнопкой «Позвать» в комнате.
 */
export function profileInviteRoom(
  detail: StarDetail | undefined,
  voice: { status: string; starId: string | null; channelId: string | null },
  myId: string | undefined,
  userId: string,
): StarChannel | null {
  if (!detail || !myId || userId === myId || detail.my_role === "visitor") return null;
  if (voice.status === "idle" || voice.starId !== detail.id || !voice.channelId) return null;
  const channel = detail.channels.find((c) => c.id === voice.channelId);
  if (!channel || channel.kind !== "planet") return null;
  if (!detail.members.some((m) => m.user.id === userId)) return null;
  if ((detail.voice?.[channel.id] ?? []).some((p) => p.user_id === userId)) return null;
  const door = roomDoor(detail, channel, myId);
  return door.kind === "open" || door.canAnswer ? channel : null;
}
