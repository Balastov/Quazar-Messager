import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, CircleDot, Plus, Repeat, X } from "lucide-react";
import { starsApi, type StarBooking, type StarChannel, type StarDetail } from "../../api/stars";
import { useBackButton } from "../../platform/backButton";
import { usePhoneLayout } from "../../navigation/usePhoneLayout";
import { useAuthStore } from "../../store/auth";
import { useStarsStore } from "../../store/stars";
import { displayName } from "../../utils/profile";
import { IconPlanet } from "../icons";
import { AgendaDialog } from "./AgendaView";
import { agendaRights } from "./agenda";
import {
  addDays, addMonths, bookable, clock, DAY_MIN, dateTitle, dayNumber, dayTitle, duration, endInstant, freeSpans, monthOf, monthTitle,
  mskDay, mskInstant, mskMinutes, mskWall, openFrom, pickSpan, slotsOf, useRoomCalendar, weekOf, weekTitle, WORK_FROM, WORK_TO,
  type CalendarMode, type Slot, type Span,
} from "./calendar";
import { describeRepeat, WEEKDAY_SHORT } from "./repeat";
import { apiError } from "./rules";
import { bookingRange, currentBooking, useBookings } from "./work";
import { BookingDialog, CancelSeriesDialog } from "./WorkRoom";
import s from "./Constellation.module.css";
import c from "./RoomCalendar.module.css";

const MODES: { value: CalendarMode; label: string }[] = [
  { value: "day", label: "День" },
  { value: "week", label: "Неделя" },
  { value: "month", label: "Месяц" },
];
const NONE: StarBooking[] = [];

/** Выбранное, но ещё не забронированное время. */
interface Draft extends Span {
  day: string;
}

