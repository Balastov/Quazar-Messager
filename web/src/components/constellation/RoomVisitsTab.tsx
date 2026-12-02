import { useCallback, useEffect, useState } from "react";
import { starsApi, type StarDetail, type StarRoomVisit } from "../../api/stars";
import { apiError } from "./rules";
import { useStarDisplayName } from "./StarProfiles";
import { visitEndedBadly, visitWhen } from "./visitText";
import s from "./Constellation.module.css";
import g from "./Gaming.module.css";

const PAGE = 50;

/** «Посещения комнат» рабочей Звезды: кто, когда вошёл и вышел. Видят владелец и админы; телефонов здесь нет. */
export default function RoomVisitsTab({ detail }: { detail: StarDetail }) {
  const displayName = useStarDisplayName(detail);
  const rooms = detail.channels.filter((c) => c.kind === "planet");
  const people = [...detail.members].sort((a, b) =>
    (displayName(a.user) ?? "").localeCompare(displayName(b.user) ?? "", "ru"));
  const [room, setRoom] = useState("");
  const [person, setPerson] = useState("");
  const [visits, setVisits] = useState<StarRoomVisit[]>([]);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (before?: string) => {
    setBusy(true);
    setError(null);
    try {
      const page = await starsApi.roomVisits(detail.id, {
        ...(room ? { channel_id: room } : {}),
        ...(person ? { user_id: person } : {}),
        ...(before ? { before } : {}),
      });
      setVisits((prev) => (before ? [...prev, ...page] : page));
      setDone(page.length < PAGE);
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  }, [detail.id, room, person]);

  useEffect(() => {
    void load();
  }, [load]);

  const who = (v: StarRoomVisit) =>
    v.user ? (displayName(v.user) ?? v.user.username) : `${v.guest_name || "Гость"} (гость по ссылке)`;

  return (
    <div className={g.form}>
      <p className={s.hint}>
        Кто и когда был в комнатах Звезды и чем закончился визит. История хранится 90 дней.
        «Связь оборвалась» и «закрыт автоматически» — выход не по кнопке: время выхода может быть примерным.
      </p>
      <div className={g.visitFilters}>
        <select className={s.select} value={room} aria-label="Комната" onChange={(e) => setRoom(e.target.value)}>
          <option value="">Все комнаты</option>
          {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <select className={s.select} value={person} aria-label="Участник" onChange={(e) => setPerson(e.target.value)}>
          <option value="">Все участники</option>
          {people.map((m) => <option key={m.user.id} value={m.user.id}>{displayName(m.user)}</option>)}
        </select>
      </div>
      {error && <div className={s.error}>{error}</div>}
      {visits.length === 0 && !busy && !error && <p className={s.hint}>Посещений пока нет.</p>}
      {visits.map((v) => (
        <div key={v.id} className={g.visitRow}>
          <div className={g.visitMain}>
            <span className={g.visitWho}>
              {v.user ? (
                <button type="button" className={g.visitPerson} title="Только этот человек" onClick={() => setPerson(v.user!.id)}>
                  {who(v)}
                </button>
              ) : who(v)}
              {v.visitor ? <span className={g.visitNote}> · по гостевой ссылке</span> : null}
              <span className={g.visitNote}> · «{v.channel_name || "комната удалена"}»</span>
            </span>
            <span className={g.visitWhen}>
              {visitWhen(v.joined_at, v.left_at)}
              {v.left_at && (
                <span className={visitEndedBadly(v.end_reason) ? g.visitBad : undefined}> · {v.end_label || "—"}</span>
              )}
            </span>
          </div>
        </div>
      ))}
      {!done && visits.length > 0 && (
        <button type="button" className={`${s.secondary} ${s.small}`} disabled={busy}
          onClick={() => void load(visits[visits.length - 1].joined_at)}>
          Раньше
        </button>
      )}
    </div>
  );
}
