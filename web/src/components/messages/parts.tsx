import { useEffect, useRef, useState } from "react";
import type { ReactionGroup } from "../../chat/reactions";
import ReactionIcon from "./ReactionIcon";
import s from "./Messages.module.css";

/** Цитата в пузыре ответа. Нажатие — прокрутить к исходному сообщению. */
export function ReplyQuote({
  author,
  text,
  onClick,
  tone = "other",
}: {
  author: string;
  text: string;
  onClick?: () => void;
  tone?: "own" | "other";
}) {
  return (
    <button
      type="button"
      className={tone === "own" ? s.quoteOwn : s.quote}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
      title="Показать сообщение"
    >
      <span className={s.quoteAuthor}>{author}</span>
      <span className={s.quoteText}>{text}</span>
    </button>
  );
}

/** Реакции под сообщением; нажатие на чип — поставить такую же или снять свою. */
export function ReactionChips({
  groups,
  nameOf,
  onToggle,
}: {
  groups: ReactionGroup[];
  nameOf: (userId: string) => string;
  /** undefined — только смотреть (например, нет ключей шифрования). */
  onToggle?: (emoji: string) => void;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  // Прибавилось при нас — оживить чип; то, что пришло вместе с историей, стоит спокойно.
  const seen = useRef(new Map(groups.map((g) => [g.emoji, g.count])));
  const [fresh, setFresh] = useState<Record<string, number>>({});
  useEffect(() => {
    const added = groups.filter((g) => g.count > (seen.current.get(g.emoji) ?? 0)).map((g) => g.emoji);
    seen.current = new Map(groups.map((g) => [g.emoji, g.count]));
    if (added.length) setFresh((old) => ({ ...old, ...Object.fromEntries(added.map((e) => [e, (old[e] ?? 0) + 1])) }));
  }, [groups]);

  if (!groups.length) return null;
  return (
    <div className={s.reactions}>
      {groups.map((g) => (
        <button
          key={g.emoji}
          type="button"
          className={g.mine ? s.chipMine : s.chip}
          disabled={!onToggle}
          aria-pressed={g.mine}
          title={g.userIds.map(nameOf).join(", ")}
          onPointerEnter={(e) => { if (e.pointerType === "mouse") setHovered(g.emoji); }}
          onPointerLeave={() => setHovered(null)}
          onClick={(e) => {
            e.stopPropagation();
            onToggle?.(g.emoji);
          }}
        >
          <ReactionIcon emoji={g.emoji} playing={hovered === g.emoji} fresh={fresh[g.emoji]} />
          {g.count > 1 && <span className={s.chipCount}>{g.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Полоса над полем ввода: «Ответ Ане: …» или «Редактирование». */
export function ComposerContext({
  kind,
  title,
  text,
  onCancel,
}: {
  kind: "reply" | "edit";
  title: string;
  text: string;
  onCancel: () => void;
}) {
  return (
    <div className={s.context}>
      <span className={s.contextIcon} aria-hidden>
        {kind === "reply" ? "↩" : "✎"}
      </span>
      <div className={s.contextBody}>
        <span className={s.contextTitle}>{title}</span>
        <span className={s.contextText}>{text}</span>
      </div>
      <button
        type="button"
        className={s.contextClose}
        onClick={onCancel}
        aria-label={kind === "reply" ? "Не отвечать" : "Отменить правку"}
        title="Esc"
      >
        ✕
      </button>
    </div>
  );
}

/** Подпись «изменено» рядом со временем. */
/** «изменено»; с onOpen — кнопка, открывающая историю правок. */
export function EditedMark({ at, onOpen }: { at: string | null | undefined; onOpen?: () => void }) {
  if (!at) return null;
  const when = new Date(at).toLocaleString("ru");
  if (!onOpen) {
    return (
      <span className={s.edited} title={when}>
        изменено
      </span>
    );
  }
  return (
    <button
      type="button"
      className={`${s.edited} ${s.editedButton}`}
      title={`${when} — показать историю правок`}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      onContextMenu={(e) => e.stopPropagation()}
    >
      изменено
    </button>
  );
}

const LONG_PRESS_MS = 450;
/** Свайп влево по сообщению на столько пикселей — ответить на него. */
export const SWIPE_REPLY_PX = 64;
const SWIPE_MAX_PX = 88;

/** Подпись к «Ответить» в меню: «⌥+клик» на Mac, «Alt+клик» на остальных; без мыши — не нужна. */
export function altClickHint(): string | undefined {
  if (typeof window === "undefined" || !window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) return undefined;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || "";
  return /mac/i.test(platform) ? "⌥+клик" : "Alt+клик";
}

/**
 * Открыть меню сообщения: правой кнопкой мыши или долгим нажатием пальцем
 * (iOS Safari contextmenu на долгое нажатие не шлёт — считаем сами).
 * onAltClick — клик с зажатым Alt (⌥ на Mac) или свайп пальцем влево: сразу ответить на сообщение.
 */
export function useMessageMenuTrigger(open: (x: number, y: number) => void, onAltClick?: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  // Свайп для ответа: null — ещё не ясно, true — тянем влево, false — это прокрутка или свайп «назад».
  const swipe = useRef<{ el: HTMLElement; dx: number; horizontal: boolean | null } | null>(null);
  // Меню открылось по долгому нажатию: отпускание пальца не должно стать нажатием на пункт меню под ним.
  const opened = useRef(false);

  const stopTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const cancel = () => {
    stopTimer();
    start.current = null;
  };
  const release = (commit: boolean) => {
    const sw = swipe.current;
    swipe.current = null;
    if (!sw) return;
    if (sw.horizontal) {
      sw.el.style.transition = "transform 160ms ease-out";
      sw.el.style.transform = "";
      sw.el.style.removeProperty("--qz-swipe");
      delete sw.el.dataset.swipeReply;
      window.setTimeout(() => sw.el.style.removeProperty("transition"), 170);
      if (commit && sw.dx <= -SWIPE_REPLY_PX) {
        navigator.vibrate?.(10);
        onAltClick?.();
      }
    }
  };

  return {
    onClickCapture: (e: React.MouseEvent) => {
      // Alt+клик — ответ на сообщение. Обычные клики (ссылки, картинки, кнопки) — как раньше.
      // На фазе захвата: раньше ссылок, цитат и аватаров внутри (Alt+клик по ссылке иначе скачал бы её).
      if (!e.altKey || !onAltClick || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      window.getSelection()?.removeAllRanges();
      onAltClick();
    },
    onContextMenu: (e: React.MouseEvent) => {
      // Ссылку и картинку правой кнопкой — как обычно (открыть, сохранить).
      if ((e.target as HTMLElement).closest("a, img, video")) return;
      e.preventDefault();
      cancel();
      open(e.clientX, e.clientY);
    },
    onTouchStart: (e: React.TouchEvent) => {
      release(false);
      if (e.touches.length !== 1) return cancel();
      const t = e.touches[0];
      start.current = { x: t.clientX, y: t.clientY };
      opened.current = false;
      if (onAltClick) swipe.current = { el: e.currentTarget as HTMLElement, dx: 0, horizontal: null };
      timer.current = setTimeout(() => {
        const at = start.current;
        cancel();
        swipe.current = null;
        if (at) {
          opened.current = true;
          open(at.x, at.y);
        }
      }, LONG_PRESS_MS);
    },
    onTouchMove: (e: React.TouchEvent) => {
      const t = e.touches[0];
      const at = start.current;
      if (!at) return;
      const dx = t.clientX - at.x;
      const dy = t.clientY - at.y;
      // Палец поехал — это прокрутка или свайп, а не долгое нажатие.
      if (Math.hypot(dx, dy) > 10) stopTimer();
      const sw = swipe.current;
      if (!sw) return;
      if (sw.horizontal === null && Math.hypot(dx, dy) > 10) {
        // Влево и явно по горизонтали — ответ; вправо остаётся жестом «назад».
        sw.horizontal = dx < 0 && Math.abs(dx) > Math.abs(dy) * 1.5;
        if (!sw.horizontal) swipe.current = null;
      }
      if (sw.horizontal) {
        sw.dx = Math.max(-SWIPE_MAX_PX, Math.min(0, dx));
        sw.el.style.transform = `translateX(${sw.dx}px)`;
        sw.el.style.setProperty("--qz-swipe", `${-sw.dx}px`);
        if (sw.dx <= -SWIPE_REPLY_PX) sw.el.dataset.swipeReply = "ready";
        else delete sw.el.dataset.swipeReply;
      }
    },
    onTouchEnd: (e: React.TouchEvent) => {
      cancel();
      release(true);
      // Тот же жест, что открыл меню: без «клика» по отпусканию (не отменяет нажатия потом).
      if (opened.current) {
        opened.current = false;
        if (e.cancelable) e.preventDefault();
      }
    },
    onTouchCancel: () => {
      cancel();
      release(false);
    },
  };
}

/**
 * Для окон на весь экран, открытых из сообщения (фото, видео): React доносит события из портала
 * до пузыря, и долгое нажатие открыло бы меню сообщения под окном. Останавливаем их на окне.
 */
export const stopMessageGestures = {
  onTouchStart: (e: React.TouchEvent) => e.stopPropagation(),
  onTouchMove: (e: React.TouchEvent) => e.stopPropagation(),
  onTouchEnd: (e: React.TouchEvent) => e.stopPropagation(),
  onTouchCancel: (e: React.TouchEvent) => e.stopPropagation(),
  onContextMenu: (e: React.MouseEvent) => e.stopPropagation(),
};

/** Прокрутить ленту к сообщению и ненадолго подсветить его. */
export function revealMessage(container: HTMLElement | null, messageId: string): boolean {
  const el = container?.querySelector<HTMLElement>(`[data-mid="${CSS.escape(messageId)}"]`);
  if (!el) return false;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove(s.flash);
  void el.offsetWidth; // перезапустить анимацию, если подсветка ещё идёт
  el.classList.add(s.flash);
  setTimeout(() => el.classList.remove(s.flash), 1600);
  return true;
}
