import { useEffect, useRef, useState } from "react";
import { meetingRecapsApi, type AiRecapDraft, type MeetingRecapDraft } from "../../api/meetingRecaps";
import { apiError } from "./rules";
import s from "./Constellation.module.css";
import r from "./MeetingRecapDialog.module.css";

const POLL_MS = 3000;

/**
 * Черновик итогов от AI по расшифровке записи. Пока итоги пустые, готовый черновик сам
 * подставляется в форму (autoApply); иначе — кнопка «Подставить», ничего не меняется молча.
 */
export default function RecapAiDraft({ starId, recordingId, autoApply, replaceWarning, disabled, onApply }: {
  starId: string;
  recordingId: string;
  /** Итоги ещё не сохранены и форму не трогали — черновик можно подставить без вопроса. */
  autoApply: boolean;
  /** Что потеряется при замене (для подтверждения), или null — терять нечего. */
  replaceWarning: string | null;
  disabled: boolean;
  onApply: (draft: MeetingRecapDraft) => void;
}) {
  const [value, setValue] = useState<AiRecapDraft | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const applied = useRef<string | null>(null);
  const autoRef = useRef(autoApply);
  autoRef.current = autoApply;
  const applyRef = useRef(onApply);
  applyRef.current = onApply;

  const pending = value?.status === "queued" || value?.status === "running";

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const next = await meetingRecapsApi.aiDraft(starId, recordingId);
        if (!active) return;
        setValue(next);
        if (next.status === "queued" || next.status === "running") timer = setTimeout(() => void load(), POLL_MS);
        else if (next.status === "ready" && next.draft && autoRef.current && applied.current === null) {
          applied.current = JSON.stringify(next.draft);
          applyRef.current(next.draft);
        }
      } catch (cause) {
        if (active) setError(apiError(cause, "Не удалось узнать о черновике итогов"));
      }
    };
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [starId, recordingId, round]);

  if (!value?.enabled) return null;

  const request = async () => {
    setBusy(true);
    setError(null);
    try {
      setValue(await meetingRecapsApi.requestAiDraft(starId, recordingId));
      setConsent(false);
      applied.current = null;
      setRound((n) => n + 1);
    } catch (cause) {
      setError(apiError(cause, "Не удалось запустить черновик итогов"));
    } finally {
      setBusy(false);
    }
  };

  const apply = () => {
    if (!value.draft) return;
    if (replaceWarning && !window.confirm(`Заменить поля черновиком AI? ${replaceWarning}`)) return;
    applied.current = JSON.stringify(value.draft);
    onApply(value.draft);
  };

  const shownDraft = !pending && value.draft ? JSON.stringify(value.draft) : null;
  const inForm = shownDraft !== null && applied.current === shownDraft;
  const sourceText = value.source === "speakers" ? "расшифровке по участникам" : "общей расшифровке";

  return <section className={r.ai} aria-label="Черновик от AI">
    {pending && <p className={s.hint} role="status">AI готовит черновик итогов по {sourceText}…</p>}
    {inForm && <p className={s.hint} role="status">
      Черновик подготовил AI по {sourceText}. Проверьте решения, исполнителей и сроки, потом сохраните.
    </p>}
    {shownDraft !== null && !inForm && <div className={r.buttons}>
      <span className={s.hint}>{value.status === "failed" ? "Остался прежний черновик от AI." : "Есть черновик итогов от AI."}</span>
      <button type="button" className={s.secondary} disabled={disabled} onClick={apply}>Подставить черновик AI</button>
    </div>}
    {value.status === "failed" && value.error && <div className={s.error} role="alert">{value.error}</div>}
    {!value.available && value.status === "idle" && <p className={s.hint}>
      Расшифруйте запись по участникам — AI подготовит черновик итогов: решения и поручения с исполнителями.
    </p>}
    {value.available && !pending && (consent ? <>
      <p className={s.hint}>Текст расшифровки будет отправлен в Cloudflare Workers AI. Cloudflare его не хранит,
        а черновик увидят только те, кто может править итоги. Он ничего не публикует и не создаёт задач.</p>
      <div className={r.buttons}>
        <button type="button" className={s.primary} disabled={busy || disabled} onClick={() => void request()}>
          {busy ? "Запускаем…" : "Отправить и подготовить"}</button>
        <button type="button" className={s.secondary} disabled={busy} onClick={() => setConsent(false)}>Отмена</button>
      </div>
    </> : <div className={r.buttons}>
      <button type="button" className={s.secondary} disabled={disabled} onClick={() => setConsent(true)}>
        {value.draft ? "Подготовить черновик заново" : "Черновик от AI"}</button>
    </div>)}
    {error && <div className={s.error} role="alert">{error}</div>}
  </section>;
}
