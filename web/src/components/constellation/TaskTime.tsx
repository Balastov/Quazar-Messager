import { useEffect, useRef, useState } from "react";
import { starTasksApi, type StarTask, type TaskTime as Entry } from "../../api/starTasks";
import type { StarDetail } from "../../api/stars";
import { useAuthStore } from "../../store/auth";
import { apiError } from "./rules";
import { useStarDisplayName } from "./StarProfiles";
import { byPerson, digits, estimateText, MAX_ENTRY_MINUTES, spentMinutes, spentText } from "./taskHours";
import s from "./Constellation.module.css";
import t from "./StarTasks.module.css";

interface PairProps {
  label: string;
  first: { name: string; unit: string; length: number; value: string; set: (value: string) => void };
  second: { name: string; unit: string; length: number; value: string; set: (value: string) => void };
}

/** Два числа через черту: ДД/ЧЧ или ЧЧ/ММ. */
export function TimePair({ label, first, second }: PairProps) {
  return (
    <div className={t.pair} role="group" aria-label={label}>
      {[first, second].map((part, index) => (
        <span className={t.part} key={part.unit}>
          {index > 0 && <span aria-hidden>/</span>}
          <input
            className={s.input} inputMode="numeric" autoComplete="off" placeholder={part.unit} aria-label={part.name}
            value={part.value} onChange={(event) => part.set(digits(event.target.value, part.length))}
          />
        </span>
      ))}
    </div>
  );
}

interface Props {
  detail: StarDetail;
  task: StarTask;
  canLog: boolean;
  /** Начали вводить время, но ещё не списали. */
  onDraft: (pending: boolean) => void;
}

export default function TaskTime({ detail, task, canLog, onDraft }: Props) {
  const myId = useAuthStore((state) => state.user?.id);
  const nameOf = useStarDisplayName(detail);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [hours, setHours] = useState("");
  const [minutes, setMinutes] = useState("");
  const [comment, setComment] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Меняется после удачной записи: повтор после обрыва связи не спишет время дважды.
  const requestId = useRef(crypto.randomUUID());
  const request = useRef(0);

  const load = async () => {
    const id = ++request.current;
    try {
      const items = await starTasksApi.time(task.star_id, task.id);
      if (request.current === id) setEntries(items);
    } catch (cause) {
      if (request.current === id) setError(apiError(cause, "Не удалось загрузить списанное время"));
    }
  };

  // Задача приходит заново на каждое изменение задач Звезды — вместе с ней обновляем и записи.
  useEffect(() => {
    void load();
    return () => { request.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task]);

  const total = spentMinutes(hours, minutes);
  const pending = !!(hours || minutes || comment.trim());
  useEffect(() => { onDraft(pending); }, [pending, onDraft]);

  const act = async (action: () => Promise<unknown>, done: () => void, failure: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      done();
      await load();
    } catch (cause) {
      setError(apiError(cause, failure));
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!total) return setError("Укажите, сколько времени списать");
    if (total > MAX_ENTRY_MINUTES) return setError("Одной записью можно списать до 99 часов 59 минут");
    if (!comment.trim()) return setError("Напишите, на что ушло время");
    void act(
      () => starTasksApi.logTime(task.star_id, task.id, { request_id: requestId.current, minutes: total, comment: comment.trim() }),
      () => { requestId.current = crypto.randomUUID(); setHours(""); setMinutes(""); setComment(""); },
      "Не удалось списать время",
    );
  };

  const remove = (id: string) => void act(
    () => starTasksApi.deleteTime(task.star_id, task.id, id),
    () => setRemoving(null),
    "Не удалось удалить запись",
  );

  const person = (id: string | null) => {
    const member = detail.members.find((item) => item.user.id === id);
    return member ? nameOf(member.user) : "Бывший участник";
  };

  const spent = entries?.reduce((sum, entry) => sum + entry.minutes, 0) ?? task.spent_minutes;
  const estimate = task.estimate_hours ? task.estimate_hours * 60 : 0;
  const people = byPerson(entries ?? []);

  return (
    <section className={t.time} aria-label="Учёт времени">
      <div className={t.timeHead}>
        <strong>Списано {spentText(spent)}</strong>
        {estimate > 0 && <span data-over={spent > estimate || undefined}>
          {spent > estimate ? `на ${spentText(spent - estimate)} больше оценки` : `из ${estimateText(task.estimate_hours!)}`}
        </span>}
      </div>
      {estimate > 0 && <div className={t.bar} data-over={spent > estimate || undefined} aria-hidden>
        <span style={{ width: `${Math.min(100, (spent / estimate) * 100)}%` }} />
      </div>}
      {people.length > 1 && <div className={t.context}>
        {people.map(([id, sum]) => <span key={id ?? "gone"}>{person(id)}: {spentText(sum)}</span>)}
      </div>}
      {canLog && <form className={t.log} onSubmit={submit}>
        <TimePair
          label="Списать время"
          first={{ name: "Часы", unit: "чч", length: 2, value: hours, set: setHours }}
          second={{ name: "Минуты", unit: "мм", length: 2, value: minutes, set: setMinutes }}
        />
        <input
          className={s.input} aria-label="Комментарий" placeholder="Что сделано" maxLength={500}
          value={comment} onChange={(event) => setComment(event.target.value)}
        />
        <button type="submit" className={s.secondary} disabled={busy}>Списать</button>
      </form>}
      {error && <div role="alert" className={s.error}>{error}</div>}
      {!!entries?.length && <ul className={t.entries}>
        {entries.map((entry) => <li key={entry.id}>
          <div className={t.entryHead}>
            <strong>{person(entry.user_id)}</strong>
            <span>{new Date(entry.created_at).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
            <b>{spentText(entry.minutes)}</b>
            {canLog && entry.user_id === myId && (removing === entry.id
              ? <>
                <button type="button" className={t.remove} data-sure disabled={busy} onClick={() => remove(entry.id)}>Удалить</button>
                <button type="button" className={t.remove} disabled={busy} onClick={() => setRemoving(null)}>Оставить</button>
              </>
              : <button type="button" className={t.remove} aria-label="Удалить запись" title="Удалить запись" onClick={() => setRemoving(entry.id)}>✕</button>)}
          </div>
          <span className={t.entryText}>{entry.comment}</span>
        </li>)}
      </ul>}
    </section>
  );
}
