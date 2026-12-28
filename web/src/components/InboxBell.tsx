import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlarmClock, AtSign, Bell, Bot, CalendarDays, CalendarX2, ListTodo, MessageSquare, Pencil, Play, TriangleAlert, Users, type LucideIcon } from "lucide-react";
import type { InboxItem } from "../api/inbox";
import { formatWhen } from "../chat/when";
import { useInboxStore } from "../store/inbox";
import s from "./InboxBell.module.css";
import { useBackButton } from "../platform/backButton";
import Mark from "./constellation/Mark";
import MyTasksDialog from "./constellation/MyTasksDialog";
import { useRemindersStore } from "../store/reminders";

// Окно тянет за собой хранилище чатов — грузим, только когда его открыли.
const MyRemindersDialog = lazy(() => import("./chat/MyRemindersDialog"));

const ICON: Record<string, LucideIcon> = {
  booking_invite: CalendarDays,
  booking_cancelled: CalendarX2,
  booking_soon: AlarmClock,
  booking_started: Play,
  booking_busy: TriangleAlert,
  booking_changed: Pencil,
  lfg_new: Users,
  lfg_soon: AlarmClock,
  mention: AtSign,
  thread_reply: MessageSquare,
  reminder: AlarmClock,
  task_assigned: ListTodo,
  task_due: AlarmClock,
  agent_connected: Bot,
};

function ago(iso: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "только что";
  if (minutes < 60) return `${minutes} мин назад`;
  return formatWhen(iso, new Date(now));
}

/**
 * Лента «Активность» в колокольчике.
 * side — в левом меню на компьютере, floating — круглая кнопка справа в шапке главных экранов на телефоне.
 */
const PANEL_WIDTH = 360;
const EDGE = 8;

/** Где поставить панель под колокольчиком: правым краем к нему, если помещается; у колокольчика слева
 * (колонка Звёзд на телефоне) — левым краем; и всегда целиком в экране. */
export function floatingLeft(button: { left: number; right: number }, viewport: number): number {
  const width = Math.min(PANEL_WIDTH, viewport - 2 * EDGE);
  const preferred = button.right - width < EDGE ? button.left : button.right - width;
  return Math.max(EDGE, Math.min(preferred, viewport - width - EDGE));
}

export default function InboxBell({ variant }: { variant: "side" | "floating" }) {
  const unread = useInboxStore((st) => st.unread);
  const [open, setOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<React.CSSProperties | null>(null);

  // Панель — в портале: стеклянные панели (backdrop-filter) создают свои слои и закрыли бы её.
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const r = buttonRef.current?.getBoundingClientRect();
      if (!r) return;
      setPlace(variant === "side" ? { left: r.right + 12, top: Math.max(8, r.top) } : { left: floatingLeft(r, window.innerWidth), top: r.bottom + 8 });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open, variant]);

  useBackButton(() => setOpen(false), open);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!buttonRef.current?.contains(target) && !panelRef.current?.contains(target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const label = unread ? `Активность, непрочитанных: ${unread}` : "Активность";
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={variant === "side" ? s.side : s.floating}
        onClick={() => setOpen((o) => !o)}
        aria-label={label}
        aria-expanded={open}
        title={label}
      >
        <Bell size={variant === "side" ? 20 : 18} />
        {unread > 0 && <span className={s.count} aria-hidden>{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && place && createPortal(
        <div ref={panelRef} className={`${s.panel} ${variant === "floating" ? s.panelFloating : ""}`} style={place} role="dialog" aria-label="Активность">
          <InboxPanel onDone={() => setOpen(false)} onOpenTasks={() => {
            setOpen(false);
            setTasksOpen(true);
          }} onOpenReminders={() => {
            setOpen(false);
            setRemindersOpen(true);
          }} />
        </div>,
        document.body
      )}
      {tasksOpen && <MyTasksDialog onClose={() => setTasksOpen(false)} />}
      {remindersOpen && <Suspense fallback={null}><MyRemindersDialog onClose={() => setRemindersOpen(false)} /></Suspense>}
    </>
  );
}

