// Профиль: имя для показа и правила никнейма — как на сервере (backend/app/core/profile.py).
import axios from "axios";

export const USERNAME_MAX = 32;

const RESERVED = new Set([
  "all", "everyone", "here", "admin", "administrator", "support", "system", "quazar",
  "moderator", "root", "me", "saved",
]);

export type Named = { id?: string | null; username: string; display_name?: string | null; account_display_name?: string | null; pseudonym?: string | null; pseudonym_star_id?: string | null };

const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
function firstGraphemes(word: string, count: number): string {
  const parts = graphemes ? Array.from(graphemes.segment(word), (part) => part.segment) : Array.from(word);
  return parts.slice(0, count).join("");
}

const EMOJI_START = /^[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
const LETTER_START = /^[\p{L}\p{N}]/u;

/**
 * Буквы для аватара без фото: «Имя Фамилия» → «ИФ», одно слово → первые две буквы,
 * имени нет (передан никнейм) → первые две буквы никнейма. Начинается с эмодзи — только эмодзи.
 * Слова со знака препинания («(гость)») пропускаются.
 */
export function avatarInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words[0] && EMOJI_START.test(words[0])) return firstGraphemes(words[0], 1);
  const letters = words.filter((word) => LETTER_START.test(word));
  if (!letters.length) return "?";
  const value = letters.length > 1
    ? firstGraphemes(letters[0], 1) + firstGraphemes(letters[1], 1)
    : firstGraphemes(letters[0], 2);
  return value.toUpperCase();
}

export function profileInitial(name: string): string {
  const first = graphemes ? graphemes.segment(name)[Symbol.iterator]().next().value?.segment : Array.from(name)[0];
  return (first || "?").toUpperCase();
}

/** «Имя Фамилия», если указаны, иначе никнейм. Нет пользователя — undefined (для «?? запасное»). */
export function displayName(u: Named): string;
export function displayName(u: Named | null | undefined): string | undefined;
export function displayName(u: Named | null | undefined): string | undefined {
  if (!u) return undefined;
  return u.pseudonym?.trim() || u.display_name?.trim() || u.username;
}

/**
 * Как показать человека в @упоминании: «Имя Фамилия», если указаны; иначе псевдоним в Звезде
 * (у участника Звезды); иначе никнейм. В тексте сообщения остаётся @никнейм — по нему сервер
 * понимает, кого упомянули.
 */
export function mentionName(u: Named): string {
  const pseudonym = u.pseudonym?.trim();
  // В Звезде display_name — уже псевдоним; имя аккаунта — в account_display_name.
  const account = (u.account_display_name ?? (pseudonym ? "" : u.display_name))?.trim();
  if (account && account !== u.username) return account;
  return pseudonym || u.username;
}

const nameCollator = new Intl.Collator("ru", { sensitivity: "accent", numeric: true });

function alphabetGroup(name: string): number {
  if (/^\p{Script=Cyrillic}/u.test(name)) return 0;
  if (/^\p{Script=Latin}/u.test(name)) return 1;
  return 2;
}

/** По первой букве: кириллица, латиница, остальные символы; регистр не влияет. */
export function compareNames(a: string, b: string): number {
  const left = a.trim().normalize("NFC");
  const right = b.trim().normalize("NFC");
  return alphabetGroup(left) - alphabetGroup(right) || nameCollator.compare(left, right);
}

/** Отображаемое имя, иначе никнейм. При одинаковых именах сравниваем никнеймы. */
export function compareUsers(a: Named, b: Named): number {
  return compareNames(displayName(a), displayName(b)) || compareNames(a.username, b.username);
}

/** Что не так с никнеймом (без похода на сервер); null — по правилам подходит. */
export function usernameProblem(raw: string): string | null {
  const v = raw.trim().replace(/^@/, "");
  if (v.length < 3 || v.length > USERNAME_MAX) return `Никнейм — от 3 до ${USERNAME_MAX} символов`;
  if (!/^[A-Za-z][A-Za-z0-9_.]*$/.test(v)) return "Никнейм — латинские буквы, цифры, «_» и «.», начинается с буквы";
  if (v.endsWith(".") || v.includes("..")) return "Точка не может стоять в конце никнейма или два раза подряд";
  if (RESERVED.has(v.toLowerCase())) return "Этот никнейм зарезервирован";
  return null;
}

/** Текст ошибки API: detail строкой или первая ошибка валидации без «Value error, ». */
export function apiErrorText(err: unknown, fallback = "Что-то пошло не так"): string {
  if (axios.isAxiosError(err)) {
    const detail = err.response?.data?.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg).replace(/^Value error, /, "");
  }
  if (err instanceof Error) return err.message;
  return fallback;
}
