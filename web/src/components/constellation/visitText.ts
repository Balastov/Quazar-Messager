/** Подписи к посещениям комнат: «Чёрная дыра» и «Посещения комнат» рабочей Звезды. */
import { durationText } from "./recordingText";

const two = (n: number) => String(n).padStart(2, "0");
const day = (d: Date) => `${two(d.getDate())}.${two(d.getMonth() + 1)}`;
const time = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`;

/** «21.11, 14:00–15:12 · 1 ч 12 мин»; через полночь — «21.11, 23:50 – 22.11, 00:30 · 40 мин»; без выхода — «21.11, с 14:00 · сейчас в комнате». */
export function visitWhen(joinedAt: string, leftAt: string | null, now = new Date()): string {
  const start = new Date(joinedAt);
  if (!leftAt) return `${day(start)}, с ${time(start)} · сейчас в комнате (${durationText(now.getTime() - start.getTime())})`;
  const end = new Date(leftAt);
  const span = durationText(end.getTime() - start.getTime());
  return day(start) === day(end)
    ? `${day(start)}, ${time(start)}–${time(end)} · ${span}`
    : `${day(start)}, ${time(start)} – ${day(end)}, ${time(end)} · ${span}`;
}

/** Выход, который сервер не видел сам (время примерное), — выделяем. */
export const visitEndedBadly = (reason: string | null) =>
  reason === "aborted" || reason === "lost" || reason === "server_restart" || reason === "voice_restart";
