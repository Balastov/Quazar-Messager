import { useEffect, useRef, useState, type FormEvent } from "react";
import { telescopeApi, type TelescopeChat, type TelescopePage, type TelescopeSession, type TelescopeSummary } from "../../api/telescope";
import { apiError } from "./rules";
import s from "./Constellation.module.css";
import t from "./TelescopeView.module.css";

export default function TelescopeView({ starId, onBack }: { starId: string; onBack?: () => void }) {
  const [session, setSession] = useState<TelescopeSession>();
  const [browse, setBrowse] = useState(false);
  const [page, setPage] = useState(1);
  const [listing, setListing] = useState<TelescopePage>();
  const [chat, setChat] = useState<TelescopeChat>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [sessionCheck, setSessionCheck] = useState(0);
  const [error, setError] = useState("");
  const action = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    telescopeApi.session(starId, controller.signal).then(setSession).catch((failure) => {
      if (!controller.signal.aborted) setError(apiError(failure, "Не удалось открыть Телескоп."));
    });
    return () => controller.abort();
  }, [starId, sessionCheck]);

  useEffect(() => {
    if (!session?.connected || chat) return;
    const controller = new AbortController();
    setListing(undefined);
    telescopeApi.list(starId, page, browse, controller.signal).then(setListing).catch((failure) => {
      if (!controller.signal.aborted) setError(apiError(failure, "Не удалось загрузить переписки."));
    });
    return () => controller.abort();
  }, [starId, session?.connected, page, browse, chat]);

  const perform = async (operation: () => Promise<void>, fallback: string) => {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (failure) {
      setError(apiError(failure, fallback));
    } finally {
      action.current = false;
      setBusy(false);
    }
  };

  const signIn = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
    form.reset();
    void perform(async () => {
      await telescopeApi.signIn(starId, password);
      setSession(await telescopeApi.session(starId));
    }, "Не удалось войти в Open WebUI.");
  };

  const choose = (item: TelescopeSummary) => {
    void perform(async () => {
      if (!item.linked) await telescopeApi.link(starId, item.id);
      setChat(await telescopeApi.open(starId, item.id));
      setBrowse(false);
      setPage(1);
      setDraft("");
    }, "Не удалось открыть переписку.");
  };

  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = draft.trim();
    const parentId = chat?.parent_id;
    if (!chat || !parentId || !chat.can_send || !text) return;
    void perform(async () => {
      setChat(await telescopeApi.send(starId, chat.id, parentId, text));
      setDraft("");
    }, "Не удалось подтвердить ответ. Обновите переписку перед повтором.");
  };

  const changeBrowse = () => {
    setError("");
    setPage(1);
    setBrowse((value) => !value);
  };

  return (
    <section className={t.panel} aria-label="Телескоп">
      <header className={t.header}>
        {onBack && <button className={s.secondary} type="button" onClick={onBack} aria-label="Назад">←</button>}
        <h2>Телескоп</h2>
        {session?.connected && (
          <button type="button" className={s.secondary} disabled={busy} onClick={() => void perform(async () => {
            await telescopeApi.signOut(starId);
            setSession({ ...session, connected: false });
            setChat(undefined);
            setListing(undefined);
            setDraft("");
            setBrowse(false);
            setPage(1);
          }, "Не удалось завершить сеанс Open WebUI.")}>Выйти из OWUI</button>
        )}
      </header>
      {error && <p className={s.error} role="alert">{error}</p>}
      {!session && (!error ? <p role="status">Загрузка…</p> : (
        <button type="button" className={s.secondary} onClick={() => {
          setError("");
          setSessionCheck((value) => value + 1);
        }}>Повторить</button>
      ))}
      {session && !session.connected && (
        <form className={t.form} onSubmit={signIn}>
          <label htmlFor="telescope-password">Пароль привязанного аккаунта Open WebUI</label>
          <input id="telescope-password" name="password" type="password" autoComplete="current-password"
            required maxLength={1024} disabled={busy} />
          <button className={s.primary} type="submit" disabled={busy}>Войти в OWUI</button>
        </form>
      )}
      {session?.connected && !chat && (
        <>
          <div className={t.actions}>
            <button type="button" className={s.secondary} onClick={changeBrowse} disabled={busy}>
              {browse ? "К подключённым чатам" : "Подключить переписки из OWUI"}
            </button>
          </div>
          {listing?.chats.map((item) => (
            <div className={t.chatRow} key={item.id}>
              <span>{item.title}</span>
              <button type="button" className={s.secondary} disabled={busy} onClick={() => choose(item)}>
                {item.linked ? "Открыть" : "Подключить"}
              </button>
            </div>
          ))}
          {!listing && !error && <p role="status">Загрузка переписок…</p>}
          {listing?.chats.length === 0 && <p className={s.hint}>{browse ? "На этой странице переписок нет." : "На этой странице нет подключённых переписок."}</p>}
          {(page > 1 || listing?.has_more) && (
            <div className={t.actions}>
              <button type="button" className={s.secondary} disabled={page === 1 || busy}
                onClick={() => { setError(""); setPage(page - 1); }}>Назад</button>
              <button type="button" className={s.secondary} disabled={!listing?.has_more || busy}
                onClick={() => { setError(""); setPage(page + 1); }}>Дальше</button>
            </div>
          )}
        </>
      )}
      {chat && (
        <>
          <div className={t.actions}>
            <button type="button" className={s.secondary} disabled={busy} onClick={() => {
              setChat(undefined);
              setDraft("");
              setError("");
            }}>К перепискам</button>
            <button type="button" className={s.secondary} disabled={busy} onClick={() => void perform(async () => {
              setChat(await telescopeApi.open(starId, chat.id));
            }, "Не удалось обновить переписку.")}>Обновить</button>
          </div>
          <h3>{chat.title}</h3>
          {chat.messages.map((message) => (
            <article key={message.id} className={t.message}>
              <strong>{message.role === "user" ? "Вы" : "ИИ"}</strong>
              <div>{message.text}</div>
            </article>
          ))}
          <form className={t.form} onSubmit={send}>
            <label htmlFor="telescope-message">Сообщение для {session?.model}</label>
            <textarea id="telescope-message" value={draft} onChange={(event) => setDraft(event.target.value)}
              disabled={busy || !chat.can_send} rows={3} maxLength={16000} />
            <button type="submit" className={s.primary} disabled={busy || !chat.can_send || !draft.trim()}>
              {busy ? "Подождите…" : "Отправить"}
            </button>
            {!chat.can_send && <p className={s.hint}>Отправка недоступна. Обновите переписку после завершения ответа в OWUI.</p>}
          </form>
        </>
      )}
    </section>
  );
}
