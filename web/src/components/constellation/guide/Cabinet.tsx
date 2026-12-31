import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Folder, Link2, UserPlus } from "lucide-react";
import type { QueueEntry } from "../../../api/guide";
import type { StarChannel, StarDetail } from "../../../api/stars";
import { useGuideStore } from "../../../store/guide";
import { sortChannels, useStarsStore } from "../../../store/stars";
import { useVoiceStore } from "../../../store/voice";
import { avatarColors } from "../../../utils/avatarColor";
import { socket } from "../../../ws/socket";
import UnreadBadge from "../../chat/UnreadBadge";
import { IconGear } from "../../icons";
import Button from "../../ui/Button";
import { initials } from "../rules";
import { VoiceBar } from "../VoiceBar";
import AddPupilDialog from "./AddPupilDialog";
import DecideDialog from "./DecideDialog";
import LinkDialog from "./LinkDialog";
import { offSchedule, problem, queueText, roomPlan } from "./text";
import s from "../Constellation.module.css";
import m from "../StarMenu.module.css";
import g from "./Guide.module.css";

const POLL_MS = 20_000;

/** Ученики и Очередь этой Звезды: по событиям, а на случай потерянных — раз в 20 секунд. */
export function useGuideSync(detail: StarDetail | undefined) {
  const starId = detail?.kind === "guide" ? detail.id : null;
  useEffect(() => {
    if (!starId) return;
    const load = () => void useGuideStore.getState().load(starId).catch(() => {});
    load();
    const timer = setInterval(load, POLL_MS);
    const off = socket.onStatus((open) => { if (open) load(); });
    return () => { clearInterval(timer); off(); };
  }, [starId]);
}

/** Кто ждёт: свои — «Впустить», остальные — «Решить». Не по графику — в жёлтой рамке. */
export function QueueRow({ detail, entry, onError, plain = false }: {
  detail: StarDetail; entry: QueueEntry; onError: (text: string | null) => void;
  /** Без кнопки: этого человека зовёт «Следующий». */
  plain?: boolean;
}) {
  const [deciding, setDeciding] = useState(false);
  const [busy, setBusy] = useState(false);
  const enter = useGuideStore((st) => st.enter);
  const late = offSchedule(entry);
  const admit = async () => {
    setBusy(true);
    onError(null);
    await enter(detail.id, entry.channel_id!).catch((err) => onError(problem(err, "Не удалось впустить. Попробуйте ещё раз.")));
    setBusy(false);
  };
  return (
    <div className={late ? `${g.waiting} ${g.offSchedule}` : g.waiting}>
      <span className={g.face} style={{ background: avatarColors(entry.name) }} aria-hidden>{initials(entry.name)}</span>
      <span className={g.who}>
        <b>{entry.name}</b>
        <small>{queueText(entry)}</small>
      </span>
      {!entry.known ? <Button look="primary" onClick={() => setDeciding(true)}>Решить</Button>
        : !plain && <Button disabled={busy} onClick={() => void admit()}>Впустить</Button>}
      {/* В портале: стекло колонки — свой слой, окно внутри него сжалось бы до её ширины. */}
      {deciding && createPortal(<DecideDialog detail={detail} entry={entry} onClose={() => setDeciding(false)} />, document.body)}
    </div>
  );
}

