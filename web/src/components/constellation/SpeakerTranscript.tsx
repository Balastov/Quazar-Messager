import { useEffect, useRef, useState } from "react";
import { starsApi, type SpeakerTranscript as Transcript } from "../../api/stars";
import { apiError } from "./rules";
import r from "./RecordingCard.module.css";

const pending = (status: Transcript["status"]) => status === "queued" || status === "running" || status === "capturing";

export default function SpeakerTranscript({ starId, recordingId }: { starId: string; recordingId: string }) {
  const [value, setValue] = useState<Transcript | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [consent, setConsent] = useState(false);
  const [redo, setRedo] = useState(false);
  const life = useRef(0);

  const status = value?.status;
  useEffect(() => {
    const current = ++life.current;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const response = await starsApi.speakerTranscript(starId, recordingId);
        if (life.current !== current) return;
        setValue(response);
        setError(null);
        if (pending(response.status)) timer = setTimeout(() => void load(), 3000);
      } catch (cause) {
        if (life.current !== current) return;
        setError(apiError(cause, "Не удалось открыть расшифровку по участникам"));
        timer = setTimeout(() => void load(), 10_000);
      }
    };
    if (!status || pending(status)) void load();
    return () => { ++life.current; clearTimeout(timer); };
  }, [starId, recordingId, status]);

  const start = async (again = false) => {
    const current = life.current;
    setBusy(true);
    setConsent(false);
    setRedo(false);
    setError(null);
    try {
      const response = again
        ? await starsApi.retranscribeSpeakers(starId, recordingId)
        : await starsApi.transcribeSpeakers(starId, recordingId);
      if (life.current === current) setValue(response);
    } catch (cause) {
      if (life.current === current) setError(apiError(cause, "Не удалось запустить расшифровку"));
    } finally {
      if (life.current === current) setBusy(false);
    }
  };

  const download = () => {
    if (!value?.text) return;
    const url = URL.createObjectURL(new Blob([value.text], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "Расшифровка по участникам.txt";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (status === "unavailable") return null;
  return <section className={r.transcript} aria-label="Расшифровка по участникам">
    <strong>Расшифровка по участникам</strong>
    {(status === undefined || status === "capturing") && !error && <span className={r.meta} role="status">Готовятся дорожки…</span>}
    {status === "queued" && <span className={r.meta} role="status">Расшифровка по участникам в очереди</span>}
    {status === "running" && <span className={r.meta} role="status">Распознаём отдельные дорожки…</span>}
    {value?.capture_warning && <span className={r.hint}>{value.capture_warning}</span>}
    {value?.error && <span className={r.error} role="alert">{value.error}</span>}
    {value?.can_start && (status === "idle" || status === "failed") && (consent ? <>
      <p className={r.hint}>
        Квазар отправит в Cloudflare фрагменты речи из записанных микрофонов.
        На обработку расходуется общий лимит расшифровки. По готовому тексту AI (тоже в Cloudflare)
        подготовит черновик итогов встречи — его увидят только те, кто может править итоги.
      </p>
      <div className={r.actions}>
        <button type="button" className={r.primary} disabled={busy} onClick={() => void start()}>Отправить и расшифровать</button>
        <button type="button" className={r.secondary} onClick={() => setConsent(false)}>Отмена</button>
      </div>
    </> : <button type="button" className={r.secondary} disabled={busy} onClick={() => setConsent(true)}>
      {busy ? "Запускаем…" : status === "failed" ? "Продолжить расшифровку" : "Расшифровать по участникам"}
    </button>)}
    {value?.text && <>
      <div className={r.actions}>
        <button type="button" className={r.secondary} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Свернуть диалог" : "Показать диалог"}
        </button>
        <button type="button" className={r.secondary} onClick={download}>Скачать диалог .txt</button>
      </div>
      {expanded && <div className={r.transcriptText}>{value.text}</div>}
    </>}
    {value?.can_redo && (status === "ready" || status === "failed") && (redo ? <>
      <p className={r.hint}>
        Речь из дорожек будет нарезана заново и ещё раз отправлена в Cloudflare, текущий диалог
        заменится новым (скачайте его заранее, если нужен). Расходуется общий лимит расшифровки.
        Черновик итогов подготовится заново по новому диалогу.
      </p>
      <div className={r.actions}>
        <button type="button" className={r.primary} disabled={busy} onClick={() => void start(true)}>Заменить диалог</button>
        <button type="button" className={r.secondary} onClick={() => setRedo(false)}>Отмена</button>
      </div>
    </> : <button type="button" className={r.secondary} disabled={busy} onClick={() => setRedo(true)}>
      {busy ? "Запускаем…" : "Расшифровать заново"}
    </button>)}
    {error && <span className={r.error} role="alert">{error}</span>}
  </section>;
}
