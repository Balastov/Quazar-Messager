/** «Чёрная дыра» → Пользователи: порядок и фильтры списка (весь список уже загружен на клиент). */
import type { AdminPresence, AdminUser } from "../../api/admin";
import { compareNames } from "../../utils/profile";

export type UserSort = "registered" | "name" | "username" | "activity";
export type SortDir = "asc" | "desc";
export type PremiumFilter = "all" | "yes" | "no";

export const SORT_LABELS: Record<UserSort, string> = {
  registered: "По дате регистрации",
  name: "По имени и фамилии",
  username: "По никнейму",
  activity: "По последней активности",
};

/** Порядок при выборе сортировки: даты регистрации и имена — с начала, активность — сверху недавние. */
export const DEFAULT_DIR: Record<UserSort, SortDir> = { registered: "asc", name: "asc", username: "asc", activity: "desc" };

/** Как подписать направление: для дат — какие сверху, для имён — алфавит. */
export function dirLabel(sort: UserSort, dir: SortDir): string {
  if (sort === "name" || sort === "username") return dir === "asc" ? "А → Я" : "Я → А";
  if (sort === "activity") return dir === "asc" ? "Сначала давно не заходившие" : "Сначала недавно активные";
  return dir === "asc" ? "Сначала самые ранние" : "Сначала самые поздние";
}

export const PRESENCE_LABELS: Record<AdminPresence, string> = { online: "В сети", away: "Отошёл", offline: "Не в сети" };

export function presenceOf(u: AdminUser): AdminPresence {
  return u.presence ?? (u.online ? "online" : "offline");
}

export const fullName = (u: AdminUser) => [u.first_name, u.last_name].filter(Boolean).join(" ");

const time = (value: string | null | undefined) => (value ? Date.parse(value) : NaN);

/** Последняя активность: кто сейчас с нами (в сети или отошёл) — самые свежие. */
function activity(u: AdminUser): number {
  return presenceOf(u) === "offline" ? time(u.last_seen_at) : Number.POSITIVE_INFINITY;
}

/** Порядок по ключу; у кого ключа нет (не заходил, нет даты, нет имени) — всегда в конце. */
function byKey<T>(key: (u: AdminUser) => T | null, cmp: (a: T, b: T) => number, dir: SortDir) {
  return (a: AdminUser, b: AdminUser) => {
    const ka = key(a), kb = key(b);
    if (ka === null || kb === null) return ka === null ? (kb === null ? 0 : 1) : -1;
    const result = cmp(ka, kb);
    return dir === "asc" ? result : -result;
  };
}

const num = (value: number) => (Number.isNaN(value) ? null : value);

export function sortUsers(users: AdminUser[], sort: UserSort, dir: SortDir): AdminUser[] {
  const tieBreak = (a: AdminUser, b: AdminUser) => compareNames(a.username, b.username);
  const primary =
    sort === "registered"
      ? byKey((u) => num(time(u.created_at)), (a, b) => a - b, dir)
      : sort === "activity"
        ? byKey((u) => num(activity(u)), (a, b) => (a === b ? 0 : a < b ? -1 : 1), dir)
        : sort === "name"
          ? byKey((u) => fullName(u) || null, compareNames, dir)
          : byKey((u) => u.username, compareNames, dir);
  return users.slice().sort((a, b) => primary(a, b) || tieBreak(a, b));
}

/** presence пустой — все; premium «yes» — с любым Premium (и бессрочным у владельцев ресурса). */
export function filterUsers(users: AdminUser[], presence: ReadonlySet<AdminPresence>, premium: PremiumFilter): AdminUser[] {
  return users.filter(
    (u) =>
      (presence.size === 0 || presence.has(presenceOf(u))) &&
      (premium === "all" || (premium === "yes") === !!u.premium_kind)
  );
}
