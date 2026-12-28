import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, EyeOff, Hand, KeyRound, Lock, Map as MapIcon, Pencil, Ticket, X } from "lucide-react";
import Mark from "./Mark";
import HelpButton from "../../help/HelpButton";
import { roomWords } from "./words";
import { createPortal } from "react-dom";
import type { StarChannel, StarDetail } from "../../api/stars";
import { useAuthStore } from "../../store/auth";
import { useOfficeFloorStore } from "../../store/officeFloor";
import { useDoorsStore } from "../../store/doors";
import { useStarsStore } from "../../store/stars";
import { useVoiceStore } from "../../store/voice";
import { IconBack, IconContacts } from "../icons";
import {
  fitCell,
  fits,
  mapBounds,
  moveRect,
  rectOf,
  resizeRect,
  ROOM_ICON,
  sameRect,
  type Rect,
} from "./office";
import { ActiveTime, activeSince } from "./ActiveTime";
import { apiError, can, doorKind, doorLabel, HIDDEN_PEOPLE_HINT, initials, passUntil, presenceName, roomDoor, splitHidden } from "./rules";
import s from "./Constellation.module.css";
import w from "./Work.module.css";
import { currentBooking, doorSign, hhmm, useBookings } from "./work";
import { compareNames, displayName } from "../../utils/profile";
import { CreateFloorDialog, FloorAccessDialog, RenameFloorDialog } from "./FloorDialog";

interface Props {
  detail: StarDetail;
  onBack?: () => void;
  /** Открыть экран комнаты (участники, модерация). */
  onOpenPlanet: (channel: StarChannel) => void;
  /** Добавить комнату на этаж. */
  onAddRoom: (floorId: string) => void;
}

interface Drag {
  id: string;
  mode: "move" | "resize";
  startX: number;
  startY: number;
  start: Rect;
}

/** Масштаб относительно «вписать в окно» (1). Больше 1 — крупнее, карту прокручивают. */
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const FIT_ZOOM = ZOOMS.indexOf(1);
/** Отступ окна карты (padding в .mapViewport) и рамка сетки. */
const VIEWPORT_PAD = 16;
/** Мельче этого клетки комнаты показываем компактно. */
const COMPACT_CELL = 20;

