import type { RecapAction } from "../../api/meetingRecaps";

/** Срок поручения по умолчанию: столько дней от сегодняшней даты. */
export const DEFAULT_DUE_DAYS = 14;

const iso = (date: Date) => [
  date.getFullYear(),
  String(date.getMonth() + 1).padStart(2, "0"),
  String(date.getDate()).padStart(2, "0"),
].join("-");

const startOfDay = (now: Date) => new Date(now.getFullYear(), now.getMonth(), now.getDate());

export function plusDays(days: number, now = new Date()): string {
  const date = startOfDay(now);
  date.setDate(date.getDate() + days);
  return iso(date);
}

export const defaultDue = (now = new Date()) => plusDays(DEFAULT_DUE_DAYS, now);

/** Ближайшая пятница после сегодняшнего дня (в пятницу — следующая). */
export function nextFriday(now = new Date()): string {
  const shift = (5 - now.getDay() + 7) % 7 || 7;
  return plusDays(shift, now);
}

export function endOfMonth(now = new Date()): string {
  return iso(new Date(now.getFullYear(), now.getMonth() + 1, 0));
}

export interface DuePreset {
  label: string;
  value: (now?: Date) => string | null;
}

export const DUE_PRESETS: DuePreset[] = [
  { label: "+7 дн", value: (now) => plusDays(7, now) },
  { label: `+${DEFAULT_DUE_DAYS} дн`, value: (now) => defaultDue(now) },
  { label: "пятница", value: (now) => nextFriday(now) },
  { label: "конец месяца", value: (now) => endOfMonth(now) },
  { label: "без срока", value: () => null },
];

/** Пустые сроки (новое поручение, черновик AI без срока) получают срок по умолчанию. */
export function withDefaultDue(actions: RecapAction[], now = new Date()): RecapAction[] {
  const due = defaultDue(now);
  return actions.map((action) => action.due_on || action.task_id ? action : { ...action, due_on: due });
}

export interface BulkChange {
  /** undefined — не менять; null — снять исполнителя. */
  assignee_id?: string | null;
  /** undefined — не менять; null — убрать срок. */
  due_on?: string | null;
  /** true — заполнять только пустые поля, заполненные не трогать. */
  onlyEmpty: boolean;
}

/**
 * Применяет общие исполнителя и срок к поручениям из targets (пустой набор — ко всем).
 * Поручения, по которым уже созданы задачи, не меняются: правка итогов задачу не обновит.
 */
export function applyBulk(actions: RecapAction[], targets: ReadonlySet<string>, change: BulkChange): RecapAction[] {
  return actions.map((action) => {
    if (action.task_id || (targets.size && !targets.has(action.id))) return action;
    const next = { ...action };
    if (change.assignee_id !== undefined && (!change.onlyEmpty || !action.assignee_id)) next.assignee_id = change.assignee_id;
    if (change.due_on !== undefined && (!change.onlyEmpty || !action.due_on)) next.due_on = change.due_on;
    return next;
  });
}

/**
 * Поручения, которые не дают опубликовать итоги: задачи ещё нет, а ответственный не выбран.
 * При публикации по каждому такому поручению создаётся задача (и задача в Б24), поэтому нужен ответственный.
 */
export function missingAssignees(actions: RecapAction[]): string[] {
  return actions.filter((action) => !action.task_id && !action.assignee_id).map((action) => action.id);
}
