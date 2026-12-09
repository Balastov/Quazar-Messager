import type { StarBooking, StarDetail } from "../../api/stars";
import { roleRank } from "../../store/stars";

/** «Во время встречи» — как на сервере (backend/app/core/agenda.py): за 15 минут до начала и 30 после конца. */
export const MEETING_EARLY_MS = 15 * 60_000;
export const MEETING_LATE_MS = 30 * 60_000;

export function meetingNow(booking: StarBooking, now = Date.now()): boolean {
  return (
    Date.parse(booking.starts_at) - MEETING_EARLY_MS <= now && now <= Date.parse(booking.ends_at) + MEETING_LATE_MS
  );
}

/** Встреча комнаты, которая идёт сейчас (с запасом до и после), — её повестку видно в комнате. */
export function meetingInRoom(bookings: StarBooking[], channelId: string, now = Date.now()): StarBooking | null {
  const here = bookings
    .filter((b) => b.channel_id === channelId && meetingNow(b, now))
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  // Идущая прямо сейчас важнее той, что вот-вот начнётся или только что кончилась.
  return (
    here.find((b) => Date.parse(b.starts_at) <= now && now < Date.parse(b.ends_at)) ??
    here.find((b) => Date.parse(b.starts_at) > now) ??
    here[here.length - 1] ??
    null
  );
}

export interface AgendaRights {
  /** Править текст целиком. */
  edit: boolean;
  /** Отмечать пункты чек-листа. */
  check: boolean;
}

/** Кто что может с повесткой — подсказка интерфейсу, решает сервер. */
export function agendaRights(
  detail: StarDetail,
  booking: StarBooking,
  myId: string | undefined,
  now = Date.now()
): AgendaRights {
  if (!myId || detail.my_role === "visitor") return { edit: false, check: false };
  const during = meetingNow(booking, now);
  const inRoom = detail.voice?.[booking.channel_id] ?? [];
  const me = inRoom.find((p) => p.user_id === myId);
  const edit =
    booking.created_by === myId || roleRank(detail.my_role) >= roleRank("moderator") || (during && !!me?.is_host);
  return { edit, check: edit || (during && !!me) };
}

const TASK_LINE = /^((?:> ?)*[ \t]*(?:[-*•]|\d{1,4}[.)]) +)\[([ xX])\](.*)$/;

/** Отметить пункт в тексте сразу, не дожидаясь сервера (он сделает то же самое). */
export function setTaskLine(text: string, line: number, checked: boolean): string {
  const lines = text.split("\n");
  const m = TASK_LINE.exec(lines[line] ?? "");
  if (!m) return text;
  lines[line] = `${m[1]}[${checked ? "x" : " "}]${m[3]}`;
  return lines.join("\n");
}

/** Сколько пунктов отмечено: «3 из 5». */
export function taskCount(text: string): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const line of text.split("\n")) {
    const m = TASK_LINE.exec(line);
    if (!m) continue;
    total += 1;
    if (m[2] !== " ") done += 1;
  }
  return { done, total };
}