export default function OfficeMap({ detail, onBack, onOpenPlanet, onAddRoom }: Props) {
  const myId = useAuthStore((st) => st.user?.id);
  const voice = useVoiceStore();
  const deleteFloor = useStarsStore((st) => st.deleteFloor);
  const saveLayout = useStarsStore((st) => st.saveLayout);
  const refreshStar = useStarsStore((st) => st.refreshStar);
  const myKnock = useDoorsStore((st) => st.myKnock);
  const { bookings, now } = useBookings(detail);

  const floors = detail.floors;
  const floorId = useOfficeFloorStore((st) => st.byStar[detail.id]) ?? floors[0]?.id ?? null;
  const setOfficeFloor = useOfficeFloorStore((st) => st.setFloor);
  const setFloorId = (id: string | null) => {
    if (id) setOfficeFloor(detail.id, id);
  };
  const floor = floors.find((f) => f.id === floorId) ?? floors[0];
  const [zoomIndex, setZoomIndex] = useState(FIT_ZOOM);
  // Размер окна карты: клетка подбирается так, чтобы все Комнаты помещались целиком.
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [viewportEl, setViewportEl] = useState<HTMLDivElement | null>(null);
  const viewportRef = useCallback((el: HTMLDivElement | null) => setViewportEl(el), []);
  useEffect(() => {
    if (!viewportEl) return;
    const update = () =>
      setViewport({
        width: viewportEl.clientWidth - VIEWPORT_PAD * 2 - 2,
        height: viewportEl.clientHeight - VIEWPORT_PAD * 2 - 2,
      });
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(viewportEl);
    return () => observer.disconnect();
  }, [viewportEl]);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<string, Rect>>({});
  const [editVersion, setEditVersion] = useState(0);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [floorDialog, setFloorDialog] = useState<"create" | "access" | "rename" | null>(null);

  const canEdit = can(detail, "edit_map");
  const canAddRooms = can(detail, "manage_channels");
  const isClosed = (c: StarChannel) => doorKind(c) !== "open";
  const mustKnock = (c: StarChannel) => !roomDoor(detail, c, myId).entersFreely;

  useEffect(() => {
    if (floorId && !floors.some((f) => f.id === floorId)) setFloorId(floors[0]?.id ?? null);
  }, [floors, floorId]);

  const rooms = useMemo(
    () => detail.channels.filter((c) => c.kind === "planet" && c.floor_id === floor?.id),
    [detail.channels, floor?.id]
  );
  const placed = rooms.filter((c) => rectOf(c));
  const unplaced = rooms.filter((c) => !rectOf(c));

  const rectFor = (c: StarChannel): Rect => (editing && draft[c.id]) || rectOf(c)!;
  // Смотрим — только часть этажа с Комнатами; правим план — весь этаж, чтобы было куда двигать.
  const bounds = editing ? mapBounds([], 0) : mapBounds(placed.map((c) => rectOf(c)!));
  const cell = fitCell(viewport.width, viewport.height, bounds) * ZOOMS[zoomIndex];
  const compact = cell < COMPACT_CELL;
  const memberName = (userId: string) => {
    const p = Object.values(detail.voice ?? {}).flat().find((x) => x.user_id === userId);
    return p ? presenceName(detail, p) : (displayName(detail.members.find((m) => m.user.id === userId)?.user) ?? "?");
  };

  // Открыли гостевую ссылку — показываем этаж её Комнаты и подсвечиваем её.
  const mapFocus = useStarsStore((st) => st.mapFocus);
  const clearMapFocus = useStarsStore((st) => st.clearMapFocus);
  const [focused, setFocused] = useState<string | null>(null);
  useEffect(() => {
    if (mapFocus?.starId !== detail.id) return;
    const room = detail.channels.find((c) => c.id === mapFocus.channelId);
    clearMapFocus();
    if (!room?.floor_id) return;
    setFloorId(room.floor_id);
    setFocused(room.id);
    const timer = setTimeout(() => setFocused(null), 4000);
    return () => clearTimeout(timer);
  }, [mapFocus, detail.id, detail.channels, clearMapFocus]);
  const iAmIn = (c: StarChannel) => voice.channelId === c.id && voice.status !== "idle";

  const startEditing = () => {
    setDraft(Object.fromEntries(placed.map((c) => [c.id, rectOf(c)!])));
    setEditVersion(floor?.version ?? 0);
    setError(null);
    setStale(false);
    setEditing(true);
  };

  const cancelEditing = () => {
    setEditing(false);
    setDraft({});
    setDrag(null);
    setError(null);
    setStale(false);
  };

  // Кто-то другой поменял план, пока вы его правите.
  useEffect(() => {
    if (editing && floor && floor.version !== editVersion) setStale(true);
  }, [editing, floor, editVersion]);

  const save = async () => {
    if (!floor) return;
    setBusy(true);
    setError(null);
    try {
      await saveLayout(
        floor.id,
        editVersion,
        placed.map((c) => ({ channel_id: c.id, ...draft[c.id] }))
      );
      setEditing(false);
      setDraft({});
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const reloadPlan = async () => {
    await refreshStar(detail.id);
    cancelEditing();
  };

  const onPointerDown = (e: React.PointerEvent, c: StarChannel, mode: Drag["mode"]) => {
    if (!editing) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ id: c.id, mode, startX: e.clientX, startY: e.clientY, start: rectFor(c) });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const dx = Math.round((e.clientX - drag.startX) / cell);
    const dy = Math.round((e.clientY - drag.startY) / cell);
    const next = drag.mode === "move" ? moveRect(drag.start, dx, dy) : resizeRect(drag.start, dx, dy);
    const others = placed.filter((c) => c.id !== drag.id).map((c) => draft[c.id] ?? rectOf(c)!);
    if (fits(next, others)) {
      setBlocked(null);
      if (!sameRect(next, draft[drag.id])) setDraft((d) => ({ ...d, [drag.id]: next }));
    } else {
      // На занятое место не ставим — комната остаётся на последнем свободном.
      setBlocked(drag.id);
    }
  };

  const onPointerUp = () => {
    setDrag(null);
    setBlocked(null);
  };

  const onRoomClick = (c: StarChannel) => {
    if (editing) return;
    if (iAmIn(c)) {
      onOpenPlanet(c);
      return;
    }
    // Войти — или постучаться, если дверь закрыта.
    void useDoorsStore.getState().enterRoom(detail, c);
  };

  const removeFloor = async () => {
    if (!floor) return;
    if (!window.confirm(`Удалить «${floor.name}»? Его Комнаты переедут на другой этаж.`)) return;
    try {
      await deleteFloor(floor.id);
    } catch (err) {
      setError(apiError(err));
    }
  };

  return (
    <div className={s.map}>
      <div className={s.channelHeader}>
        {onBack && (
          <button type="button" className={s.iconBtn} onClick={onBack} aria-label="Назад">
            <IconBack />
          </button>
        )}
        <Mark icon={MapIcon} size={20} />
        <div className={s.channelTitle}>
          <span className={s.channelTitleName}>Карта офиса</span>
          <span className={s.channelTitleSub}>
            {editing
              ? "Перетаскивайте Комнаты, растягивайте за правый нижний угол"
              : "Нажмите на Комнату, чтобы войти"}
          </span>
        </div>
        <HelpButton article="office" className={s.iconBtn} label="Справка: карта офиса" />
      </div>

      <div className={s.mapToolbar}>
        <div className={s.floorTabs} role="tablist" aria-label="Этажи" data-tour="office-floors">
          {floors.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={f.id === floor?.id}
              className={f.id === floor?.id ? s.floorTabActive : s.floorTab}
              onClick={() => !editing && setFloorId(f.id)}
              disabled={editing && f.id !== floor?.id}
            >
              {f.access === "none" && (
                <span aria-label="Закрыт для участников" title="Доступ только выбранным участникам">
                  <Mark icon={Lock} />{" "}
                </span>
              )}
              {f.name}
              {canEdit && !editing && f.id === floor?.id && (
                <>
                  <span
                    role="button"
                    tabIndex={0}
                    className={`${s.floorTabTool} ${s.floorPeople}`}
                    title="Кому доступен этаж"
                    aria-label="Кому доступен этаж"
                    onClick={(e) => {
                      e.stopPropagation();
                      setFloorDialog("access");
                    }}
                  >
                    <IconContacts size={15} />
                  </span>
                  <span
                    role="button"
                    tabIndex={0}
                    className={s.floorTabTool}
                    title="Переименовать этаж"
                    aria-label="Переименовать этаж"
                    onClick={(e) => {
                      e.stopPropagation();
                      setFloorDialog("rename");
                    }}
                  >
                    <Pencil size={14} aria-hidden />
                  </span>
                  {floors.length > 1 && (
                    <span
                      role="button"
                      tabIndex={0}
                      className={s.floorTabTool}
                      title="Удалить этаж"
                      onClick={(e) => {
                        e.stopPropagation();
                        void removeFloor();
                      }}
                    >
                      <X size={14} aria-hidden />
                    </span>
                  )}
                </>
              )}
            </button>
          ))}
          {canEdit && !editing && (
            <button type="button" className={s.floorTab} onClick={() => setFloorDialog("create")}>
              + Этаж
            </button>
          )}
        </div>
      </div>

      <div className={s.mapViewport} data-tour="office-map" ref={viewportRef}>
        <div
          className={compact ? `${s.mapGrid} ${s.mapCompact}` : s.mapGrid}
          style={{
            width: bounds.w * cell,
            height: bounds.h * cell,
            backgroundSize: `${cell}px ${cell}px`,
            backgroundPosition: `${-bounds.x * cell}px ${-bounds.y * cell}px`,
          }}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          {placed.map((c) => {
            const r = rectFor(c);
            const inside = detail.voice?.[c.id] ?? [];
            // Кого мне не показывают («Скрывать, кто в комнате») — только счёт, без кружков.
            const { shown, hidden } = splitHidden(inside);
            const faces = [...shown].sort((a, b) => compareNames(memberName(a.user_id), memberName(b.user_id)));
            const capacity = c.capacity ?? 10;
            const mine = iAmIn(c) || inside.some((p) => p.user_id === myId);
            const full = inside.length >= capacity && !mine;
            const locked = mustKnock(c) && !mine;
            const knocking = myKnock?.channelId === c.id;
            const booked = currentBooking(bookings, c.id, now);
            const sign = doorSign(c, now);
            const pass = passUntil(detail, c.id);
            const extra = [
              booked ? `занято до ${hhmm(booked.ends_at)}: «${booked.title}»` : "",
              sign ? sign.text : "",
              pass ? `по гостевой ссылке до ${pass}` : "",
            ]
              .filter(Boolean)
              .map((x) => ` · ${x}`)
              .join("");
            const classes = [
              s.room,
              inside.length ? s.roomOccupied : "",
              mine ? s.roomMine : "",
              full && !editing ? s.roomFull : "",
              editing ? s.roomEditing : "",
              drag?.id === c.id ? s.roomDragging : "",
              blocked === c.id ? s.roomBlocked : "",
              focused === c.id ? s.roomFocused : "",
            ];
            return (
              <div
                key={c.id}
                role="button"
                tabIndex={0}
                className={classes.filter(Boolean).join(" ")}
                style={{
                  left: (r.x - bounds.x) * cell,
                  top: (r.y - bounds.y) * cell,
                  width: r.w * cell,
                  height: r.h * cell,
                }}
                title={
                  (editing
                    ? c.name
                    : mine
                      ? `${c.name} — вы здесь`
                      : full
                        ? `${c.name} — заполнена`
                        : knocking
                          ? `${c.name} — вы постучались, ждём ответа`
                          : locked
                            ? `${c.name} — ${doorLabel(doorKind(c))}, нажмите, чтобы постучаться`
                            : `${roomWords("work", c.name).enter} «${c.name}»`) + (editing ? "" : extra)
                }
                onPointerDown={(e) => onPointerDown(e, c, "move")}
                onClick={() => onRoomClick(c)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") onRoomClick(c);
                }}
              >
                <div className={s.roomHead}>
                  <Mark icon={ROOM_ICON[c.room_kind ?? "custom"]} />
                  <span className={s.roomName}>{c.name}</span>
                  {sign && !editing && <span aria-label={sign.text}><Mark icon={sign.Icon} /></span>}
                  {pass && !editing && <span aria-label={`по гостевой ссылке до ${pass}`}><Mark icon={Ticket} /></span>}
                  {isClosed(c) && (
                    <span
                      className={s.lock}
                      aria-label={doorLabel(doorKind(c))}
                    >
                      <Mark icon={knocking ? Hand : doorKind(c) === "personal" ? KeyRound : Lock} />
                    </span>
                  )}
                  {/* Тесно — оставляем место названию: только сколько внутри, без вместимости. */}
                  {compact ? (
                    inside.length > 0 && <span className={s.roomCount}>{inside.length}</span>
                  ) : (
                    <span className={s.roomCount}>
                      {inside.length}/{capacity}
                    </span>
                  )}
                </div>
                {!editing && <ActiveTime since={activeSince(detail, c.id)} className={s.roomActive} />}
                {booked && !editing && (
                  <div className={w.busyBadge}>
                    <Mark icon={CalendarDays} size={12} /> до {hhmm(booked.ends_at)} · {booked.title}
                  </div>
                )}
                {inside.length > 0 && r.h >= 2 && (
                  <div className={s.roomPeople}>
                    {faces.slice(0, 6).map((p) => (
                      <span key={p.user_id} className={s.roomPerson} title={memberName(p.user_id)}>
                        {initials(memberName(p.user_id))}
                      </span>
                    ))}
                    {faces.length > 6 && <span className={s.roomCount}>+{faces.length - 6}</span>}
                    {hidden > 0 && (
                      <span className={s.roomPerson} title={`${HIDDEN_PEOPLE_HINT}.`} aria-label="Кто внутри — скрыто">
                        <EyeOff size={12} aria-hidden />
                      </span>
                    )}
                  </div>
                )}
                {!editing && (
                  <button
                    type="button"
                    className={s.roomInfo}
                    title="Кто внутри и настройки Комнаты"
                    aria-label={`Открыть «${c.name}»`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenPlanet(c);
                    }}
                  >
                    ⋯
                  </button>
                )}
                {editing && (
                  <span
                    className={s.roomResize}
                    aria-label="Растянуть"
                    onPointerDown={(e) => onPointerDown(e, c, "resize")}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className={s.mapFooter}>
        {unplaced.length > 0 && canEdit && (
          <p className={s.hint}>
            Не поместились на этаж: {unplaced.map((c) => `«${c.name}»`).join(", ")}. Освободите
            место или перенесите их на другой этаж в настройках Комнаты.
          </p>
        )}
        {voice.error && !editing && <div className={s.error}>{voice.error}</div>}
        {stale && (
          <div className={s.error}>
            Пока вы редактировали, план этого этажа изменил кто-то другой.{" "}
            <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => void reloadPlan()}>
              Обновить карту
            </button>
          </div>
        )}
        {error && <div className={s.error}>{error}</div>}
        <div className={s.row}>
          {canEdit && !editing && floor && (
            <button type="button" className={s.secondary} onClick={startEditing}>
              Изменить план
            </button>
          )}
          {canEdit && !editing && floor && (
            <button type="button" className={s.secondary} onClick={() => setFloorDialog("access")}>
              <span className={s.floorPeople}>
                <IconContacts size={15} />
              </span>{" "}
              Доступ к этажу
            </button>
          )}
          {canAddRooms && floor && !editing && (
            <button type="button" className={s.secondary} onClick={() => onAddRoom(floor.id)}>
              + Комната
            </button>
          )}
          {editing && (
            <>
              <button type="button" className={s.primary} onClick={() => void save()} disabled={busy}>
                {busy ? "Сохраняем…" : "Сохранить план"}
              </button>
              <button type="button" className={s.secondary} onClick={cancelEditing} disabled={busy}>
                Отмена
              </button>
            </>
          )}
          <div className={s.zoom} role="group" aria-label="Масштаб карты">
            <button
              type="button"
              className={`${s.secondary} ${s.small}`}
              onClick={() => setZoomIndex((i) => Math.max(0, i - 1))}
              disabled={zoomIndex === 0}
              aria-label="Мельче"
              title="Мельче"
            >
              −
            </button>
            <button
              type="button"
              className={`${s.secondary} ${s.small}`}
              onClick={() => setZoomIndex(FIT_ZOOM)}
              disabled={zoomIndex === FIT_ZOOM}
              aria-label="Вписать в окно"
              title="Вписать в окно — видно все Комнаты"
            >
              ⤢
            </button>
            <button
              type="button"
              className={`${s.secondary} ${s.small}`}
              onClick={() => setZoomIndex((i) => Math.min(ZOOMS.length - 1, i + 1))}
              disabled={zoomIndex === ZOOMS.length - 1}
              aria-label="Крупнее"
              title="Крупнее"
            >
              +
            </button>
          </div>
        </div>
      </div>
      {/* В body: панели карты со «стеклом» создают свой слой и прятали бы окно под собой. */}
      {floorDialog === "create" &&
        createPortal(
          <CreateFloorDialog
            defaultName={`${floors.length + 1} этаж`}
            onClose={() => setFloorDialog(null)}
            onCreated={setFloorId}
          />,
          document.body
        )}
      {floorDialog === "access" &&
        floor &&
        createPortal(
          <FloorAccessDialog detail={detail} floor={floor} onClose={() => setFloorDialog(null)} />,
          document.body
        )}
      {floorDialog === "rename" &&
        floor &&
        createPortal(<RenameFloorDialog floor={floor} onClose={() => setFloorDialog(null)} />, document.body)}
    </div>
  );
}
