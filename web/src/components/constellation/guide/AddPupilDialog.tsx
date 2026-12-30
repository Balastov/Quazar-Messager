import { useState } from "react";
import { guideApi, type GuideRoom } from "../../../api/guide";
import type { StarChannel, StarDetail } from "../../../api/stars";
import { useGuideStore } from "../../../store/guide";
import { useStarsStore } from "../../../store/stars";
import Button from "../../ui/Button";
import Dialog from "../Dialog";
import PersonLink from "./PersonLink";
import { problem } from "./text";
import s from "../Constellation.module.css";
import g from "./Guide.module.css";

export const splitNames = (text: string) =>
  [...new Set(text.split(",").map((name) => name.trim().replace(/\s+/g, " ")).filter(Boolean))];

/** Новая Комната на одного или на семью — и сразу личные ссылки, чтобы их разослать. */
export default function AddPupilDialog({ detail, onOpenChannel, onClose }: {
  detail: StarDetail; onOpenChannel: (channel: StarChannel) => void; onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [room, setRoom] = useState<GuideRoom | null>(null);
  const names = splitNames(text);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!names.length || busy) return;
    setBusy(true);
    setError(null);
    try {
      const added = await guideApi.addRoom(detail.id, names);
      setRoom(added);
      void useGuideStore.getState().load(detail.id).catch(() => {});
      await useStarsStore.getState().refreshStar(detail.id);
      const channel = useStarsStore.getState().details[detail.id]?.channels.find((c) => c.id === added.channel_id);
      if (channel && !window.matchMedia("(max-width: 767px)").matches) onOpenChannel(channel);
    } catch (err) {
      setError(problem(err, "Не удалось добавить. Попробуйте ещё раз."));
    }
    setBusy(false);
  };

  if (room) {
    return (
      <Dialog title="Комната готова" onClose={onClose}>
        <p className={s.hint}>
          {room.people.length > 1 ? "У каждого своя ссылка — отправьте каждому его собственную." : "Отправьте ссылку ученику."}{" "}
          Она постоянная: по ней приходят на каждую встречу, регистрация не нужна.
        </p>
        {room.people.map((p) => (
          <div key={p.id} className={g.person}>
            <b>{p.name}</b>
            <PersonLink person={p} />
          </div>
        ))}
        <div className={s.dialogActions}><Button onClick={onClose}>Готово</Button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title="Новый ученик или семья" onClose={onClose}>
      <form className={s.list} onSubmit={(e) => void submit(e)}>
        <label className={s.label}>
          Кто будет в Комнате
          <input className={s.input} value={text} maxLength={300} autoFocus placeholder="Например: Соня, Ирина"
            onChange={(e) => setText(e.target.value)} />
        </label>
        <p className={s.hint}>Несколько человек — через запятую: у них будет общая Комната, а ссылка — у каждого своя.</p>
        {error && <div className={s.error} role="alert">{error}</div>}
        <div className={s.dialogActions}>
          <Button onClick={onClose}>Отмена</Button>
          <Button type="submit" look="primary" disabled={!names.length || busy}>{busy ? "Создаём…" : "Создать Комнату"}</Button>
        </div>
      </form>
    </Dialog>
  );
}
