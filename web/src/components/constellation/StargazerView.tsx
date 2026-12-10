import { useState, type FormEvent } from "react";
import { starsApi, type StarDetail, type StargazerResponse } from "../../api/stars";
import { useStarsStore } from "../../store/stars";
import s from "./Constellation.module.css";
import MeetingRecapDialog from "./MeetingRecapDialog";
import view from "./StargazerView.module.css";

const sourceNames = { message: "Сообщение", transcript: "Расшифровка встречи", recap: "Итоги встречи" };

export default function StargazerView({ detail, onBack }: { detail: StarDetail; onBack?: () => void }) {
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<StargazerResponse | null>(null);
  const [recap, setRecap] = useState<StargazerResponse["sources"][number] | null>(null);

  const ask = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || question.trim().length < 3) return;
    setPending(true);
    setError("");
    setResult(null);
    try {
      setResult(await starsApi.askStargazer(detail.id, question.trim()));
    } catch (failure) {
      const detail = (failure as { response?: { data?: { detail?: unknown } } }).response?.data?.detail;
      setError(typeof detail === "string" ? detail : "Не удалось получить ответ. Попробуйте позже.");
    } finally {
      setPending(false);
    }
  };

  const openSource = async (source: StargazerResponse["sources"][number]) => {
    const { jumpTo } = useStarsStore.getState();
    try {
      if (source.kind === "recap") {
        setRecap(source);
      } else if (source.message_id) {
        await jumpTo({
          id: source.message_id, star_id: detail.id, channel_id: source.channel_id, thread_id: source.thread_id,
        });
      }
    } catch {
      setError("Источник сейчас недоступен.");
    }
  };

  return (
    <div className={view.panel}>
      <header className={view.header}>
        {onBack && <button className={s.secondary} type="button" onClick={onBack} aria-label="Назад">←</button>}
        <h2>Звездочёт</h2>
      </header>
      <p className={s.hint}>Ответ виден только вам. Вопрос и найденные фрагменты передаются облачной модели.</p>
      <form className={view.form} onSubmit={ask}>
        <label htmlFor="stargazer-question">Вопрос по Звезде</label>
        <textarea id="stargazer-question" value={question} maxLength={1500} rows={3}
          onChange={(event) => setQuestion(event.target.value)} />
        <button className={s.primary} type="submit" disabled={pending || question.trim().length < 3}>Спросить</button>
      </form>
      {pending && <p role="status">Ищу по чатам и встречам…</p>}
      {error && <p role="alert">{error}</p>}
      {result && (
        <section aria-label="Ответ Звездочёта">
          <p className={view.answer}>{result.answer}</p>
          {!!result.sources.length && (
            <ol className={view.sources} aria-label="Источники">
              {result.sources.map((source) => (
                <li key={source.number}>
                  <button type="button" className={s.secondary} onClick={() => void openSource(source)}>
                    {sourceNames[source.kind]} · {source.title}
                  </button>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
      {recap && <MeetingRecapDialog detail={detail} recapId={recap.source_id}
        roomId={recap.message_id ? undefined : recap.channel_id} onClose={() => setRecap(null)} />}
    </div>
  );
}
