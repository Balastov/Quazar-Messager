import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowLeft, ArrowUp, Loader2, MessageSquareText, RotateCcw } from "lucide-react";
import { starsApi, type StarDetail, type StargazerSource } from "../../api/stars";
import type { RegenerateMode } from "../../api/telescope";
import RegenerateButton from "./RegenerateButton";
import { useStarsStore } from "../../store/stars";
import { socket } from "../../ws/socket";
import FormattedText from "../messages/FormattedText";
import { IconSovietStar } from "../icons";
import MeetingRecapDialog from "./MeetingRecapDialog";
import StargazerCards, { type CardActions } from "./StargazerCards";
import {
  deviceTimeZone, formatMoment, mergeHistory, pendingLabel, seesVisits, stargazerExamples, type StargazerExchange,
} from "./stargazer";
import { telescopeLeaf } from "./TelescopeMessage";
import v from "./StargazerView.module.css";

const sourceNames = { message: "Сообщение", transcript: "Расшифровка", recap: "Итоги" };

function errorText(failure: unknown): string {
  const detail = (failure as { response?: { data?: { detail?: unknown } } }).response?.data?.detail;
  return typeof detail === "string" ? detail : "Не удалось получить ответ. Попробуйте позже.";
}

function Pending() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className={v.live} role="status"><i aria-hidden />{pendingLabel(seconds)}</span>
  );
}

