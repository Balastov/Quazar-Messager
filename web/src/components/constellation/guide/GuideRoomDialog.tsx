import { useState } from "react";
import { guideApi, type GuidePerson } from "../../../api/guide";
import type { StarChannel, StarDetail } from "../../../api/stars";
import { useGuideStore } from "../../../store/guide";
import { useStarsStore } from "../../../store/stars";
import Button from "../../ui/Button";
import Dialog from "../Dialog";
import PersonLink from "./PersonLink";
import { problem } from "./text";
import s from "../Constellation.module.css";
import g from "./Guide.module.css";

/** Комната ученика: название, кто в ней свой, их ссылки. */
export default function GuideRoomDialog({ detail, channel, onClose }: { detail: StarDetail; channel: StarChannel; onClose: () => void }) {
  const people = useGuideStore((st) => st.byStar[detail.id]?.rooms.find((r) => r.channel_id === channel.id)?.people ?? NOBODY);
  const [name, setName] = useState(channel.name);
  const [adding, setAdding] = useState("");
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await job();
      await useGuideStore.getState().load(detail.id);
    } catch (err) {
      setError(problem(err, "Не удалось сохранить. Попробуйте ещё раз."));
    }
    setBusy(false);
  };
  const remove = () => {
    if (!window.confirm(`Удалить Комнату «${channel.name}»? Переписка, файлы и доска исчезнут, ссылки перестанут работать.`)) return;
    void run(async () => {
      await useStarsStore.getState().deleteChannel(channel.id);
      onClose();
    });
  };

  return (
    <Dialog title={`Комната «${channel.name}»`} onClose={onClose}>
      <form className={g.link} onSubmit={(e) => { e.preventDefault(); void run(() => useStarsStore.getState().updateChannel(channel.id, { name: name.trim() })); }}>
        <input className={s.input} value={name} maxLength={48} aria-label="Название Комнаты" onChange={(e) => setName(e.target.value)} />
        <Button type="submit" disabled={busy || !name.trim() || name.trim() === channel.name}>Переименовать</Button>
      </form>
      {people.map((p) => (
        <div key={p.id} className={g.person}>
          <div>
            <b>{p.name}</b>{" "}
            <small className={s.hint}>
              {p.opened ? "" : "ещё не открывал(а) ссылку · "}{p.history ? "видит всю историю" : "видит то, что было после добавления"}
            </small>
          </div>
          <PersonLink person={p} />
          <div className={g.actions}>
            <Button look="quiet" disabled={busy} onClick={() => {
              const next = window.prompt("Как зовут?", p.name)?.trim();
              if (next && next !== p.name) void run(() => guideApi.renamePerson(detail.id, p.id, next));
            }}>Изменить имя</Button>
            <Button look="quiet" disabled={busy} onClick={() => {
              if (window.confirm(`Заменить ссылку? Старая перестанет работать, и ${p.name} войдёт только по новой.`)) void run(() => guideApi.replaceLink(detail.id, p.id));
            }}>Заменить ссылку</Button>
            <Button look="quiet" disabled={busy} onClick={() => {
              if (window.confirm(`Закрыть Комнату для ${p.name}? Сообщения останутся, но ${p.name} их больше не увидит.`)) void run(() => guideApi.removePerson(detail.id, channel.id, p.id));
            }}>Убрать из Комнаты</Button>
          </div>
        </div>
      ))}
      <form className={s.list} onSubmit={(e) => {
        e.preventDefault();
        void run(async () => { await guideApi.addPerson(detail.id, channel.id, { name: adding.trim(), history }); setAdding(""); });
      }}>
        <div className={g.link}>
          <input className={s.input} value={adding} maxLength={40} placeholder="Добавить: имя" aria-label="Имя нового человека"
            onChange={(e) => setAdding(e.target.value)} />
          <Button type="submit" disabled={busy || !adding.trim()}>Добавить</Button>
        </div>
        <label className={g.check}>
          <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} /> Показать и прошлую переписку
        </label>
      </form>
      {error && <div className={s.error} role="alert">{error}</div>}
      <div className={s.dialogActions}>
        <button type="button" className={s.danger} disabled={busy} onClick={remove}>Удалить Комнату</button>
        <Button onClick={onClose}>Закрыть</Button>
      </div>
    </Dialog>
  );
}

const NOBODY: GuidePerson[] = [];
