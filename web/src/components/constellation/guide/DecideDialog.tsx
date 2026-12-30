import { useState } from "react";
import type { QueueChoice, QueueEntry } from "../../../api/guide";
import type { StarDetail } from "../../../api/stars";
import { useGuideStore } from "../../../store/guide";
import { useVoiceStore } from "../../../store/voice";
import Button from "../../ui/Button";
import Dialog from "../Dialog";
import { problem } from "./text";
import s from "../Constellation.module.css";
import g from "./Guide.module.css";

/** Кто-то новый просится в Комнату: пока учитель не решил, тот не видит ни людей, ни переписки. */
export default function DecideDialog({ detail, entry, onClose }: { detail: StarDetail; entry: QueueEntry; onClose: () => void }) {
  const decide = useGuideStore((st) => st.decide);
  const here = useVoiceStore((st) => st.status !== "idle" && st.channelId === entry.channel_id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const room = detail.channels.find((c) => c.id === entry.channel_id)?.name ?? "Комната";

  const pick = async (choice: QueueChoice) => {
    setBusy(true);
    setError(null);
    try {
      await decide(detail.id, entry, choice);
      onClose();
    } catch (err) {
      setError(problem(err, "Не получилось. Попробуйте ещё раз."));
      setBusy(false);
    }
  };
  const option = (choice: QueueChoice, title: string, note: string) => (
    <button key={choice} type="button" className={g.option} disabled={busy} onClick={() => void pick(choice)}>
      <b>{title}</b>
      <span>{note}</span>
    </button>
  );
  return (
    <Dialog title={`${entry.name} просится в Комнату «${room}»`} onClose={onClose}>
      <p className={s.hint}>Пока вы не решили, {entry.name} не видит ни людей, ни переписки.</p>
      <div className={s.list}>
        {entry.link_of && option("same", `Это ${entry.link_of}, просто с другого устройства`, "Увидит то же, что и раньше. Это устройство запомним")}
        {here && option("one", "Только на эту встречу", "Увидит лишь то, что будет в Комнате с этой минуты и до конца встречи")}
        {option("now", "Добавить насовсем, с этого момента", "Прошлая переписка останется скрытой")}
        {option("all", "Добавить насовсем, со всей историей", `Увидит всё, что было в Комнате «${room}»`)}
        {option("new", "Новая Комната на всех", `Личная переписка «${room}» останется отдельно`)}
      </div>
      {!here && <p className={s.hint}>Вы сейчас не в этой Комнате: {entry.name} останется в Очереди, пока вы туда не войдёте.</p>}
      {error && <div className={s.error} role="alert">{error}</div>}
      <div className={s.dialogActions}>
        <Button disabled={busy} onClick={() => void pick("no")}>Не впускать</Button>
        <Button look="quiet" disabled={busy} onClick={onClose}>Решу позже</Button>
      </div>
    </Dialog>
  );
}
