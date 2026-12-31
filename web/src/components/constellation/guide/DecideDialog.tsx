import { useState, type ReactNode } from "react";
import type { GuideRoom, QueueDecision, QueueEntry } from "../../../api/guide";
import type { StarDetail } from "../../../api/stars";
import { useGuideStore } from "../../../store/guide";
import { useVoiceStore } from "../../../store/voice";
import Button from "../../ui/Button";
import Dialog from "../Dialog";
import { problem, sameName } from "./text";
import s from "../Constellation.module.css";
import g from "./Guide.module.css";

const NO_ROOMS: GuideRoom[] = [];

/**
 * Кто-то новый в Очереди. Пока учитель не решил, тот не видит ни людей, ни переписки.
 * Сначала — кто это: знакомый с нового устройства, новый ученик или гость в чью-то Комнату. Прошлую переписку
 * открываем только после переспроса, если человек назвался иначе: ошибка показала бы чужое.
 */
export default function DecideDialog({ detail, entry, onClose }: { detail: StarDetail; entry: QueueEntry; onClose: () => void }) {
  const decide = useGuideStore((st) => st.decide);
  const rooms = useGuideStore((st) => st.byStar[detail.id]?.rooms ?? NO_ROOMS).filter((r) => r.people.length || r.channel_id === entry.channel_id);
  const at = useVoiceStore((st) => (st.status !== "idle" && st.starId === detail.id ? st.channelId : null));
  // Комната, куда просится гость; пусто — ещё решаем, кто это.
  const [room, setRoom] = useState(entry.channel_id);
  const [asking, setAsking] = useState<{ text: string; yes: string; decision: QueueDecision } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameOf = (id: string | null) => detail.channels.find((c) => c.id === id)?.name ?? "Комната";
  const people = rooms.flatMap((r) => r.people.map((p) => ({ ...p, room: r.channel_id })))
    .filter((p, i, all) => all.findIndex((x) => x.id === p.id) === i)
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  const alike = people.filter((p) => sameName(p.name, entry.name));

  const pick = async (decision: QueueDecision) => {
    setBusy(true);
    setError(null);
    try {
      await decide(detail.id, entry, decision);
      onClose();
    } catch (err) {
      setError(problem(err, "Не получилось. Попробуйте ещё раз."));
      setBusy(false);
    }
  };
  const option = (title: string, note: ReactNode, onPick: () => void) => (
    <button key={title} type="button" className={g.option} disabled={busy} onClick={onPick}>
      <b>{title}</b>
      <span>{note}</span>
    </button>
  );
  const askWho = (id: string) => {
    const p = people.find((x) => x.id === id);
    if (p) setAsking({
      text: `Человек назвался «${entry.name}». Открыть ему Комнату «${nameOf(p.room)}» как «${p.name}»? ${p.history ? "Он увидит всю прошлую переписку, файлы и доску." : "Он увидит то же, что и с прежнего устройства."}`,
      yes: `Да, это ${p.name}`, decision: { choice: "same", person_id: p.id },
    });
  };

  const who = <>
    {alike.map((p) => option(alike.length > 1 ? `Это ${p.name}, Комната «${nameOf(p.room)}»` : `Это ${p.name}`,
      `Откроется Комната «${nameOf(p.room)}», а это устройство мы запомним`, () => void pick({ choice: "same", person_id: p.id })))}
    {people.length > alike.length && <select className={s.select} value="" disabled={busy} aria-label="Это другой ученик"
      onChange={(e) => askWho(e.target.value)}>
      <option value="">{alike.length ? "Это другой ученик…" : "Это ученик из списка…"}</option>
      {people.filter((p) => !alike.includes(p)).map((p) => (
        <option key={p.id} value={p.id}>{p.name === nameOf(p.room) ? p.name : `${p.name} · ${nameOf(p.room)}`}</option>
      ))}
    </select>}
    {option("Новый ученик", "Появится отдельная Комната с пустой перепиской", () => void pick({ choice: "pupil" }))}
    {!!rooms.length && option("Гость в чью-то Комнату", "Родитель, второй врач — на одну встречу или насовсем",
      () => setRoom(at ?? rooms[0].channel_id))}
  </>;
  const where = room && <>
    {!entry.channel_id && <label className={s.label}>
      В какую Комнату
      <select className={s.select} value={room} disabled={busy} onChange={(e) => setRoom(e.target.value)}>
        {rooms.map((r) => <option key={r.channel_id} value={r.channel_id}>{nameOf(r.channel_id)}</option>)}
      </select>
    </label>}
    {at === room && option("Только на эту встречу", "Увидит лишь то, что будет в Комнате с этой минуты и до конца встречи",
      () => void pick({ choice: "one", channel_id: room }))}
    {option("Добавить насовсем, с этого момента", "Прошлая переписка останется скрытой", () => void pick({ choice: "now", channel_id: room }))}
    {option("Добавить насовсем, со всей историей", `Увидит всё, что было в Комнате «${nameOf(room)}»`, () => setAsking({
      text: `Человек назвался «${entry.name}». Открыть ему всю прошлую переписку, файлы и доску Комнаты «${nameOf(room)}»?`,
      yes: "Да, открыть", decision: { choice: "all", channel_id: room },
    }))}
    {option("Новая Комната на всех", `Личная переписка «${nameOf(room)}» останется отдельно`, () => void pick({ choice: "new", channel_id: room }))}
    {at !== room && <p className={s.hint}>Вы сейчас не в этой Комнате: {entry.name} останется в Очереди, пока вы туда не войдёте.</p>}
  </>;

  return (
    <Dialog title={room ? `${entry.name}: в Комнату «${nameOf(room)}»` : `Кто пришёл: «${entry.name}»?`} onClose={onClose}>
      {asking ? <p role="alert">{asking.text}</p> : <>
        <p className={s.hint}>Пока вы не решили, {entry.name} не видит ни людей, ни переписки.</p>
        <div className={s.list}>{room ? where : who}</div>
      </>}
      {error && <div className={s.error} role="alert">{error}</div>}
      <div className={s.dialogActions}>
        {asking ? <>
          <Button disabled={busy} onClick={() => setAsking(null)}>Назад</Button>
          <Button look="primary" disabled={busy} onClick={() => void pick(asking.decision)}>{asking.yes}</Button>
        </> : <>
          {room && !entry.channel_id && <Button look="quiet" disabled={busy} onClick={() => setRoom(null)}>Назад</Button>}
          <Button disabled={busy} onClick={() => void pick({ choice: "no" })}>Не впускать</Button>
          <Button look="quiet" disabled={busy} onClick={onClose}>Решу позже</Button>
        </>}
      </div>
    </Dialog>
  );
}
