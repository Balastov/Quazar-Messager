import { saveBytes } from "../../attachments/file";
import { useEffect, useState } from "react";
import { starsApi, type RecordingTranscript as Transcript } from "../../api/stars";
import r from "./RecordingCard.module.css";

/** Прежняя общая расшифровка встречи — только прочитать и скачать. Новые делаются по участникам (SpeakerTranscript). */
export default function RecordingTranscript({ starId, recordingId }: { starId: string; recordingId: string }) {
  const [value, setValue] = useState<Transcript | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const next = await starsApi.recordingTranscript(starId, recordingId);
        if (alive) setValue(next);
      } catch {
        // У большинства записей общего текста нет — об ошибке не пишем, пробуем ещё раз.
        if (alive) timer = setTimeout(() => void load(), 30_000);
      }
    };
    void load();
    return () => { alive = false; clearTimeout(timer); };
  }, [starId, recordingId]);

  if (!value?.text) return null;
  const download = () => {
    void saveBytes(new Blob([value.text], { type: "text/plain;charset=utf-8" }), `Расшифровка встречи ${recordingId}.txt`)
      .catch((err) => setError(err instanceof Error ? err.message : "Не удалось скачать"));
  };

  return <section className={r.transcript} aria-label="Общая расшифровка">
    <strong>Общая расшифровка</strong>
    {value.status === "failed" && <span className={r.hint}>Расшифрована только часть встречи.</span>}
    <div className={r.actions}>
      <button type="button" className={r.secondary} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "Свернуть текст" : "Показать расшифровку"}
      </button>
      <button type="button" className={r.secondary} onClick={download}>⬇ Текст .txt</button>
    </div>
    {expanded && <div className={r.transcriptText}>{value.text}</div>}
    {error && <div className={r.error} role="alert">{error}</div>}
  </section>;
}
