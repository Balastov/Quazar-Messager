import { useState, type ReactNode } from "react";
import s from "./CollapsibleSection.module.css";

const KEY = "quazar-section-open:";

function remembered(id: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(KEY + id);
    return value === null ? fallback : value === "1";
  } catch {
    return fallback;
  }
}

/**
 * Раздел, который сворачивается: заголовок, итог серым (что сейчас выбрано) и стрелка.
 * Открыт или свёрнут — запоминаем на устройстве.
 */
export default function CollapsibleSection({
  id,
  title,
  summary,
  defaultOpen = false,
  children,
}: {
  /** Ключ, под которым запоминаем, открыт ли раздел. */
  id: string;
  title: string;
  /** Коротко, что настроено: видно, не открывая раздел. */
  summary?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => remembered(id, defaultOpen));
  return (
    <details
      className={s.section}
      open={open}
      onToggle={(e) => {
        const next = (e.currentTarget as HTMLDetailsElement).open;
        if (next === open) return;
        setOpen(next);
        try {
          localStorage.setItem(KEY + id, next ? "1" : "0");
        } catch {
          // Приватный режим — запомним до перезагрузки.
        }
      }}
    >
      <summary className={s.head}>
        <span className={s.title}>{title}</span>
        {summary && <span className={s.summary}>{summary}</span>}
        <span className={s.chevron} aria-hidden>
          ›
        </span>
      </summary>
      <div className={s.body}>{children}</div>
    </details>
  );
}
