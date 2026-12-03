import { useEffect, useState } from "react";
import { insertMention, mentionQuery, suggestNames } from "../../chat/mentions";
import { mentionName, type Named } from "../../utils/profile";
import w from "../constellation/Work.module.css";

/** Не человек, а группа или @here — с пояснением справа. */
export interface MentionOption {
  name: string;
  hint: string;
  label?: string;
}

/** Подсказка «@…»: человек — по имени (как в упоминании), никнейм справа. */
export function mentionPeople(users: Named[]): MentionOption[] {
  return users
    .map((user) => ({ name: user.username, label: mentionName(user), hint: `@${user.username}` }))
    .filter((option) => option.label !== option.name);
}

interface Options {
  text: string;
  setText: (value: string) => void;
  inputRef: React.RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  /** Кого можно упомянуть (без себя). */
  names: string[];
  /** Предлагать ли @все. */
  allowAll?: boolean;
  /** Группы, @here и т. п. */
  options?: MentionOption[];
}

/**
 * Подсказка «@имя» в поле ввода. Возвращает всплывающий список (класть в обёртку с
 * position: relative) и обработчик клавиш: ↑↓ — выбор, Enter/Tab — подставить, Esc — скрыть.
 */
export function useMentionSuggest({ text, setText, inputRef, names, allowAll = false, options = [] }: Options) {
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);

  const query = mentionQuery(text, caret);
  const hints = new Map(options.map((o) => [o.name, o.hint]));
  if (allowAll) hints.set("все", "всем участникам");
  const labels = new Map(options.filter(option => option.label).map(option => [option.name, option.label!]));
  const candidates = [...new Set([...names, ...hints.keys()])];
  const items = query && hiddenFor !== text ? [...new Set([
    ...suggestNames(candidates, query.query),
    ...options.filter(option => option.label?.toLowerCase().includes(query.query.toLowerCase())).map(option => option.name),
  ])].slice(0, 6) : [];

  useEffect(() => setActive(0), [query?.query]);

  const syncCaret = () => setCaret(inputRef.current?.selectionStart ?? text.length);

  const pick = (name: string) => {
    if (!query) return;
    const next = insertMention(text, query.start, caret, name);
    setText(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
    });
  };

  /** true — клавишу обработала подсказка (форме её не отдавать). */
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>): boolean => {
    if (!items.length) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
      return true;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      pick(items[Math.min(active, items.length - 1)]);
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      setHiddenFor(text);
      return true;
    }
    return false;
  };

  const popup = items.length ? (
    <div className={w.suggest} role="listbox" aria-label="Кого упомянуть">
      {items.map((name, i) => (
        <button
          key={name}
          type="button"
          role="option"
          aria-selected={i === active}
          className={i === active ? `${w.suggestItem} ${w.suggestActive}` : w.suggestItem}
          // mousedown: до того как поле потеряет фокус.
          onMouseDown={(e) => {
            e.preventDefault();
            pick(name);
          }}
        >
          {labels.get(name) ?? `@${name}`}
          {hints.has(name) && <span className={w.suggestHint}>{hints.get(name)}</span>}
        </button>
      ))}
    </div>
  ) : null;

  return { popup, onKeyDown, syncCaret };
}