/** «Кабинет» — левая колонка «Путеводной»: Очередь и ученики вместо каналов и карты офиса. */
export default function Cabinet({ detail, activeChannelId, filesActive, onOpenFiles, onOpenChannel, onOpenSettings }: {
  detail: StarDetail;
  activeChannelId: string | null;
  filesActive: boolean;
  onOpenFiles: () => void;
  onOpenChannel: (channel: StarChannel) => void;
  onOpenSettings: () => void;
}) {
  const guide = useGuideStore((st) => st.byStar[detail.id]);
  const unread = useStarsStore((st) => st.unread);
  const here = useVoiceStore((st) => (st.status === "idle" ? null : st.channelId));
  const [adding, setAdding] = useState(false);
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const queue = guide?.queue ?? [];
  const rooms = sortChannels(detail.channels).filter((c) => c.kind === "planet");
  // Комната, где из учеников никого, — архив: её видит только учитель.
  const people = new Map(guide?.rooms.map((r) => [r.channel_id, r.people.length]));
  const archive = rooms.filter((c) => people.get(c.id) === 0);
  const pupils = rooms.filter((c) => !archive.includes(c));
  const label = (text: ReactNode) => <h3 className={g.label}>{text}</h3>;
  const roomRow = (c: StarChannel, plan: string) => {
    const active = c.id === activeChannelId && !filesActive;
    const count = unread[c.id]?.count ?? 0;
    const live = c.id === here;
    return (
      <button key={c.id} type="button" className={`${m.item} ${m.room} ${active ? m.active : ""}`}
        aria-current={active ? "page" : undefined} onClick={() => onOpenChannel(c)}>
        <span className={g.face} style={{ background: avatarColors(c.name) }} aria-hidden>{initials(c.name)}</span>
        <span className={m.text}>
          <span className={m.title}><span className={count ? `${m.name} ${m.nameUnread}` : m.name}>{c.name}</span></span>
          <span className={live ? `${m.sub} ${m.subLive}` : m.sub}>
            <span className={m.subText}>{live ? "Вы сейчас здесь" : plan}</span>
          </span>
        </span>
        <UnreadBadge count={count} mentions={0} />
      </button>
    );
  };

  return (
    <div className={s.sidebar}>
      <div className={s.sidebarHeader}>
        <div className={s.starTitle} data-tour="star-header">
          <span className={s.starName}>Кабинет</span>
          <span className={s.starMeta}>{detail.name}</span>
        </div>
        <button type="button" className={m.tool} onClick={onOpenSettings} aria-label="Настройки Звезды" title="Настройки Звезды">
          <IconGear />
        </button>
      </div>
      <div className={s.channels}>
        <section aria-label="Очередь" aria-live="polite">
          {label(queue.length ? `Очередь · ${queue.length}` : "Очередь: никто не ждёт")}
          {queue.map((entry) => <QueueRow key={entry.id} detail={detail} entry={entry} onError={setError}
            plain={!offSchedule(entry) && entry.id === guide?.next_id} />)}
          {error && <p className={s.error} role="alert">{error}</p>}
        </section>
        <section aria-label="Ученики">
          {label("Ученики")}
          {pupils.map((c) => roomRow(c, roomPlan(guide?.rooms.find((r) => r.channel_id === c.id))))}
          {!pupils.length && <p className={m.none}>Добавьте первого ученика или отправьте ссылку: кто придёт, появится в Очереди.</p>}
        </section>
        {!!archive.length && <section aria-label="Архив">
          {label("Архив")}
          {archive.map((c) => roomRow(c, "Видите только вы"))}
        </section>}
        <div className={m.card}>
          <button type="button" className={m.item} onClick={() => setLinking(true)}>
            <Link2 size={18} aria-hidden /><span className={m.text}>Ссылка для учеников</span><ChevronRight size={16} aria-hidden />
          </button>
          <button type="button" className={filesActive ? `${m.item} ${m.active}` : m.item} onClick={onOpenFiles}
            aria-current={filesActive ? "page" : undefined}>
            <Folder size={18} aria-hidden /><span className={m.text}>Все файлы</span><ChevronRight size={16} aria-hidden />
          </button>
        </div>
      </div>
      <div className={`${s.sidebarFooter} ${g.footer}`}>
        <VoiceBar />
        <Button className={s.wide} look={pupils.length ? "secondary" : "primary"} onClick={() => setAdding(true)}>
          <UserPlus size={16} aria-hidden /> Добавить ученика
        </Button>
      </div>
      {linking && createPortal(<LinkDialog detail={detail} onClose={() => setLinking(false)} />, document.body)}
      {adding && createPortal(<AddPupilDialog detail={detail} onOpenChannel={onOpenChannel} onClose={() => setAdding(false)} />, document.body)}
    </div>
  );
}
