import { useEffect, useState, type FormEvent } from "react";
import { adminApi, type TelescopeWaitPhrase } from "../../api/admin";
import { apiError } from "../constellation/rules";
import s from "./BlackHole.module.css";

const MAX_LENGTH = 300;

/** Справочник фраз, которые Телескоп показывает зелёным, пока ИИ готовит ответ. */
export default function TelescopePhrases() {
  const [phrases, setPhrases] = useState<TelescopeWaitPhrase[] | null>(null);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setError("");
    adminApi.telescopePhrases().then((list) => active && setPhrases(list))
      .catch((failure) => active && setError(apiError(failure, "Не удалось загрузить фразы")));
    return () => { active = false; };
  }, [attempt]);

  const run = async (operation: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (failure) {
      setError(apiError(failure, fallback));
    } finally {
      setBusy(false);
    }
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!draft.trim()) return;
    void run(async () => {
      const created = await adminApi.addTelescopePhrase(draft);
      setPhrases((list) => [...(list ?? []), created]);
      setDraft("");
    }, "Не удалось добавить фразу");
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!editing?.text.trim()) return;
    void run(async () => {
      const updated = await adminApi.editTelescopePhrase(editing.id, editing.text);
      setPhrases((list) => (list ?? []).map((item) => (item.id === updated.id ? updated : item)));
      setEditing(null);
    }, "Не удалось сохранить фразу");
  };

  const remove = (phrase: TelescopeWaitPhrase) => void run(async () => {
    await adminApi.deleteTelescopePhrase(phrase.id);
    setPhrases((list) => (list ?? []).filter((item) => item.id !== phrase.id));
    if (editing?.id === phrase.id) setEditing(null);
  }, "Не удалось удалить фразу");

  if (!phrases) return error ? (
    <div>
      <p className={s.error} role="alert">{error}</p>
      <button className={s.btn} type="button" onClick={() => setAttempt((value) => value + 1)}>Повторить</button>
    </div>
  ) : <p className={s.empty} role="status">Загружаем фразы…</p>;

  return (
    <section aria-labelledby="telescope-phrases-title">
      <h3 id="telescope-phrases-title" className={s.name}>Фразы ожидания ответа ИИ · {phrases.length}</h3>
      <p className={s.hint}>
        Пока ИИ в Телескопе готовит ответ, эти фразы появляются фирменным зелёным в случайном порядке и сменяются каждые 10 секунд.
      </p>
      <form className={s.toolbar} onSubmit={add}>
        <input className={s.input} value={draft} maxLength={MAX_LENGTH} disabled={busy}
          placeholder="Новая фраза" aria-label="Новая фраза" onChange={(event) => setDraft(event.target.value)} />
        <button className={s.btn} type="submit" disabled={busy || !draft.trim()}>Добавить</button>
      </form>
      {error && <p className={s.error} role="alert">{error}</p>}
      {phrases.length === 0 ? (
        <p className={s.empty}>Фраз нет: пока ИИ отвечает, в Телескопе будут только точки.</p>
      ) : (
        <ol className={`${s.list} ${s.phraseList}`} aria-label="Фразы ожидания">
          {phrases.map((phrase) => (
            <li key={phrase.id} className={s.row}>
              {editing?.id === phrase.id ? (
                <form className={`${s.main} ${s.toolbar}`} onSubmit={save}>
                  <input className={s.input} value={editing.text} maxLength={MAX_LENGTH} disabled={busy} autoFocus
                    aria-label="Текст фразы" onChange={(event) => setEditing({ id: phrase.id, text: event.target.value })}
                    onKeyDown={(event) => event.key === "Escape" && setEditing(null)} />
                  <button className={s.btn} type="submit" disabled={busy || !editing.text.trim()}>Сохранить</button>
                  <button className={s.btn} type="button" disabled={busy} onClick={() => setEditing(null)}>Отмена</button>
                </form>
              ) : (
                <>
                  <span className={`${s.main} ${s.phrase}`}>{phrase.text}</span>
                  <div className={s.actions}>
                    <button className={s.btn} type="button" disabled={busy}
                      onClick={() => setEditing({ id: phrase.id, text: phrase.text })}>Изменить</button>
                    <button className={`${s.btn} ${s.btnDanger}`} type="button" disabled={busy}
                      onClick={() => remove(phrase)}>Удалить</button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
