// Календарь броней Комнаты: дни и время — московские, на каком бы поясе ни стоял компьютер.
import { create } from "zustand";
import type { StarBooking, StarChannel } from "../../api/stars";

/** Москва круглый год UTC+3, без перевода часов. */
export const MSK_ZONE = "Europe/Moscow";
const MSK_MS = 3 * 60 * 60_000;
export const DAY_MIN = 24 * 60;
/** Рабочее окно: с него открывается неделя, его показывает дневной циферблат и в нём ищем свободное. */
export const WORK_FROM = 8 * 60;
export const WORK_TO = 20 * 60;
/** Шаг, с которым выделяют время. */
export const SNAP = 15;
/** Дольше сервер не примет (MAX_BOOKING), дальше — тоже (BOOK_AHEAD). */
export const MAX_LENGTH = 8 * 60;
export const BOOK_AHEAD_DAYS = 60;

const pad = (n: number) => String(n).padStart(2, "0");

/** Московские дата и время как поля обычного Date: getHours() вернёт московский час. */
export function mskWall(at: string | number | Date): Date {
  const d = new Date(new Date(at).getTime() + MSK_MS);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
}

/** День «ГГГГ-ММ-ДД» по Москве. */
export function mskDay(at: string | number | Date): string {
  return new Date(new Date(at).getTime() + MSK_MS).toISOString().slice(0, 10);
}

/** Момент времени: московский день и минуты от его начала (24:00 — уже следующий день). */
export function mskInstant(day: string, minutes: number): Date {
  return new Date(Date.parse(`${day}T00:00:00Z`) - MSK_MS + minutes * 60_000);
}

