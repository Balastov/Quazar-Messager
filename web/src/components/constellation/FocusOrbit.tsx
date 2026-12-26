import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { StarChannel, StarDetail } from "../../api/stars";
import { useAuthStore } from "../../store/auth";
import { useRoomActivities, type RoomCache } from "../../store/roomActivities";
import type { FocusAction } from "../../api/roomActivities";
import { displayName } from "../../utils/profile";
import { IconFocusRestart, IconPlayerBreak, IconPlayerPause, IconPlayerPlay, IconPlayerStop } from "../icons";
import { apiError } from "./rules";
import { clock, focusAt, remaining } from "./roomActivityMath";
import s from "./RoomActivities.module.css";

export default function FocusOrbit({ detail, channel, room, readOnly, compact = false }: {
  detail: StarDetail; channel: StarChannel; room: RoomCache; readOnly: boolean; compact?: boolean;
}) {
  const myId = useAuthStore((st) => st.user?.id);
  const action = useRoomActivities((st) => st.focus);
  const [now, setNow] = useState(Date.now);
  // Выбор времени до старта и управление идущим сеансом раскрываются отдельно.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [work, setWork] = useState(25);
  const [rest, setRest] = useState(5);
  // Цикл «работа — перерыв» по кругу: по умолчанию включён.
  const [loopSetting, setLoopSetting] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const serverNow = now + room.clockOffset;
  const focus = focusAt(room.focus, serverNow);
  const active = !!focus && focus.phase !== "done";
  const present = detail.voice?.[channel.id] ?? [];
  const canControl = !readOnly && (!focus || myId === focus.owner_id ||
    ["owner", "admin", "moderator"].includes(detail.my_role) ||
    present.some((p) => p.user_id === myId && p.is_host) || !present.some((p) => p.user_id === focus.owner_id));
  const owner = displayName(detail.members.find((m) => m.user.id === focus?.owner_id)?.user) ?? "Ведущий";
  const run = async (kind: FocusAction, loop = loopSetting) => {
    setBusy(true); setError(null);
    try { await action(detail.id, channel.id, kind, work, rest, loop); return true; }
    catch (err) { setError(apiError(err, "Не удалось изменить таймер")); return false; }
    finally { setBusy(false); }
  };
  const validTime = Number.isInteger(work) && Number.isInteger(rest) && work >= 1 && work <= 180 && rest >= 1 && rest <= 60;
  const start = async () => {
    if (!(await run("start"))) return;
    setSettingsOpen(false);
    // Пауза и «Завершить» — сразу под рукой у того, кто запустил.
    setManageOpen(true);
  };
  const open = active ? manageOpen : settingsOpen;
  const seconds = focus ? remaining(focus, serverNow) : 0;
  // До старта — выбор для нового сеанса, во время сеанса — его настройка (меняет тот, кто управляет).
  const looping = active ? !!focus.loop : loopSetting;
  const loopButton = (
    <button type="button" className={looping ? s.loopOn : s.loop} aria-pressed={looping}
      disabled={busy || (active && !canControl)}
      title={looping ? "По кругу: после перерыва снова работа, пока сеанс не завершат" : "Один круг: после перерыва сеанс закончится"}
      aria-label={looping ? "Цикл работы и перерыва включён" : "Цикл работы и перерыва выключен"}
      onClick={() => (active ? void run("loop", !focus.loop) : setLoopSetting(!loopSetting))}>
      <RefreshCw size={16} aria-hidden />
    </button>
  );
  // Фокус заново: в сеансе — с полным временем работы, после завершения — новый сеанс с теми же настройками.
  const restartLabel = focus
    ? active
      ? `Фокус заново: снова ${Math.round(focus.work_seconds / 60)} мин работы для всей комнаты`
      : `Снова фокус: ${Math.round(focus.work_seconds / 60)} / ${Math.round(focus.break_seconds / 60)} мин, как в прошлый раз`
    : "";
  const restartButton = focus && (
    <button type="button" className={s.restart} disabled={busy || readOnly || (active && !canControl)}
      title={restartLabel} aria-label={restartLabel} onClick={() => void run("restart", !!focus.loop)}>
      <IconFocusRestart size={18} />
    </button>
  );
  // Кнопки плеера: пауза ‖ / продолжить ▶, к перерыву Zzz, завершить ■. Подпись — в подсказке.
  const pauseButton = active && (
    <button type="button" className={s.playerButton} disabled={busy || !canControl}
      title={focus.running ? "Пауза" : "Продолжить"} aria-label={focus.running ? "Пауза" : "Продолжить"}
      onClick={() => void run(focus.running ? "pause" : "resume")}>
      {focus.running ? <IconPlayerPause size={16} /> : <IconPlayerPlay size={16} />}
    </button>
  );
  const duration = focus?.phase === "work" ? focus.work_seconds : focus?.break_seconds ?? 1;
  const progress = active ? Math.min(1, seconds / duration) : 0;
  if (compact) return active ? <div className={s.focusCompact} role="timer">
    <strong>{focus.phase === "work" ? "Фокус" : "Общий перерыв"} · {clock(seconds)}</strong>
    {!focus.running && <span>На паузе</span>}
    {canControl && pauseButton}
    {error && <span role="alert" className={s.error}>{error}</span>}
  </div> : null;
  return (
    <section className={s.focus} aria-label="Орбита фокуса">
      <div className={s.focusHead}>
        <svg width="30" height="30" viewBox="0 0 44 44" aria-hidden>
          <circle cx="22" cy="22" r="18" fill="none" stroke="currentColor" strokeOpacity="0.16" strokeWidth="3" />
          <circle cx="22" cy="22" r="18" fill="none" stroke="currentColor" strokeWidth="3"
            strokeDasharray={`${progress * 113.1} 113.1`} transform="rotate(-90 22 22)" />
        </svg>
        <div className={s.focusTitle}>
          <strong>{active ? focus.phase === "work" ? "Фокус" : "Общий перерыв" : "Орбита фокуса"}</strong>
          {!active && <span className={s.hint}>{focus ? "Сеанс завершён. Можно начать новый." : "Работаем вместе, затем отдыхаем"}</span>}
        </div>
        {active && <span className={focus.running ? s.countdown : `${s.countdown} ${s.countdownPaused}`} role="timer"
          aria-label={focus.running ? `Осталось ${clock(seconds)}` : `На паузе, осталось ${clock(seconds)}`}>{clock(seconds)}</span>}
        {restartButton}
        {(active || open) && loopButton}
        {active ? <button type="button" className={s.button} onClick={() => setManageOpen(!open)} aria-expanded={open}>
          Управление
        </button> : <>
          <button type="button" className={s.button} onClick={() => setSettingsOpen(!open)} aria-expanded={open}
            title="Сменить время" aria-label={`Сменить время: фокус ${work} мин, перерыв ${rest} мин`}>{work} / {rest}</button>
          <button type="button" className={s.primary} disabled={busy || readOnly || !validTime}
            title={validTime ? "Запустить таймер для всей комнаты" : "Фокус — от 1 до 180 минут, перерыв — от 1 до 60"}
            onClick={() => void start()}>Начать</button>
        </>}
      </div>
      {open && <div className={s.focusActions}>
        {!active ? <>
          <button type="button" className={s.button} onClick={() => { setWork(25); setRest(5); }}>25 / 5</button>
          <button type="button" className={s.button} onClick={() => { setWork(50); setRest(10); }}>50 / 10</button>
          <label className={s.smallLabel}>Фокус, мин <input type="number" min={1} max={180} value={work}
            onChange={(e) => setWork(Number(e.target.value))} /></label>
          <label className={s.smallLabel}>Перерыв, мин <input type="number" min={1} max={60} value={rest}
            onChange={(e) => setRest(Number(e.target.value))} /></label>
        </> : <>
          {pauseButton}
          {focus.phase === "work" && <button type="button" className={s.playerButton} disabled={busy || !canControl}
            title="К перерыву" aria-label="К перерыву" onClick={() => void run("break")}><IconPlayerBreak size={16} /></button>}
          <button type="button" className={`${s.playerButton} ${s.playerStop}`} disabled={busy || !canControl}
            title="Завершить" aria-label="Завершить" onClick={() => void run("stop")}><IconPlayerStop size={16} /></button>
          {!canControl && <span className={s.hint}>Таймером управляет {owner}</span>}
        </>}
      </div>}
      {error && <p role="alert" className={s.error}>{error}</p>}
    </section>
  );
}
