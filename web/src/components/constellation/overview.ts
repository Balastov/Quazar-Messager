import type { StarChannel, StarDetail, StarMessage, VoicePresence } from "../../api/stars";
import { plainPreview } from "../../chat/markdown";
import { parseSticker } from "../../stickers/format";
import { sortChannels } from "../../store/stars";

export interface LiveRoom {
  channel: StarChannel;
  people: VoicePresence[];
}

/** Комнаты и Планеты, где сейчас кто-то есть. Зал ожидания — не разговор: его не показываем. */
export function liveRooms(detail: StarDetail): LiveRoom[] {
  return sortChannels(detail.channels)
    .filter((c) => c.kind === "planet" && c.room_kind !== "lobby")
    .map((channel) => ({ channel, people: detail.voice?.[channel.id] ?? [] }))
    .filter((room) => room.people.length > 0);
}

/** «Игорь», «Игорь и Мария», «Игорь, Мария и ещё 2». */
export function peopleLine(names: string[], hidden = 0): string {
  const total = names.length + hidden;
  if (!names.length) return hidden === 1 ? "Кто внутри — скрыто" : `Людей внутри: ${hidden}`;
  if (total === 1) return names[0];
  if (total === 2 && names.length === 2) return `${names[0]} и ${names[1]}`;
  const shown = names.slice(0, 2);
  return `${shown.join(", ")} и ещё ${total - shown.length}`;
}

/** Одна строка о сообщении Спутника. */
export function latestText(message: StarMessage): string {
  switch (message.kind) {
    case "poll":
      return message.poll ? `Опрос: ${message.poll.question}` : "Опрос";
    case "lfg":
      return message.lfg ? `Сбор: ${message.lfg.title}` : "Сбор";
    case "recording":
      return "Запись встречи";
    case "meeting_recap":
      return "Итоги встречи";
    case "file":
      return plainPreview(message.text) || `Файл: ${message.file?.name ?? "без названия"}`;
    default:
      return parseSticker(message.text) ? "Стикер" : plainPreview(message.text);
  }
}