/** Минуты от начала московского дня. */
export function mskMinutes(at: string | number | Date): number {
  const d = new Date(new Date(at).getTime() + MSK_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** «9:05», «24:00». */
export function clock(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${pad(Math.round(minutes) % 60)}`;
}

const utc = (day: string) => new Date(`${day}T00:00:00Z`);

export function addDays(day: string, n: number): string {
  const d = utc(day);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function addMonths(day: string, n: number): string {
  const d = utc(day);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, Math.min(d.getUTCDate(), last))).toISOString().slice(0, 10);
}

/** 0 — понедельник … 6 — воскресенье. */
export function dayOfWeek(day: string): number {
  return (utc(day).getUTCDay() + 6) % 7;
}

export function weekOf(day: string): string[] {
  const monday = addDays(day, -dayOfWeek(day));
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** Недели месяца целиком — с хвостами соседних месяцев. */
export function monthOf(day: string): string[] {
  const first = `${day.slice(0, 8)}01`;
  const start = weekOf(first)[0];
  const end = weekOf(addDays(addMonths(first, 1), -1))[6];
  const days: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
  return days;
}

export const dayNumber = (day: string) => Number(day.slice(8));

const format = (day: string, options: Intl.DateTimeFormatOptions) =>
  utc(day).toLocaleDateString("ru-RU", { timeZone: "UTC", ...options });

/** «Среда, 23 декабря». */
export function dayTitle(day: string): string {
  const text = format(day, { weekday: "long", day: "numeric", month: "long" });
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** «23 декабря». */
export const dateTitle = (day: string) => format(day, { day: "numeric", month: "long" });

/** «21–27 декабря», «28 дек. – 3 янв.». */
export function weekTitle(days: string[]): string {
  const [from, to] = [days[0], days[days.length - 1]];
  if (from.slice(0, 7) === to.slice(0, 7)) return `${dayNumber(from)}–${format(to, { day: "numeric", month: "long" })}`;
  const short = (d: string) => format(d, { day: "numeric", month: "short" });
  return `${short(from)} – ${short(to)}`;
}

/** «Декабрь 2026». */
export function monthTitle(day: string): string {
  const month = format(day, { month: "long" });
  return `${month.charAt(0).toUpperCase()}${month.slice(1)} ${day.slice(0, 4)}`;
}

/** «45 мин», «1 ч 30 мин». */
export function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h ? `${h} ч` : "", m || !h ? `${m} мин` : ""].filter(Boolean).join(" ");
}

/** Встреча внутри одного дня: минуты от его начала. Перешедшая полночь видна в обоих днях своей частью. */
export interface Slot {
  booking: StarBooking;
  from: number;
  to: number;
}

export function slotsOf(bookings: StarBooking[], day: string): Slot[] {
  const start = mskInstant(day, 0).getTime();
  return bookings
    .map((booking) => ({
      booking,
      from: Math.max(0, (Date.parse(booking.starts_at) - start) / 60_000),
      to: Math.min(DAY_MIN, (Date.parse(booking.ends_at) - start) / 60_000),
    }))
    .filter((x) => x.to > x.from)
    .sort((a, b) => a.from - b.from);
}

export interface Span {
  from: number;
  to: number;
}

/** С какой минуты дня ещё можно бронировать: 0 — весь день впереди, 24:00 — день прошёл или слишком далеко. */
export function openFrom(day: string, now: number): number {
  const today = mskDay(now);
  if (day < today || day > addDays(today, BOOK_AHEAD_DAYS)) return DAY_MIN;
  return day === today ? Math.ceil(mskMinutes(now) / SNAP) * SNAP : 0;
}

/** Свободное время в пределах окна, не короче четверти часа. */
export function freeSpans(slots: Span[], day: string, now: number, window: Span = { from: WORK_FROM, to: WORK_TO }): Span[] {
  const free: Span[] = [];
  let at = Math.max(window.from, openFrom(day, now));
  for (const slot of [...slots, { from: window.to, to: window.to }]) {
    const end = Math.min(slot.from, window.to);
    if (end - at >= SNAP) free.push({ from: at, to: end });
    at = Math.max(at, slot.to);
  }
  return free;
}

/**
 * Выделение в сетке: from — где нажали, to — где отпустили (минуты дня). Просто нажали — час.
 * Не заходит на соседние встречи, прошедшее время и за 8 часов; null — здесь бронировать нельзя.
 */
export function pickSpan(slots: Span[], day: string, now: number, from: number, to: number): Span | null {
  const open = openFrom(day, now);
  const cell = Math.floor(from / SNAP) * SNAP;
  if (cell < open || cell >= DAY_MIN || slots.some((x) => x.from < cell + SNAP && x.to > cell)) return null;
  const floor = Math.max(open, ...slots.filter((x) => x.to <= cell).map((x) => x.to));
  const ceil = Math.min(DAY_MIN, ...slots.filter((x) => x.from >= cell + SNAP).map((x) => x.from));
  if (Math.abs(to - from) < SNAP / 2) return { from: cell, to: Math.min(cell + 60, ceil) };
  const drop = to > from ? Math.ceil(to / SNAP) * SNAP : Math.floor(to / SNAP) * SNAP;
  const span = to > from ? { from: cell, to: drop } : { from: drop, to: cell + SNAP };
  if (span.to - span.from > MAX_LENGTH) {
    if (to > from) span.to = span.from + MAX_LENGTH;
    else span.from = span.to - MAX_LENGTH;
  }
  return { from: Math.max(floor, span.from), to: Math.min(ceil, span.to) };
}

/** Конец брони с полуночью: сервер и окно брони держат её в одном дне. */
export function endInstant(day: string, to: number): Date {
  return mskInstant(day, to >= DAY_MIN ? DAY_MIN - 1 : to);
}

/** Комнату можно бронировать: рабочая Комната, не зал ожидания и не личный кабинет. */
export function bookable(channel: StarChannel): boolean {
  return channel.kind === "planet" && channel.room_kind !== "lobby" && channel.access !== "personal";
}

export type CalendarMode = "day" | "week" | "month";
const MODE_KEY = "quazar-room-calendar";

function savedMode(): CalendarMode {
  try {
    const mode = localStorage.getItem(MODE_KEY);
    return mode === "day" || mode === "month" ? mode : "week";
  } catch {
    return "week";
  }
}

interface CalendarStore {
  /** Комната, чей календарь открыт вместо неё самой. Ушли в другую — календарь остаётся закрытым. */
  room: string | null;
  mode: CalendarMode;
  open: (room: string) => void;
  close: () => void;
  setMode: (mode: CalendarMode) => void;
}

export const useRoomCalendar = create<CalendarStore>((set) => ({
  room: null,
  mode: savedMode(),
  open: (room) => set({ room }),
  close: () => set({ room: null }),
  setMode: (mode) => {
    set({ mode });
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* Работает и без хранилища. */
    }
  },
}));