function InboxPanel({ onDone, onOpenTasks, onOpenReminders }: {
  onDone: () => void; onOpenTasks: () => void; onOpenReminders: () => void;
}) {
  const reminderCount = useRemindersStore((st) => st.items.length);
  const items = useInboxStore((st) => st.items);
  const unread = useInboxStore((st) => st.unread);
  const loaded = useInboxStore((st) => st.loaded);
  const hasMore = useInboxStore((st) => st.hasMore);
  const onlyUnread = useInboxStore((st) => st.onlyUnread);
  const canLoadMore = hasMore && (!onlyUnread || unread > 0);
  const { load, loadMore, open, markAllRead } = useInboxStore.getState();
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    if (!useInboxStore.getState().loaded) {
      void load().catch(() => setError("Не удалось загрузить активность"));
    }
  }, [load]);

  const changeFilter = (unreadOnly: boolean) => {
    if (loaded && unreadOnly === onlyUnread) return;
    setError(null);
    void load(unreadOnly).catch(() => setError("Не удалось загрузить активность"));
  };
  const choose = async (item: InboxItem) => {
    setError(null);
    try {
      await open(item);
      onDone();
    } catch {
      setError("Не удалось открыть. Возможно, сообщение удалено или доступ изменился.");
    }
  };
  const showMore = async () => {
    setError(null);
    setLoadingMore(true);
    try {
      await loadMore();
    } catch {
      setError("Не удалось загрузить предыдущие события");
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <>
      <div className={s.head}>
        <span className={s.title}>Активность</span>
        {unread > 0 && (
          <button type="button" className={s.readAll} onClick={() => void markAllRead().catch(() => setError("Не удалось отметить всё прочитанным"))}>
            Прочитать все
          </button>
        )}
      </div>
      <div className={s.filters} role="group" aria-label="Фильтр активности">
        <button type="button" aria-pressed={!onlyUnread} onClick={() => changeFilter(false)}>Все</button>
        <button type="button" aria-pressed={onlyUnread} onClick={() => changeFilter(true)}>Непрочитанное</button>
      </div>
      <div className={s.shortcuts}>
        <button type="button" className={s.readAll} onClick={onOpenTasks}>Мои задачи</button>
        <button type="button" className={s.readAll} onClick={onOpenReminders}>
          Напоминания{reminderCount > 0 ? ` (${reminderCount})` : ""}
        </button>
      </div>
      {/* Прокручивается только список — внутри отступов панели, а не вся панель: иначе полоса
          прокрутки заходит в скруглённые углы. Заголовок с «Прочитать все» остаётся на месте. */}
      <div className={s.scroll}>
      {error && <div role="alert" className={s.empty}>{error}</div>}
      {!error && loaded && items.length === 0 && !canLoadMore && (
        <div className={s.empty}>{onlyUnread ? "Нет непрочитанных событий" : "Здесь появятся упоминания, ответы в ветках, назначения задач, напоминания и встречи."}</div>
      )}
      {!loaded && !error && <div className={s.empty}>Загрузка…</div>}
      <ul className={s.list}>
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" className={item.read_at ? s.item : `${s.item} ${s.unread}`} onClick={() => void choose(item)}>
              <span className={s.icon} aria-hidden><Mark icon={ICON[item.kind] ?? Bell} size={18} /></span>
              <span className={s.text}>
                <span className={s.itemTitle}>{item.title}</span>
                {item.body && <span className={s.itemBody}>{item.body}</span>}
                <span className={s.time}>{ago(item.created_at)}</span>
              </span>
              {!item.read_at && <span className={s.dot} aria-label="Не прочитано" />}
            </button>
          </li>
        ))}
      </ul>
      {canLoadMore && (
        <button type="button" className={s.more} disabled={loadingMore} onClick={() => void showMore()}>
          Показать ещё
        </button>
      )}
      </div>
    </>
  );
}
