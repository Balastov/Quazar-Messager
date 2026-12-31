import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, DoorOpen, LayoutGrid, Link, Timer, type LucideIcon } from "lucide-react";
import type { StarChannel, StarDetail } from "../../api/stars";
import { useAuthStore } from "../../store/auth";
import { useRoomCalendar } from "./calendar";
import { plural } from "./repeat";
import { doorSign } from "./work";
import { BookingsNote, canInviteGuests, DoorSignBlock, GuestLinks, hasDoorSign, RoomBookings } from "./WorkRoom";
import s from "./RoomTools.module.css";

type ToolId = "sign" | "bookings" | "guests" | "focus";
interface Tool { id: ToolId; icon: LucideIcon; title: string; short: string; note: ReactNode; body: ReactNode }

function readFlag(key: string, fallback: boolean): boolean {
  try { const value = localStorage.getItem(key); return value === null ? fallback : value === "true"; }
  catch { return fallback; }
}

/**
 * Инструменты комнаты: полоса, в ней меню, из меню — в брони, ссылки для гостей или «Орбиту фокуса».
 * docked — в созвоне: полоса закреплена над кнопками разговора и раскрывается вверх, поэтому видна всегда.
 * Ни сворачивание, ни переходы не размонтируют формы и не прерывают общий таймер.
 */
export default function RoomTools({ detail, channel, focus, focusNote, docked = false }: {
  detail: StarDetail; channel: StarChannel; docked?: boolean;
  /** «Орбита фокуса» — только внутри созвона рабочей Комнаты. */
  focus?: ReactNode; focusNote?: string;
}) {
  const myId = useAuthStore((st) => st.user?.id);
  // В созвоне сначала видны люди, до входа — сразу всё меню.
  const preferenceKey = `${docked ? "quazar-room-tools-dock" : "quazar-room-tools-open"}:${myId ?? "anonymous"}`;
  const [open, setOpen] = useState(() => readFlag(preferenceKey, !docked));
  const [picked, setPicked] = useState<ToolId | null>(null);
  const [guests, setGuests] = useState(0);
  const contentId = useId();
  const calendarOpen = useRoomCalendar((st) => st.room === channel.id);
  useEffect(() => { setOpen(readFlag(preferenceKey, !docked)); }, [preferenceKey, docked]);
  // Открыли календарь — ему нужно место, полоса сворачивается сама.
  useEffect(() => { if (calendarOpen && docked) setOpen(false); }, [calendarOpen, docked]);
  const countGuests = useCallback((count: number) => setGuests(count), []);

  const work = detail.kind !== "gaming" && channel.kind === "planet" && channel.room_kind !== "lobby";
  const tools: Tool[] = [];
  if (work && channel.access === "personal") {
    if (hasDoorSign(detail, channel, myId)) tools.push({ id: "sign", icon: DoorOpen, title: "Табличка на двери", short: "табличка",
      note: doorSign(channel)?.text ?? "Не висит", body: <DoorSignBlock detail={detail} channel={channel} /> });
  } else if (work) {
    tools.push({ id: "bookings", icon: CalendarDays, title: "Брони", short: "брони",
      note: <BookingsNote detail={detail} channel={channel} />, body: <RoomBookings detail={detail} channel={channel} /> });
  }
  if (work && detail.kind === "work" && canInviteGuests(detail, channel, myId)) tools.push({ id: "guests", icon: Link, title: "Гости", short: "гости",
    note: guests ? `${guests} ${plural(guests, "ссылка", "ссылки", "ссылок")}` : "Позвать по ссылке",
    body: <GuestLinks detail={detail} channel={channel} onCount={countGuests} /> });
  if (focus) tools.push({ id: "focus", icon: Timer, title: "Орбита фокуса", short: "фокус", note: focusNote, body: focus });
  // Посетителю по гостевой ссылке инструменты Комнаты не положены.
  if (detail.my_role === "visitor" || !tools.length) return null;

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (!next) setPicked(null);
    try { localStorage.setItem(preferenceKey, String(next)); } catch { /* Настройка работает и без хранилища. */ }
  };
  const current = open ? tools.find((tool) => tool.id === picked) : undefined;
  const Chevron = open === docked ? ChevronDown : ChevronUp;
  return <section className={docked ? `${s.panel} ${s.docked}` : s.panel} aria-label="Инструменты комнаты">
    <div className={s.header}>
      {current && <button type="button" className={`${s.back} qz-no-glow`} onClick={() => setPicked(null)} aria-label="Назад к инструментам">
        <ChevronLeft size={18} aria-hidden />
      </button>}
      <button type="button" className={`${s.bar} qz-no-glow`} aria-expanded={open} aria-controls={contentId} onClick={toggle}
        title={open ? "Свернуть инструменты" : "Развернуть инструменты"}>
        {!current && <LayoutGrid size={18} className={s.barIcon} aria-hidden />}
        <strong className={s.title}>{current?.title ?? "Инструменты"}</strong>
        <span className={s.summary}>{!open && tools.map((tool) => tool.short).join(", ")}</span>
        <Chevron size={18} className={s.chevron} aria-hidden />
      </button>
    </div>
    <div id={contentId} className={s.body} hidden={!open}>
      <div className={s.menu} hidden={!!current}>
        {tools.map(({ id, icon: Icon, title, note }) => (
          <button key={id} type="button" className={`${s.tool} qz-no-glow`} onClick={() => setPicked(id)}>
            <span className={s.toolIcon}><Icon size={18} aria-hidden /></span>
            <span className={s.toolText}><strong>{title}</strong><span>{note}</span></span>
            <ChevronRight size={16} className={s.chevron} aria-hidden />
          </button>
        ))}
      </div>
      {tools.map((tool) => <div key={tool.id} className={s.detail} hidden={current?.id !== tool.id}>{tool.body}</div>)}
    </div>
  </section>;
}