/** Календарь броней Комнаты — вместо самой Комнаты: неделя сеткой, день циферблатом, месяц обзором. */
export default function RoomCalendar({ detail, channel }: { detail: StarDetail; channel: StarChannel }) {
  const { mode, setMode, close, open } = useRoomCalendar();
  const phone = usePhoneLayout();
  const myId = useAuthStore((st) => st.user?.id);
  const cancelBooking = useStarsStore((st) => st.cancelBooking);
  // Ближайшие брони Звезды: по ним видно, какие комнаты заняты, а их смена — знак перечитать календарь.
  const { bookings: near, now } = useBookings(detail);
  const today = mskDay(now);
  const [day, setDay] = useState(today);
  const [loaded, setLoaded] = useState<{ key: string; list: StarBooking[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [form, setForm] = useState<{ from: Date; to: Date; title?: string } | "new" | null>(null);
  const [shown, setShown] = useState<StarBooking | null>(null);
  const [editing, setEditing] = useState<StarBooking | null>(null);
  const [cancelling, setCancelling] = useState<StarBooking | null>(null);
  const [agenda, setAgenda] = useState<{ booking: StarBooking; edit: boolean } | null>(null);
  useBackButton(close);

  const days = useMemo(() => (mode === "month" ? monthOf(day) : weekOf(day)), [mode, day]);
  const [first, last] = [days[0], days[days.length - 1]];
  const key = `${channel.id}/${first}/${last}`;

  useEffect(() => {
    let stale = false;
    starsApi
      .bookings(detail.id, mskInstant(first, 0).toISOString(), mskInstant(last, DAY_MIN).toISOString())
      .then((list) => {
        if (stale) return;
        setLoaded({ key, list: list.filter((b) => b.channel_id === channel.id) });
        setError(null);
      })
      .catch((err) => !stale && setError(apiError(err, "Не удалось загрузить брони")));
    return () => {
      stale = true;
    };
  }, [detail.id, channel.id, first, last, key, near]);

  const ready = loaded?.key === key;
  const bookings = ready ? loaded.list : NONE;
  const byDay = useMemo(() => new Map(days.map((d) => [d, slotsOf(bookings, d)])), [days, bookings]);
  const slots = byDay.get(day) ?? [];
  const isMine = useCallback(
    (b: StarBooking) => !!myId && (b.created_by === myId || b.attendees.includes(myId)),
    [myId]
  );
  const nameOf = useCallback(
    (id: string | null) => (id && id === myId ? "Вы" : displayName(detail.members.find((m) => m.user.id === id)?.user) ?? "бывший участник"),
    [detail.members, myId]
  );
  const tone = (b: StarBooking) =>
    [isMine(b) ? c.mine : "", Date.parse(b.ends_at) <= now ? c.past : Date.parse(b.starts_at) <= now ? c.now : ""].join(" ");

  const go = (to: string) => {
    setDraft(null);
    setDay(to);
  };
  const step = (n: number) => go(mode === "month" ? addMonths(day, n) : addDays(day, mode === "day" ? n : n * 7));
  const title = mode === "month" ? monthTitle(day) : mode === "week" ? weekTitle(days) : phone ? dateTitle(day) : dayTitle(day);
  const rooms = detail.channels.filter(bookable);
  const pick = (span: Span, d = day) => setForm({ from: mskInstant(d, span.from), to: endInstant(d, Math.min(span.from + 60, span.to)) });

  const cancel = (b: StarBooking) => {
    setShown(null);
    if (b.series_id) {
      setCancelling(b);
      return;
    }
    if (!window.confirm(`Отменить бронь «${b.title}»?`)) return;
    void cancelBooking(b).catch((err) => setError(apiError(err, "Не удалось отменить")));
  };

  const strip = (dial: boolean) => (
    <div className={dial ? c.minis : c.strip} role="group" aria-label="Дни недели">
      {weekOf(day).map((d, i) => (
        <button key={d} type="button" className={d === day ? c.on : ""} aria-pressed={d === day} aria-label={dayTitle(d)} onClick={() => go(d)}>
          <small>{WEEKDAY_SHORT[i]}</small>
          {dial ? (
            <span className={c.mini}>
              <Dial slots={byDay.get(d) ?? []} tone={tone} hand={d === today ? mskMinutes(now) : null} size={82} />
              <b className={d === today ? c.today : ""}>{dayNumber(d)}</b>
            </span>
          ) : (
            <>
              <b className={d === today ? c.today : ""}>{dayNumber(d)}</b>
              <span className={c.dots}>
                {(byDay.get(d) ?? []).slice(0, 3).map((x) => <i key={x.booking.id} className={isMine(x.booking) ? c.mine : ""} />)}
              </span>
            </>
          )}
        </button>
      ))}
    </div>
  );

  const grid = (columns: string[]) => (
    <Grid
      days={columns} byDay={byDay} now={now} today={today} tone={tone} nameOf={nameOf} draft={draft} phone={phone}
      onDraft={setDraft} onShow={setShown}
    >
      {draft && (
        <QuickBook
          key={`${draft.day}/${draft.from}/${draft.to}`} channel={channel} draft={draft} onClose={() => setDraft(null)}
          onMore={(text) => {
            setForm({ from: mskInstant(draft.day, draft.from), to: endInstant(draft.day, draft.to), title: text });
            setDraft(null);
          }}
        />
      )}
    </Grid>
  );

  return (
    <section className={c.calendar} aria-label={`Календарь: ${channel.name}`} data-testid="room-calendar">
      <div className={c.top}>
        <div className={c.rooms}>
          {rooms.map((r) => {
            const busy = !!currentBooking(near, r.id, now);
            return (
              <button
                key={r.id} type="button" className={r.id === channel.id ? c.on : ""} aria-pressed={r.id === channel.id}
                title={busy ? "Сейчас занята" : "Сейчас свободна"}
                onClick={() => {
                  if (r.id === channel.id) return;
                  setDraft(null);
                  open(r.id);
                  void useStarsStore.getState().selectChannel(r.id);
                }}
              >
                <i className={busy ? c.busy : ""} aria-hidden />
                {r.name}
              </button>
            );
          })}
        </div>
        <button type="button" className={c.round} aria-label="Закрыть календарь" title="Вернуться в Комнату" onClick={close}><X size={17} /></button>
      </div>
      <div className={c.toolbar}>
        <button type="button" className={c.round} aria-label="Назад по датам" onClick={() => step(-1)}><ChevronLeft size={18} /></button>
        <h2 className={c.title} aria-live="polite">{title}</h2>
        <button type="button" className={c.round} aria-label="Вперёд по датам" onClick={() => step(1)}><ChevronRight size={18} /></button>
        {day !== today && <button type="button" className={c.plain} onClick={() => go(today)}>Сегодня</button>}
        <div className={c.modes} role="group" aria-label="Вид календаря">
          {MODES.map((m) => (
            <button key={m.value} type="button" className={mode === m.value ? c.on : ""} aria-pressed={mode === m.value}
              onClick={() => { setDraft(null); setMode(m.value); }}>
              {m.label}
            </button>
          ))}
        </div>
        <button type="button" className={c.go} onClick={() => {
          const free = freeSpans(slots, day, now)[0];
          if (free) pick(free);
          else setForm("new");
        }}>
          <Plus size={16} aria-hidden /> Забронировать
        </button>
      </div>
      {error && <div className={s.error} role="alert">{error}</div>}

      {mode === "week" && (phone ? <>{strip(false)}{grid([day])}</> : grid(days))}
      {mode === "day" && (
        <div className={c.dayView}>
          <DayDial slots={slots} day={day} now={now} today={today} tone={tone} ready={ready} />
          <DayList slots={slots} day={day} now={now} tone={tone} nameOf={nameOf} ready={ready} onShow={setShown} onPick={pick} />
          {strip(true)}
        </div>
      )}
      {mode === "month" && (
        <div className={c.month}>
          {WEEKDAY_SHORT.map((d) => <span key={d} className={c.monthHead}>{d}</span>)}
          {days.map((d) => {
            const list = byDay.get(d) ?? [];
            const most = phone ? 3 : list.length > 3 ? 2 : 3;
            return (
              <button key={d} type="button" className={`${c.monthDay} ${d.slice(0, 7) !== day.slice(0, 7) ? c.other : ""}`}
                aria-label={`${dayTitle(d)}, встреч: ${list.length}`} onClick={() => { go(d); setMode("day"); }}>
                <b className={d === today ? c.today : ""}>{dayNumber(d)}</b>
                {list.slice(0, most).map((x) => (
                  <span key={x.booking.id} className={`${c.monthItem} ${tone(x.booking)}`}>{phone ? "" : `${clock(x.from)} ${x.booking.title}`}</span>
                ))}
                {list.length > most && <small>{phone ? "+" : "ещё "}{list.length - most}</small>}
              </button>
            );
          })}
        </div>
      )}
      <div className={c.legend}>
        <span><i className={c.mine} />Мои встречи</span>
        <span><i />Встречи коллег</span>
        <span><i className={c.now} />Идёт сейчас</span>
        <em>Время московское</em>
      </div>

      {shown && (
        <Portal>
          <BookingCard
            detail={detail} booking={bookings.find((b) => b.id === shown.id) ?? shown} nameOf={nameOf} now={now} myId={myId}
            onClose={() => setShown(null)} onCancel={cancel}
            onEdit={(b) => { setShown(null); setEditing(b); }}
            onAgenda={(b, edit) => { setShown(null); setAgenda({ booking: b, edit }); }}
          />
        </Portal>
      )}
      {form && (
        <Portal><BookingDialog detail={detail} channel={channel} preset={form === "new" ? undefined : form} onClose={() => setForm(null)} /></Portal>
      )}
      {editing && <Portal><BookingDialog key={editing.id} detail={detail} channel={channel} editing={editing} onClose={() => setEditing(null)} /></Portal>}
      {cancelling && <Portal><CancelSeriesDialog booking={cancelling} onClose={() => setCancelling(null)} /></Portal>}
      {agenda && (
        <Portal><AgendaDialog key={agenda.booking.id} detail={detail} booking={bookings.find((b) => b.id === agenda.booking.id) ?? agenda.booking} startEditing={agenda.edit} onClose={() => setAgenda(null)} /></Portal>
      )}
    </section>
  );
}

function Portal({ children }: { children: React.ReactNode }) {
  return createPortal(children, document.body);
}

/** Карточка встречи: что, когда, кто — и действия тем, кому можно. */
function BookingCard({ detail, booking: b, nameOf, now, myId, onClose, onEdit, onCancel, onAgenda }: {
  detail: StarDetail;
  booking: StarBooking;
  nameOf: (id: string | null) => string;
  now: number;
  myId?: string;
  onClose: () => void;
  onEdit: (b: StarBooking) => void;
  onCancel: (b: StarBooking) => void;
  onAgenda: (b: StarBooking, edit: boolean) => void;
}) {
  useBackButton(onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const rights = agendaRights(detail, b, myId, now);
  const change = Date.parse(b.ends_at) > now && (b.created_by === myId || detail.my_role === "owner" || detail.my_role === "admin");
  return (
    <div className={s.overlay} onClick={onClose}>
      <div className={`${s.dialog} ${c.card}`} role="dialog" aria-modal="true" aria-label={b.title} onClick={(e) => e.stopPropagation()}>
        <div className={s.dialogHeader}>
          <h3 className={s.dialogTitle}>{b.title}</h3>
          <button type="button" className={s.close} onClick={onClose} aria-label="Закрыть">✕</button>
        </div>
        <dl className={c.facts}>
          <dt>Когда</dt><dd>{bookingRange(b)}</dd>
          <dt>Кто бронирует</dt><dd>{nameOf(b.created_by)}</dd>
          {b.attendees.length > 0 && <><dt>Позвали</dt><dd>{b.attendees.map(nameOf).join(", ")}</dd></>}
          {b.repeat && <><dt>Повтор</dt><dd>{describeRepeat(b.repeat, mskWall(b.starts_at))}</dd></>}
          {b.record && <><dt>Запись</dt><dd>включится сама</dd></>}
        </dl>
        <div className={c.cardActions}>
          {(b.agenda || rights.edit) && (
            <button type="button" className={s.secondary} onClick={() => onAgenda(b, !b.agenda)}>{b.agenda ? "Повестка" : "Написать повестку"}</button>
          )}
          {change && <button type="button" className={s.secondary} onClick={() => onEdit(b)}>Изменить</button>}
          {change && <button type="button" className={s.danger} onClick={() => onCancel(b)}>Отменить</button>}
        </div>
      </div>
    </div>
  );
}

/** Бронь в одно касание: тема — и готово. Остальное — в обычном окне по «Подробнее». */
function QuickBook({ channel, draft, onClose, onMore }: { channel: StarChannel; draft: Draft; onClose: () => void; onMore: (title: string) => void }) {
  const book = useStarsStore((st) => st.book);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useBackButton(onClose);
  // Время у нижнего края — подкручиваем сетку, чтобы окошко было видно целиком.
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => {
    void box.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, []);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await book(channel.id, {
        title: title.trim() || "Встреча",
        starts_at: mskInstant(draft.day, draft.from).toISOString(),
        ends_at: endInstant(draft.day, draft.to).toISOString(),
        attendees: [],
        record: true,
      });
      onClose();
    } catch (err) {
      setError(apiError(err, "Не удалось забронировать"));
      setBusy(false);
    }
  };
  return (
    <form
      ref={box} className={c.quick} aria-label="Новая бронь"
      onSubmit={(e) => { e.preventDefault(); void submit(); }}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <small>{dayTitle(draft.day)} · {clock(draft.from)}–{clock(draft.to)}</small>
      <input className={s.input} value={title} maxLength={100} autoFocus placeholder="О чём встреча?" aria-label="Тема" onChange={(e) => setTitle(e.target.value)} />
      {error && <div className={s.error} role="alert">{error}</div>}
      <div>
        <button type="button" className={c.plain} onClick={() => onMore(title)}>Подробнее</button>
        <button type="submit" className={c.go} disabled={busy}>Забронировать</button>
      </div>
    </form>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** Сетка «дни × часы». Мышью время выделяют протягиванием, касанием — нажатием (час). */
function Grid({ days, byDay, now, today, tone, nameOf, draft, phone, onDraft, onShow, children }: {
  days: string[];
  byDay: Map<string, Slot[]>;
  now: number;
  today: string;
  tone: (b: StarBooking) => string;
  nameOf: (id: string | null) => string;
  draft: Draft | null;
  phone: boolean;
  onDraft: (draft: Draft | null) => void;
  onShow: (b: StarBooking) => void;
  children?: React.ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const drag = useRef<{ day: string; from: number; column: HTMLElement } | null>(null);
  const byMouse = useRef(false);
  const [dragging, setDragging] = useState(false);
  useLayoutEffect(() => {
    const box = scroller.current;
    if (box && body.current) box.scrollTop = (body.current.offsetHeight * WORK_FROM) / DAY_MIN - 10;
  }, []);

  const minuteAt = (column: HTMLElement, y: number) => {
    const box = column.getBoundingClientRect();
    return Math.min(DAY_MIN - 1, Math.max(0, ((y - box.top) / box.height) * DAY_MIN));
  };
  const select = (day: string, from: number, to: number) => {
    const span = pickSpan(byDay.get(day) ?? [], day, now, from, to);
    onDraft(span && { day, ...span });
  };
  const down = (e: PointerEvent<HTMLDivElement>, day: string) => {
    byMouse.current = e.pointerType !== "touch";
    if (e.button !== 0 || !byMouse.current || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const column = e.currentTarget;
    column.setPointerCapture?.(e.pointerId);
    drag.current = { day, from: minuteAt(column, e.clientY), column };
    setDragging(true);
    select(day, drag.current.from, drag.current.from);
  };
  const move = (e: PointerEvent) => {
    const from = drag.current;
    if (from) select(from.day, from.from, minuteAt(from.column, e.clientY));
  };
  const up = () => {
    drag.current = null;
    setDragging(false);
  };
  const place = (span: Span): CSSProperties => ({
    top: `${(span.from / DAY_MIN) * 100}%`,
    height: `${((span.to - span.from) / DAY_MIN) * 100}%`,
  });
  const column = draft ? days.indexOf(draft.day) : -1;
  const nowAt = mskMinutes(now);

  return (
    <div className={c.week} ref={scroller} style={{ "--days": days.length } as CSSProperties}>
      {days.length > 1 && (
        <div className={c.weekHead}>
          <span />
          {days.map((d, i) => <div key={d}>{WEEKDAY_SHORT[i]} <b className={d === today ? c.today : ""}>{dayNumber(d)}</b></div>)}
        </div>
      )}
      <div className={c.weekBody} ref={body}>
        <div className={c.hours} aria-hidden>{HOURS.map((h) => <span key={h} style={{ top: `${(h / 24) * 100}%` }}>{h ? `${h}:00` : ""}</span>)}</div>
        {days.map((d, i) => {
          const closed = openFrom(d, now);
          return (
            <div
              key={d} className={`${c.column} ${d === today ? c.columnToday : ""} ${days.length > 1 && i > 4 ? c.weekend : ""}`}
              data-day={d} onPointerDown={(e) => down(e, d)} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
              onClick={(e) => {
                // Мышь уже выбрала время при нажатии, здесь — касание: им время не тянут, а прокручивают.
                if (byMouse.current || (e.target as HTMLElement).closest("button")) return;
                const at = minuteAt(e.currentTarget, e.clientY);
                select(d, Math.floor(at / 30) * 30, Math.floor(at / 30) * 30);
              }}
            >
              {closed > 0 && <div className={c.gone} style={place({ from: 0, to: closed })} />}
              {(byDay.get(d) ?? []).map((x) => {
                const long = x.to - x.from;
                return (
                  <button
                    key={x.booking.id} type="button" className={`${c.event} ${tone(x.booking)} ${long < 45 ? c.short : ""}`} style={place(x)}
                    title={`${x.booking.title} · ${clock(x.from)}–${clock(x.to)} · ${nameOf(x.booking.created_by)}`} onClick={() => onShow(x.booking)}
                  >
                    <b className={long <= 60 ? c.line : ""}>{x.booking.title}{x.booking.repeat && <Repeat size={11} aria-label="повторяется" />}</b>
                    <small>{clock(x.from)}<span className={c.until}>–{clock(x.to)}</span>{phone && ` · ${nameOf(x.booking.created_by)}`}</small>
                    {!phone && long >= 90 && <small>{nameOf(x.booking.created_by)}</small>}
                  </button>
                );
              })}
              {draft?.day === d && <div className={c.draft} style={place(draft)}><Plus size={14} aria-hidden />{clock(draft.from)}–{clock(draft.to)}</div>}
              {d === today && <div className={c.nowLine} style={{ top: `${(nowAt / DAY_MIN) * 100}%` }}><span>{clock(nowAt)}</span></div>}
            </div>
          );
        })}
        {/* Окошко — рядом с выделением: справа от него, у последних дней — слева. Пока тянут — не мешает. */}
        {draft && !dragging && (
          <div
            className={`${c.popover} ${days.length > 1 ? (column < 4 ? c.popRight : c.popLeft) : ""}`}
            style={{
              "--column": column,
              [draft.to > 21 * 60 ? "bottom" : "top"]:
                `${draft.to > 21 * 60 ? 100 - (draft.from / DAY_MIN) * 100 : ((days.length > 1 ? draft.from : draft.to) / DAY_MIN) * 100}%`,
            } as CSSProperties}
          >
            {children}
          </div>
        )}
      </div>
    </div>
  );
}

/** Циферблат: 12 часов на круге, каждое время — на своём обычном месте часов. */
function Dial({ slots, tone, hand, size, window = { from: WORK_FROM, to: WORK_TO }, big = false }: {
  slots: Slot[];
  tone: (b: StarBooking) => string;
  hand: number | null;
  size: number;
  window?: Span;
  big?: boolean;
}) {
  const center = size / 2;
  const radius = big ? center - 46 : center - 6;
  const width = big ? 30 : 7;
  const point = (r: number, minutes: number) => {
    const a = ((minutes % 720) / 720) * 2 * Math.PI - Math.PI / 2;
    return `${(center + r * Math.cos(a)).toFixed(2)} ${(center + r * Math.sin(a)).toFixed(2)}`;
  };
  const inWindow = (m: number) => (window.from < window.to ? m >= window.from && m < window.to : m >= window.from || m < window.to);
  // Ночное окно (20–8) — два куска одного дня: 0–8 и 20–24.
  const parts = window.from < window.to ? [window] : [{ from: 0, to: window.to }, { from: window.from, to: DAY_MIN }];
  const arcs = slots.flatMap((x) =>
    parts.map((p) => ({ x, from: Math.max(x.from, p.from), to: Math.min(x.to, p.to) })).filter((a) => a.to > a.from)
  );
  const labels = Array.from({ length: 12 }, (_, i) => (window.from / 60 + i) % 24);
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className={c.dial} aria-hidden>
      <circle cx={center} cy={center} r={radius} fill="none" className={c.ring} strokeWidth={width} />
      {big && labels.map((h, i) => {
        const [x, y] = point(radius + 31, h * 60).split(" ");
        return (
          <g key={h}>
            <text x={x} y={y} className={c.hour}>{i ? h : `${h}·${window.to / 60}`}</text>
            {[0, 15, 30, 45].map((q) => (
              <path key={q} className={c.tick} d={`M${point(radius - 22, h * 60 + q)}L${point(radius - (q ? 26 : 31), h * 60 + q)}`} />
            ))}
          </g>
        );
      })}
      {arcs.map(({ x, from, to }) => {
        const gap = big ? 2.5 : 0;
        // Полный круг дугой не рисуется — чуть не доводим.
        const end = Math.max(from + gap + 1, Math.min(to - gap, from + 719));
        return (
          <path
            key={`${x.booking.id}/${from}`} fill="none" strokeWidth={big ? width - 6 : width} className={`${c.arc} ${tone(x.booking)}`}
            d={`M${point(radius, from + gap)}A${radius} ${radius} 0 ${end - from > 360 ? 1 : 0} 1 ${point(radius, end)}`}
          />
        );
      })}
      {hand !== null && inWindow(hand) && (
        <path className={c.hand} strokeWidth={big ? 4 : 2.5} d={`M${point(radius - (big ? 34 : 5), hand)}L${point(radius + (big ? 17 : 5), hand)}`} />
      )}
    </svg>
  );
}

/** Большой циферблат дня: занята ли комната и надолго ли. */
function DayDial({ slots, day, now, today, tone, ready }: {
  slots: Slot[]; day: string; now: number; today: string; tone: (b: StarBooking) => string; ready: boolean;
}) {
  const at = mskMinutes(now);
  const isToday = day === today;
  const [night, setNight] = useState(isToday && (at < WORK_FROM || at >= WORK_TO));
  const current = isToday ? slots.find((x) => x.from <= at && x.to > at) : undefined;
  const state = (() => {
    if (!ready) return { title: "…", sub: "", next: "" };
    if (day < today) return { title: "Прошло", sub: slots.length ? `встреч: ${slots.length}` : "встреч не было", next: "" };
    if (!isToday) {
      const free = freeSpans(slots, day, now).reduce((sum, x) => sum + x.to - x.from, 0);
      if (openFrom(day, now) >= DAY_MIN) return { title: "Рано", sub: "бронь — за 60 дней", next: "" };
      return slots.length
        ? { title: free ? "Есть места" : "Занята", sub: `встреч: ${slots.length}`, next: free ? `днём свободно ${duration(free)}` : "" }
        : { title: "Свободна", sub: "весь день", next: "" };
    }
    if (current) {
      // Встречи встык — одна сплошная занятость.
      let end = current.to;
      for (const x of slots) if (x.from <= end && x.to > end) end = x.to;
      const next = slots.find((x) => x.from >= end);
      return { title: "Занята", sub: `до ${clock(end)}`, next: end >= DAY_MIN ? "" : next ? `потом свободна ${duration(next.from - end)}` : "потом свободна" };
    }
    const next = slots.find((x) => x.from > at);
    return { title: "Свободна", sub: next ? `до ${clock(next.from)}` : "до конца дня", next: "" };
  })();
  const window = night ? { from: WORK_TO, to: WORK_FROM } : { from: WORK_FROM, to: WORK_TO };
  // На другой половине суток тоже что-то есть — кнопка об этом скажет.
  const hidden = slots.some((x) => (night ? x.to > WORK_FROM && x.from < WORK_TO : x.from < WORK_FROM || x.to > WORK_TO));
  return (
    <div className={c.dialCard}>
      <div className={c.dialBox}>
        <Dial slots={slots} tone={tone} hand={isToday ? at : null} size={440} window={window} big />
        <div className={c.center} role="status">
          <IconPlanet size={34} />
          <b>{state.title}</b>
          <span>{state.sub}</span>
          <em>{state.next}</em>
        </div>
      </div>
      <button type="button" className={`${c.plain} ${c.half}`} onClick={() => setNight(!night)}>
        {night ? "День, 8–20" : "Вечер и ночь"}
        {hidden && <CircleDot size={13} aria-label="там есть встречи" />}
      </button>
    </div>
  );
}

/** Список дня: встречи и свободные окна между ними. */
function DayList({ slots, day, now, tone, nameOf, ready, onShow, onPick }: {
  slots: Slot[];
  day: string;
  now: number;
  tone: (b: StarBooking) => string;
  nameOf: (id: string | null) => string;
  ready: boolean;
  onShow: (b: StarBooking) => void;
  onPick: (span: Span) => void;
}) {
  const rows = [
    ...slots.map((slot) => ({ at: slot.from, slot, free: null })),
    ...(ready ? freeSpans(slots, day, now) : []).map((free) => ({ at: free.from, slot: null, free })),
  ].sort((a, b) => a.at - b.at);
  return (
    <div className={c.list}>
      {ready && rows.length === 0 && <p className={s.hint}>{openFrom(day, now) >= DAY_MIN && day > mskDay(now) ? "Бронировать можно на 60 дней вперёд" : "Встреч нет"}</p>}
      {rows.map((row) =>
        row.slot ? (
          <button key={row.slot.booking.id} type="button" className={`${c.item} ${tone(row.slot.booking)}`} onClick={() => onShow(row.slot.booking)}>
            <span>{clock(row.slot.from)}<small>{clock(row.slot.to)}</small></span>
            <span>
              <b>{row.slot.booking.title}{row.slot.booking.repeat && <Repeat size={12} aria-label="повторяется" />}</b>
              <small>
                {Date.parse(row.slot.booking.starts_at) <= now && Date.parse(row.slot.booking.ends_at) > now ? "Идёт сейчас · " : ""}
                {nameOf(row.slot.booking.created_by)}
              </small>
            </span>
          </button>
        ) : (
          <button key={`free${row.free.from}`} type="button" className={c.free} onClick={() => onPick(row.free)}>
            <span>{clock(row.free.from)}–{clock(row.free.to)}</span>
            <b>Свободно {duration(row.free.to - row.free.from)}</b>
            <Plus size={16} aria-label="Забронировать" />
          </button>
        )
      )}
    </div>
  );
}