export default function StargazerView({ detail, onBack }: { detail: StarDetail; onBack?: () => void }) {
  const [items, setItems] = useState<StargazerExchange[]>([]);
  const [loading, setLoading] = useState(true);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState(false);
  /** Ответ, который Звездочёт сейчас переписывает: на его месте — ожидание. */
  const [regenerating, setRegenerating] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const [recap, setRecap] = useState<{ id: string; roomId?: string } | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  // История живёт на сервере: та же на всех устройствах, обновляется по событию с другого.
  const reload = useCallback(async () => {
    try {
      const server = await starsApi.stargazerHistory(detail.id);
      setItems((list) => mergeHistory(server, list));
    } catch {
      /* покажем то, что есть; при следующем событии или переподключении попробуем снова */
    } finally {
      setLoading(false);
    }
  }, [detail.id]);

  useEffect(() => {
    setItems([]);
    setLoading(true);
    void reload();
    const offEvent = socket.on((event) => {
      if (event.type === "stargazer_history" && event.star_id === detail.id) void reload();
    });
    const offStatus = socket.onStatus((open) => { if (open) void reload(); });
    return () => { offEvent(); offStatus(); };
  }, [detail.id, reload]);
  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: "end", behavior: "smooth" });
  }, [items, pending]);

  const ask = async (text: string) => {
    const trimmed = text.trim();
    if (pending || trimmed.length < 3) return;
    const id = `local-${Date.now()}`;
    setItems((list) => [...list, { id, question: trimmed, local: true }]);
    setQuestion("");
    setProblem("");
    setPending(true);
    try {
      const { id: savedId, created_at: _created, ...result } = await starsApi.askStargazer(detail.id, trimmed, deviceTimeZone());
      // Событие с сервера могло уже принести этот ответ — тогда просто убираем местную копию.
      setItems((list) => list.some((item) => item.id === savedId)
        ? list.filter((item) => item.id !== id)
        : list.map((item) => (item.id === id ? { id: savedId, question: trimmed, result } : item)));
    } catch (failure) {
      const error = errorText(failure);
      setItems((list) => list.map((item) => (item.id === id ? { ...item, error } : item)));
    } finally {
      setPending(false);
      input.current?.focus();
    }
  };

  // Новый вариант ответа на тот же вопрос; если не вышло — остаётся прежний.
  const regenerate = async (item: StargazerExchange, mode: RegenerateMode) => {
    if (pending || item.local || !item.result) return;
    setProblem("");
    setPending(true);
    setRegenerating(item.id);
    try {
      const { id, created_at: _created, ...result } = await starsApi.regenerateStargazer(detail.id, item.id, mode, deviceTimeZone());
      setItems((list) => list.map((entry) => (entry.id === id ? { ...entry, result } : entry)));
    } catch (failure) {
      setProblem(errorText(failure));
    } finally {
      setRegenerating(null);
      setPending(false);
    }
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void ask(question);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void ask(question);
    }
  };

  const jump = async (channelId: string, messageId: string, threadId: string | null = null) => {
    try {
      await useStarsStore.getState().jumpTo({ id: messageId, star_id: detail.id, channel_id: channelId, thread_id: threadId });
    } catch {
      setProblem("Источник сейчас недоступен.");
    }
  };

  const actions: CardActions = {
    openMessage: (channelId, messageId) => void jump(channelId, messageId),
    openRecap: (id, roomId) => setRecap({ id, roomId }),
  };

  const openSource = (source: StargazerSource) => {
    if (source.kind === "recap") setRecap({ id: source.source_id, roomId: source.message_id ? undefined : source.channel_id });
    else if (source.message_id) void jump(source.channel_id, source.message_id, source.thread_id);
  };

  // Очистка стирает историю на всех устройствах — второе нажатие подтверждает.
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => {
    if (!confirmClear) return;
    const timer = setTimeout(() => setConfirmClear(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmClear]);

  const clear = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    try {
      await starsApi.clearStargazerHistory(detail.id);
      setItems([]);
    } catch (failure) {
      setProblem(errorText(failure));
    }
  };

  const retry = (item: StargazerExchange) => {
    setItems((list) => list.filter((entry) => entry.id !== item.id));
    void ask(item.question);
  };

  return (
    <div className={v.panel}>
      <header className={v.header}>
        {onBack && (
          <button className={v.iconButton} type="button" onClick={onBack} aria-label="Назад"><ArrowLeft size={18} /></button>
        )}
        <span className={v.brandMark} aria-hidden><IconSovietStar size={18} /></span>
        <div className={v.titles}>
          <h2>Звездочёт</h2>
          <p>Знает всё, что открыто вам в «{detail.name}»</p>
        </div>
        {!!items.length && (
          <button className={`${v.ghostButton} ${confirmClear ? v.confirming : ""}`} type="button" disabled={pending}
            onClick={() => void clear()}
            title="Очистить историю на всех устройствах">
            <RotateCcw size={14} aria-hidden />{" "}
            <span className={v.ghostLabel}>{confirmClear ? "Точно очистить?" : "Очистить историю"}</span>
          </button>
        )}
      </header>

      <div className={v.conversation}>
        <div className={v.column}>
          {!items.length && !loading && (
            <section className={v.hero}>
              <span className={v.heroMark} aria-hidden><IconSovietStar size={34} /></span>
              <h3>Спросите о жизни Звезды</h3>
              <p>
                {seesVisits(detail.my_role) ? "Кто заходил в комнаты, какие" : "Какие"} встречи записали и что на них
                решили, кто присоединился — Звездочёт найдёт в чатах, расшифровках и итогах встреч.
              </p>
              <ul className={v.examples}>
                {stargazerExamples(detail.my_role).map((example) => (
                  <li key={example}>
                    <button type="button" onClick={() => void ask(example)} disabled={pending}>
                      <MessageSquareText size={14} aria-hidden /> {example}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {items.map((item) => (
            <article key={item.id} className={v.exchange}>
              <div className={v.userBubble}>{item.question}</div>
              <div className={v.answer}>
                <span className={v.answerAvatar} aria-hidden><IconSovietStar size={16} /></span>
                <div className={v.answerBody} aria-label="Ответ Звездочёта">
                  {((!item.result && !item.error) || regenerating === item.id) && <Pending />}
                  {item.error && (
                    <p className={v.error} role="alert">
                      {item.error}{" "}
                      <button type="button" className={v.linkButton} disabled={pending} onClick={() => retry(item)}>Повторить</button>
                    </p>
                  )}
                  {item.result && regenerating !== item.id && (
                    <>
                      <div className={v.answerText}>
                        <FormattedText text={item.result.answer} leaf={telescopeLeaf} headings tables />
                      </div>
                      {!!item.result.cards?.length && <StargazerCards cards={item.result.cards} actions={actions} />}
                      {!!item.result.sources.length && (
                        <ol className={v.sources} aria-label="Источники">
                          {item.result.sources.map((source) => (
                            <li key={source.number}>
                              <button type="button" onClick={() => openSource(source)}>
                                <b>{source.number}</b>
                                {sourceNames[source.kind]} · {source.title}
                                {source.date && <small>{formatMoment(source.date)}</small>}
                              </button>
                            </li>
                          ))}
                        </ol>
                      )}
                      {!item.local && (
                        <div className={v.answerActions}>
                          <RegenerateButton className={v.answerAction} disabled={pending}
                            onPick={(mode) => void regenerate(item, mode)} />
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </article>
          ))}
          {problem && <p className={v.error} role="alert">{problem}</p>}
          <div ref={bottom} />
        </div>
      </div>

      <form className={v.composer} onSubmit={submit}>
        <label htmlFor="stargazer-question" className={v.srOnly}>Вопрос по Звезде</label>
        <textarea id="stargazer-question" ref={input} value={question} maxLength={1500} rows={1}
          className={v.composerInput} placeholder={seesVisits(detail.my_role) ? "Например: кто вчера был в переговорной?" : "Например: что решили на последней встрече?"}
          onChange={(event) => setQuestion(event.target.value)} onKeyDown={onKeyDown} />
        <div className={v.composerRow}>
          <span className={v.privacy}>Ответ видите только вы. Вопрос и найденные данные уходят облачной модели.</span>
          <button className={v.send} type="submit" aria-label="Спросить" disabled={pending || question.trim().length < 3}>
            {pending ? <Loader2 size={16} className={v.spin} aria-hidden /> : <ArrowUp size={16} aria-hidden />}
          </button>
        </div>
      </form>

      {recap && <MeetingRecapDialog detail={detail} recapId={recap.id} roomId={recap.roomId} onClose={() => setRecap(null)} />}
    </div>
  );
}
