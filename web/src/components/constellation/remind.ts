/** Когда напоминать о брони или сборе: минуты до начала, 0 — в момент начала. null на сервере — как обычно. */
export type Remind = number[] | null;

/** «Как обычно» — то же, что делает сервер без своего набора (backend/app/core/event_reminders.py). */
export const BOOKING_REMIND = [10, 0];
export const LFG_REMIND = [0];
export const REMIND_PRESETS = [1440, 60, 10, 0];
export const REMIND_MAX_COUNT = 10;

export type RemindUnit = "minutes" | "hours" | "days";
/** Не раньше чем за 30 дней. */
export const REMIND_UNITS: Record<RemindUnit, { minutes: number; max: number }> = {
  minutes: { minutes: 1, max: 1440 },
  hours: { minutes: 60, max: 720 },
  days: { minutes: 1440, max: 30 },
};

export function pluralOf(n: number, one: string, few: string, many: string): string {
  const tens = n % 100;
  const last = n % 10;
  if (last === 1 && tens !== 11) return one;
  return last >= 2 && last <= 4 && (tens < 12 || tens > 14) ? few : many;
}

/** «За сутки», «За 2 дня», «За 1 час», «За 1 ч 30 мин», «В момент начала». */
export function remindLabel(minutes: number): string {
  if (minutes === 0) return "В момент начала";
  if (minutes === 1440) return "За сутки";
  if (minutes % 1440 === 0) return `За ${minutes / 1440} ${pluralOf(minutes / 1440, "день", "дня", "дней")}`;
  if (minutes % 60 === 0) return `За ${minutes / 60} ${pluralOf(minutes / 60, "час", "часа", "часов")}`;
  if (minutes > 60) return `За ${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
  return `За ${minutes} ${pluralOf(minutes, "минуту", "минуты", "минут")}`;
}

export function sortRemind(list: number[]): number[] {
  return [...new Set(list)].sort((a, b) => b - a);
}

/** «за сутки, за 1 час и в момент начала»; пустой набор — «не напоминать». */
export function describeRemind(value: Remind | undefined, usual: number[]): string {
  const words = sortRemind(value ?? usual).map((m) => remindLabel(m)).map((t) => t[0].toLowerCase() + t.slice(1));
  if (words.length === 0) return "не напоминать";
  return words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} и ${words[words.length - 1]}`;
}

/** Выбранные напоминания, время которых уже прошло. */
export function missedRemind(value: Remind, usual: number[], startsAt: number, now = Date.now()): number[] {
  if (!Number.isFinite(startsAt) || startsAt <= now) return [];
  return sortRemind(value ?? usual).filter((m) => m > 0 && startsAt - m * 60_000 <= now);
}
