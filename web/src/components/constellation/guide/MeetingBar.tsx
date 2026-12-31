import { useState } from "react";
import type { StarChannel, StarDetail } from "../../../api/stars";
import { useGuideStore } from "../../../store/guide";
import { useVoiceStore } from "../../../store/voice";
import Button from "../../ui/Button";
import { QueueRow } from "./Cabinet";
import { problem } from "./text";
import s from "../Constellation.module.css";
import g from "./Guide.module.css";

/**
 * Встреча в «Путеводной». В Комнате — кто просится сюда же и кто незнаком, «Следующий» и «Закончить встречу»;
 * вне её — «Войти и подождать», вернуться в идущую встречу или сразу позвать первого из Очереди.
 */
export default function MeetingBar({ detail, channel }: { detail: StarDetail; channel: StarChannel }) {
  const guide = useGuideStore((st) => st.byStar[detail.id]);
  const { enter, end } = useGuideStore.getState();
  const status = useVoiceStore((st) => st.status);
  const at = useVoiceStore((st) => (st.status !== "idle" && st.starId === detail.id ? st.channelId : null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameOf = (id: string) => detail.channels.find((c) => c.id === id)?.name ?? "Комната";
  const here = at === channel.id;
  const queue = guide?.queue ?? [];
  const next = queue.find((q) => q.id === guide?.next_id);
  const nextRoom = next?.channel_id;
  const asking = here ? queue.filter((q) => !q.channel_id || q.channel_id === channel.id) : [];

  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    await job().catch((err) => setError(problem(err, "Не получилось. Попробуйте ещё раз.")));
    setBusy(false);
  };
  // Учеников в Комнате нет: переписка осталась учителю, встречаться здесь не с кем.
  const archive = !here && !queue.some((q) => q.channel_id === channel.id)
    && guide?.rooms.find((r) => r.channel_id === channel.id)?.people.length === 0;
  const off = busy || status === "connecting";
  return (
    <div className={g.meeting}>
      {asking.map((q) => <QueueRow key={q.id} detail={detail} entry={q} onError={setError} />)}
      <div className={g.actions}>
        {next && nextRoom && nextRoom !== channel.id && (
          <Button look="go" disabled={off} onClick={() => void run(() => enter(detail.id, nextRoom))}>
            {at ? "Следующий" : "Впустить"}: {next.name}
          </Button>
        )}
        {here ? <Button disabled={busy} onClick={() => void run(() => end(detail.id, channel.id))}>Закончить встречу</Button> : <>
          {at && <Button onClick={() => void run(() => enter(detail.id, at))} disabled={off}>Вернуться: {nameOf(at)}</Button>}
          {!archive && <Button look="primary" disabled={off} onClick={() => void run(() => enter(detail.id, channel.id))}>
            {next && nextRoom === channel.id ? `Впустить: ${next.name}` : "Войти в Комнату"}
          </Button>}
        </>}
      </div>
      {!archive && !here && at && <p className={s.hint}>Сейчас вы в Комнате «{nameOf(at)}». Здесь можно писать: там этого не увидят. Войдёте сюда — та встреча закончится.</p>}
      {archive && <p className={s.hint}>Это архив: его видите только вы. Чтобы открыть его ученику, нажмите «Комната и устройства» сверху.</p>}
      {!archive && !here && !at && !next && <p className={s.hint}>Можно войти заранее и подождать: ученик войдёт к вам сразу.</p>}
      {here && next && <p className={s.hint}>«Следующий» закончит эту встречу: все, кроме вас, выйдут.</p>}
      {error && <div className={s.error} role="alert">{error}</div>}
    </div>
  );
}
