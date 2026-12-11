const pad = (n: number) => String(n).padStart(2, "0");
const MESSAGE_GAP_MS = 30 * 60 * 1000;
const messageDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });
const clockTime = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;

/** Дата в начале дня, время после паузы внутри дня. */
export function messageTimeBoundary(timestamp: string, previousTimestamp?: string): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  if (previousTimestamp === undefined) return messageDate.format(date);

  const previous = new Date(previousTimestamp);
  if (date.toDateString() !== previous.toDateString()) return messageDate.format(date);
  return date.getTime() - previous.getTime() >= MESSAGE_GAP_MS ? clockTime(date) : "";
}

/** Время в пузыре сообщения: «14:05»; с датой — «20.11 14:05», для прошлых лет — «20.11.2025 14:05». */
export function messageTime(timestamp: string, withDate: boolean, now = new Date()): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  const time = clockTime(date);
  if (!withDate) return time;
  const day = `${pad(date.getDate())}.${pad(date.getMonth() + 1)}`;
  return date.getFullYear() === now.getFullYear() ? `${day} ${time}` : `${day}.${date.getFullYear()} ${time}`;
}

/** Подсказка при наведении: «20 ноября 2026, 14:05». */
export function messageTimeTitle(timestamp: string): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  return `${messageDate.format(date)}, ${clockTime(date)}`;
}
