import { useEffect, useState, type ReactNode } from "react";
import type { StarChannel, StarDetail } from "../../api/stars";
import { useVoiceStore } from "../../store/voice";
import { useAuthStore } from "../../store/auth";
import { useRoomActivities } from "../../store/roomActivities";
import { socket } from "../../ws/socket";
import { apiError } from "./rules";
import ScreenStages from "./ScreenStages";
import { useRoomReadOnly, useStageScreens, type RoomSharer } from "./roomScreens";
import { canOpenScreenWindow } from "../../platform/screenWindow";
import { useScreenWindow } from "../../store/screenWindow";
import FocusOrbit from "./FocusOrbit";
import RoomTools from "./RoomTools";
import { focusAt } from "./roomActivityMath";
import RoomBoard from "./RoomBoard";
import RoomVideo from "./RoomVideo";
import ActivityFrame from "./ActivityFrame";
import s from "./RoomActivities.module.css";

export default function RoomActivities({ detail, channel, sharers, controls, miniControls, children }: {
  detail: StarDetail; channel: StarChannel; sharers: RoomSharer[]; controls: ReactNode;
  /** Кнопки разговора для мини-формы поверх показа. */
  miniControls: ReactNode;
  /** Люди в Комнате: сразу под вкладками, инструменты — в полосе над кнопками разговора. */
  children?: ReactNode;
}) {
  const sharerId = sharers[0]?.userId ?? null;
  const sharerKey = sharers.map((sharer) => sharer.userId).join(",");
  const myId = useAuthStore((st) => st.user?.id);
  const status = useVoiceStore((st) => st.status);
  const room = useRoomActivities((st) => st.rooms[channel.id]);
  const load = useRoomActivities((st) => st.load);
  const openWindow = useScreenWindow((st) => st.open);
  const closeWindow = useScreenWindow((st) => st.close);
  // undefined — отдельного окна нет; null — в нём оба показа.
  const detached = useScreenWindow((st) => (st.target?.channelId === channel.id ? st.target.sharerId : undefined));
  const [view, setView] = useState<"screen" | "board" | "video" | null>(sharerId ? "screen" : null);
  const [error, setError] = useState<string | null>(null);
  const present = detail.voice?.[channel.id] ?? [];
  const confirmed = present.some((p) => p.user_id === myId);
  const readOnly = useRoomReadOnly(detail);
  const canClear = ["owner", "admin", "moderator"].includes(detail.my_role) || present.some((p) => p.user_id === myId && p.is_host);
  useEffect(() => {
    setView(sharerId ? "screen" : null); setError(null);
  }, [channel.id]);
  // Начался показ (в том числе второй) — открываем «Экран», если ничего другого не смотрели.
  useEffect(() => { if (sharerKey) setView((current) => current ?? "screen"); }, [sharerKey]);
  useEffect(() => {
    if (room?.video?.playing && room.video.file_id) setView((current) => current ?? "video");
  }, [room?.video?.playing, room?.video?.file_id]);
  // Посетитель по гостевой ссылке видит людей и показ экрана; доска и видео — для участников.
  const visitor = detail.my_role === "visitor";
  useEffect(() => {
    if (visitor || !confirmed || status !== "connected") return;
    let active = true;
    const refresh = () => void load(detail.id, channel.id).then(() => { if (active) setError(null); }).catch((err) => {
      if (active) setError(apiError(err, "Не удалось загрузить активности комнаты"));
    });
    refresh();
    const off = socket.onStatus((open) => { if (open) refresh(); });
    const timer = setInterval(refresh, 30_000);
    return () => { active = false; off(); clearInterval(timer); };
  }, [detail.id, channel.id, confirmed, status, load, visitor]);
  const stageScreens = useStageScreens(detail, channel, sharers, setError);
  // «Орбита фокуса» — для работы: только в комнатах рабочих Звёзд.
  const focus = room?.ready && detail.kind === "work";
  const fullscreenControls = <>{controls}{focus && <FocusOrbit detail={detail} channel={channel} room={room} readOnly={readOnly} compact />}</>;
  return (
    <div className={s.activities}>
      <div className={s.tabs} role="group" aria-label="Активности комнаты">
        {([ [null, "Участники"], ["screen", "Экран"], ["board", "Доска"], ["video", "Видео"] ] as const)
          // Ученик в «Путеводной» общего видео не видит — там его и не предлагаем.
          .filter(([id]) => (!visitor || id === null || id === "screen") && (detail.kind !== "guide" || id !== "video")).map(([id, label]) =>
          <button key={id ?? "people"} type="button" className={view === id ? s.activeButton : s.button}
            aria-pressed={view === id} onClick={() => setView(id)}>{label}{id === "screen" && sharers.length > 1 ? " · идут 2 показа" : id === "screen" && sharerId ? " · идёт показ"
              : id === "video" && room?.video?.playing ? " · смотрим" : ""}</button>)}
        {/* Идущий таймер виден сразу: управление им — в полосе «Инструменты». */}
        {focus && <FocusOrbit detail={detail} channel={channel} room={room} readOnly={readOnly} compact />}
      </div>
      {error && <div role="alert" className={s.error}>{error}
        <button type="button" className={s.button} onClick={() => void load(detail.id, channel.id).then(() => setError(null))
          .catch((err) => setError(apiError(err, "Не удалось загрузить активности")))}>Повторить</button>
      </div>}
      {view === "screen" && (sharers.length ? <ScreenStages
        placeInside={detail.kind !== "gaming" ? "в Комнате" : "на Планете"}
        controls={fullscreenControls}
        pointers={Object.values(room?.pointers ?? {})}
        people={present.length}
        miniControls={miniControls}
        onDetach={canOpenScreenWindow() ? (sharer) => openWindow({ starId: detail.id, channelId: channel.id, sharerId: sharer }) : undefined}
        detached={detached}
        onReturn={closeWindow}
        screens={stageScreens}
      /> : <p className={s.hint}>Сейчас никто не показывает экран. Начать показ можно кнопкой в панели разговора.</p>)}
      {(view === "board" || view === "video") && !room?.ready && !error && <p className={s.hint}>Подключаем активности комнаты…</p>}
      {view === "board" && room?.ready && <ActivityFrame title="Общая доска" controls={fullscreenControls}>
        <RoomBoard key={channel.id} starId={detail.id} channelId={channel.id} room={room} readOnly={readOnly} canClear={canClear} />
      </ActivityFrame>}
      {view === "video" && room?.ready && <ActivityFrame title="Совместный просмотр" controls={fullscreenControls}>
        <RoomVideo key={channel.id} detail={detail} channel={channel} room={room} readOnly={readOnly} />
      </ActivityFrame>}
      {children}
    </div>
  );
}

/** Полоса «Инструменты» в созвоне: закреплена между участниками и кнопками разговора. */
export function RoomToolsDock({ detail, channel }: { detail: StarDetail; channel: StarChannel }) {
  const room = useRoomActivities((st) => st.rooms[channel.id]);
  const readOnly = useRoomReadOnly(detail);
  const ready = room?.ready && detail.kind === "work";
  const focus = ready ? focusAt(room.focus, Date.now() + room.clockOffset) : null;
  const note = !focus || focus.phase === "done" ? "Общий таймер" : !focus.running ? "На паузе" : focus.phase === "work" ? "Идёт работа" : "Идёт перерыв";
  return <RoomTools key={channel.id} docked detail={detail} channel={channel} focusNote={note}
    focus={ready ? <FocusOrbit detail={detail} channel={channel} room={room} readOnly={readOnly} /> : undefined} />;
}
