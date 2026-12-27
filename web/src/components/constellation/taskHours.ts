/** Рабочий день в часах: так считаются дни в оценке. На сервере оценка лежит в часах. */
export const HOURS_IN_DAY = 8;
/** Предел оценки на сервере: 999 дней и 7 часов. */
export const MAX_ESTIMATE_HOURS = 999 * HOURS_IN_DAY + HOURS_IN_DAY - 1;
/** Предел одной записи на сервере. */
export const MAX_ENTRY_MINUTES = 99 * 60 + 59;

/** Только цифры, не длиннее length: в поле остаётся то, что можно посчитать. */
export const digits = (value: string, length: number) => value.replace(/\D/g, "").slice(0, length);

/** «ДД» и «ЧЧ» в часы. Хватает одного поля; оба пустые или нули — оценки нет. */
export function estimateHours(days: string, hours: string): number | null {
  return Number(days) * HOURS_IN_DAY + Number(hours) || null;
}

/** Часы обратно в поля: 20 → «2» и «4». */
export function estimateFields(hours: number | null | undefined): { days: string; hours: string } {
  if (!hours) return { days: "", hours: "" };
  const days = Math.floor(hours / HOURS_IN_DAY);
  const rest = hours % HOURS_IN_DAY;
  return { days: days ? String(days) : "", hours: rest ? String(rest) : "" };
}

export function estimateText(hours: number): string {
  const fields = estimateFields(hours);
  return [fields.days && `${fields.days} д`, fields.hours && `${fields.hours} ч`].filter(Boolean).join(" ");
}

export const spentMinutes = (hours: string, minutes: string) => Number(hours) * 60 + Number(minutes);

export function spentText(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return [hours && `${hours} ч`, minutes && `${minutes} мин`].filter(Boolean).join(" ") || "0 мин";
}

/** Сколько списал каждый, больше всех — первым. */
export function byPerson(entries: { user_id: string | null; minutes: number }[]): [string | null, number][] {
  const totals = new Map<string | null, number>();
  for (const { user_id, minutes } of entries) totals.set(user_id, (totals.get(user_id) ?? 0) + minutes);
  return [...totals].sort((a, b) => b[1] - a[1]);
}
