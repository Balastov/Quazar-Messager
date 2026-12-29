import type { StargazerHistoryItem, StargazerResponse } from "../../api/stars";

/**
 * Готовые вопросы на пустом экране — показывают, что Звездочёт умеет кроме поиска по словам.
 * Посещения комнат видят только владелец и админы: остальным такой вопрос не предлагаем.
 */
export function stargazerExamples(role: string): string[] {
  return [
    seesVisits(role) ? "Кто вчера посещал «Переговорную»?" : "Что обсуждали в чатах на этой неделе?",
    "Какие записи встреч появились за неделю?",
    "Дай итоги последней встречи и состав участников",
    "Сколько времени списано на задачи Звезды?",
    "Сколько пользователей присоединились к Звезде за 30 дней?",
  ];
}

export const seesVisits = (role: string) => role === "owner" || role === "admin";

/** Подписи ожидания по прошедшим секундам: модель сначала строит план, потом смотрит данные и пишет ответ. */
export function pendingLabel(seconds: number): string {
  if (seconds < 3) return "Разбираю вопрос…";
  if (seconds < 9) return "Смотрю данные Звезды…";
  return "Собираю ответ…";
}

export interface StargazerExchange {
  id: string;
  question: string;
  result?: StargazerResponse;
  error?: string;
  /** Локальный: ждёт ответа или не удался — на сервере его нет. */
  local?: boolean;
}

/**
 * История с сервера + то, что есть только здесь (вопрос в работе, ошибка).
 * Местные записи остаются в конце, чтобы обновление с другого устройства их не стёрло.
 */
export function mergeHistory(server: StargazerHistoryItem[], current: StargazerExchange[]): StargazerExchange[] {
  const saved = server.map(({ id, question, result }) => ({ id, question, result }));
  return [...saved, ...current.filter((item) => item.local)];
}

export function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** 0 → «меньше минуты», 75 → «1 ч 15 мин». */
export function formatMinutes(minutes: number | null | undefined): string {
  if (minutes == null) return "";
  if (minutes < 1) return "меньше минуты";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} мин`;
  return rest ? `${hours} ч ${rest} мин` : `${hours} ч`;
}

const day = (value: string) => {
  const [year, month, date] = value.split("-").map(Number);
  return new Date(year, month - 1, date);
};

const dateFmt = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" });
const dateTimeFmt = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const timeFmt = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });

/** «13 декабря», «8 – 14 декабря», «за всё время». */
export function formatPeriod(since: string | null, until: string | null): string {
  if (!since && !until) return "за всё время";
  if (since && until && since === until) return dateFmt.format(day(since));
  if (since && until) {
    const a = day(since);
    const b = day(until);
    const left = a.getMonth() === b.getMonth() ? String(a.getDate()) : dateFmt.format(a);
    return `${left} – ${dateFmt.format(b)}`;
  }
  return since ? `с ${dateFmt.format(day(since))}` : `по ${dateFmt.format(day(until as string))}`;
}

export function formatMoment(iso: string | null | undefined, onlyTime = false): string {
  if (!iso) return "";
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return "";
  return (onlyTime ? timeFmt : dateTimeFmt).format(value);
}

/** 1 участник, 2 участника, 5 участников. */
export function plural(count: number, one: string, few: string, many: string): string {
  const tail = count % 100;
  const last = count % 10;
  const word = tail >= 11 && tail <= 14 ? many : last === 1 ? one : last >= 2 && last <= 4 ? few : many;
  return `${count} ${word}`;
}
