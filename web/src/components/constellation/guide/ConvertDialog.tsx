import { useEffect, useState } from "react";
import { guideApi, type ConvertPlan, type ConvertPupil } from "../../../api/guide";
import type { StarDetail } from "../../../api/stars";
import { useAuthStore } from "../../../store/auth";
import { useStarsStore } from "../../../store/stars";
import { plural } from "../repeat";
import BusinessCard from "../../premium/BusinessCard";
import Button from "../../ui/Button";
import Dialog from "../Dialog";
import { problem } from "./text";
import s from "../Constellation.module.css";
import g from "./Guide.module.css";

const NEW = "new", LEAVE = "";

/** Кто пишет в Комнату кроме самого ученика и учителя: их переписку он бы увидел. */
export const strangers = (channel: ConvertPlan["channels"][number], family: string[]) =>
  channel.others || channel.authors.some((id) => !family.includes(id));

/** Чего в «Путеводной» не будет — только то, что в этой Звезде и правда есть. */
export function losses(plan: ConvertPlan): string[] {
  return [
    plan.recordings ? `записи и итоги встреч: ${plan.recordings}` : "",
    plan.tasks ? `задачи: ${plan.tasks}` : "",
    plan.bots ? `боты, интеграции и сценарии: ${plan.bots}` : "",
    plan.guest_links ? `действующие гостевые ссылки: ${plan.guest_links}` : "",
  ].filter(Boolean);
}

/** Рабочая Звезда → «Путеводная»: кому какая Комната, что останется архивом и чего не станет. */
export default function ConvertDialog({ detail, onClose, onDone }: { detail: StarDetail; onClose: () => void; onDone: () => void }) {
  const me = useAuthStore((st) => st.user?.id);
  const [plan, setPlan] = useState<ConvertPlan | null>(null);
  // user_id → новая Комната, id прежней или «не ученик».
  const [rooms, setRooms] = useState<Record<string, string>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const [history, setHistory] = useState<Record<string, boolean>>({});
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    guideApi.convertPlan(detail.id).then((next) => {
      setPlan(next);
      setNames(Object.fromEntries(next.members.map((m) => [m.user_id, m.name])));
      setRooms(Object.fromEntries(next.members.map((m) => [m.user_id, m.role === "member" ? NEW : LEAVE])));
    }).catch((err) => setError(problem(err, "Не удалось загрузить. Закройте окно и попробуйте ещё раз.")));
  }, [detail.id]);

  if (!plan) {
    return <Dialog title="Сделать «Путеводной»" onClose={onClose}>
      {error ? <div className={s.error} role="alert">{error}</div> : <p className={s.hint}>Смотрим, что есть в Звезде…</p>}
    </Dialog>;
  }
  const family = (channelId: string) => plan.members.filter((m) => rooms[m.user_id] === channelId).map((m) => m.user_id);
  const archive = plan.channels.filter((c) => !family(c.id).length);
  const gone = losses(plan);
  const pupils: ConvertPupil[] = plan.members.filter((m) => rooms[m.user_id] !== LEAVE).map((m) => ({
    user_id: m.user_id, name: names[m.user_id].trim(), channel_id: rooms[m.user_id] === NEW ? null : rooms[m.user_id],
    history: rooms[m.user_id] !== NEW && !!history[m.user_id],
  }));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await guideApi.convert(detail.id, pupils);
      await useStarsStore.getState().refreshStar(detail.id);
      onDone();
    } catch (err) {
      setError(problem(err, "Не удалось перевести Звезду. Попробуйте ещё раз."));
      setBusy(false);
    }
  };

  return (
    <Dialog title="Сделать «Путеводной»" onClose={onClose}>
      <form className={s.list} onSubmit={(e) => void submit(e)}>
        <p className={s.hint}>
          У каждого ученика будет своя Комната, а следующий не увидит предыдущего. Учитель — владелец Звезды:{" "}
          <b>{plan.teacher_name}</b>. Уроки ведёт кто-то другой — сначала передайте Звезду.
        </p>
        {!plan.business && (plan.teacher_id === me ? <BusinessCard />
          : <div className={s.error} role="alert">У владельца нет подписки «Бизнес» — без неё перевести нельзя.</div>)}
        <h4 className={g.label}>Кто из участников ученик</h4>
        {!plan.members.length && <p className={s.hint}>Кроме учителя в Звезде никого. Учеников добавите потом в «Кабинете».</p>}
        {plan.members.map((m) => {
          const channel = plan.channels.find((c) => c.id === rooms[m.user_id]);
          const mixed = channel && strangers(channel, family(channel.id));
          return (
            <div key={m.user_id} className={g.person}>
              <div className={g.link}>
                <input className={s.input} value={names[m.user_id]} maxLength={40} disabled={busy || rooms[m.user_id] === LEAVE}
                  aria-label={`Имя: ${m.name}`} onChange={(e) => setNames({ ...names, [m.user_id]: e.target.value })} />
                <select className={s.select} value={rooms[m.user_id]} disabled={busy} aria-label={`Комната: ${m.name}`}
                  onChange={(e) => {
                    setRooms({ ...rooms, [m.user_id]: e.target.value });
                    setHistory({ ...history, [m.user_id]: false });
                  }}>
                  <option value={NEW}>Новая пустая Комната</option>
                  {plan.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  <option value={LEAVE}>Не ученик, уйдёт из Звезды</option>
                </select>
              </div>
              {channel && <label className={g.check}>
                <input type="checkbox" checked={!!history[m.user_id]} disabled={busy}
                  onChange={(e) => setHistory({ ...history, [m.user_id]: e.target.checked })} /> Показать и прошлую переписку
              </label>}
              {mixed && history[m.user_id] && <div className={s.error} role="alert">
                В «{channel.name}» писали и другие: {names[m.user_id]} увидит их переписку и файлы.
              </div>}
            </div>
          );
        })}
        <h4 className={g.label}>Что будет с остальным</h4>
        <ul className={g.facts}>
          {!!archive.length && <li>Останется вам как архив, ученики его не увидят: {archive.map((c) => `«${c.name}» (${c.messages} ${plural(c.messages, "сообщение", "сообщения", "сообщений")})`).join(", ")}.</li>}
          {!!plan.lobbies && <li>Зал ожидания исчезнет: вместо него Очередь.</li>}
          <li>Будущие брони, где участвует один ученик, перейдут в его Комнату.</li>
          <li>Все, кроме учителя, выйдут из Звезды. Ученики приходят по ссылке из «Кабинета»; кто войдёт с тем же аккаунтом, того узнаем сразу.</li>
          {!!gone.length && <li>Станут недоступны {gone.join(", ")}.</li>}
          <li>В приложении Quazar Next этой Звезды пока не будет: открывайте её на сайте.</li>
        </ul>
        <label className={s.label}>
          Вернуть всё назад нельзя. Чтобы подтвердить, введите название Звезды
          <input className={s.input} value={typed} disabled={busy} placeholder={detail.name} onChange={(e) => setTyped(e.target.value)} />
        </label>
        {error && <div className={s.error} role="alert">{error}</div>}
        <div className={s.dialogActions}>
          <Button disabled={busy} onClick={onClose}>Отмена</Button>
          <Button type="submit" look="primary" disabled={busy || !plan.business || typed.trim() !== detail.name || pupils.some((p) => !p.name)}>
            {busy ? "Переводим…" : "Сделать «Путеводной»"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
