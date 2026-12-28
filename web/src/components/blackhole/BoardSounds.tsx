import { useEffect, useRef, useState, type FormEvent } from "react";
import { Paperclip, Play } from "lucide-react";
import Mark from "../constellation/Mark";
import { adminApi, type AdminBoardSound, type BoardSoundFields } from "../../api/admin";
import { apiError } from "../constellation/rules";
import s from "./BlackHole.module.css";

const AUDIO = "audio/ogg,audio/mpeg,audio/wav,audio/webm,audio/mp4,.ogg,.mp3,.wav,.webm,.m4a";
const EMPTY: BoardSoundFields = { name: "", emoji: "🔊", description: "" };

const listen = (url: string) => void new Audio(url).play().catch(() => {});

/** Поля звука: значок, подпись на кнопке, описание (подсказка при наведении). */
function Fields({ value, onChange, disabled }: {
  value: BoardSoundFields;
  onChange: (value: BoardSoundFields) => void;
  disabled: boolean;
}) {
  return (
    <>
      <input className={`${s.input} ${s.soundEmojiInput}`} value={value.emoji} maxLength={16} disabled={disabled}
        aria-label="Значок" title="Значок: эмодзи" onChange={(event) => onChange({ ...value, emoji: event.target.value })} />
      <input className={s.input} value={value.name} maxLength={32} disabled={disabled} placeholder="Подпись на кнопке"
        aria-label="Подпись на кнопке" onChange={(event) => onChange({ ...value, name: event.target.value })} />
      <input className={s.input} value={value.description} maxLength={200} disabled={disabled}
        placeholder="Описание: когда звук к месту" aria-label="Описание"
        onChange={(event) => onChange({ ...value, description: event.target.value })} />
    </>
  );
}

const filled = (value: BoardSoundFields) => !!value.name.trim() && !!value.emoji.trim();

/** Звуки кнопки «Звуки» в созвоне (барабаны, гонг…): общие для всех Звёзд. */
export default function BoardSounds() {
  const [sounds, setSounds] = useState<AdminBoardSound[] | null>(null);
  const [draft, setDraft] = useState<BoardSoundFields>(EMPTY);
  const [draftFile, setDraftFile] = useState<File | null>(null);
  const [editing, setEditing] = useState<{ id: string; fields: BoardSoundFields } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const draftFileRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const replaceFor = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    setError("");
    adminApi.boardSounds().then((list) => active && setSounds(list))
      .catch((failure) => active && setError(apiError(failure, "Не удалось загрузить звуки")));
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

  const put = (updated: AdminBoardSound) =>
    setSounds((list) => (list ?? []).map((item) => (item.id === updated.id ? updated : item)));

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!filled(draft) || !draftFile) return;
    void run(async () => {
      const created = await adminApi.addBoardSound(draft, draftFile);
      setSounds((list) => [...(list ?? []), created]);
      setDraft(EMPTY);
      setDraftFile(null);
      if (draftFileRef.current) draftFileRef.current.value = "";
    }, "Не удалось добавить звук");
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!editing || !filled(editing.fields)) return;
    void run(async () => {
      put(await adminApi.editBoardSound(editing.id, editing.fields));
      setEditing(null);
    }, "Не удалось сохранить звук");
  };

  const pickFile = (sound: AdminBoardSound) => {
    replaceFor.current = sound.id;
    replaceRef.current?.click();
  };

  const replaceFile = (file: File | undefined) => {
    const id = replaceFor.current;
    if (replaceRef.current) replaceRef.current.value = "";
    if (!file || !id) return;
    void run(async () => put(await adminApi.replaceBoardSoundFile(id, file)), "Не удалось заменить звук");
  };

  const reset = (sound: AdminBoardSound) =>
    void run(async () => put(await adminApi.resetBoardSoundFile(sound.id)), "Не удалось вернуть стандартный звук");

  const remove = (sound: AdminBoardSound) => void run(async () => {
    await adminApi.deleteBoardSound(sound.id);
    setSounds((list) => (list ?? []).filter((item) => item.id !== sound.id));
    setConfirmDelete(null);
    if (editing?.id === sound.id) setEditing(null);
  }, "Не удалось удалить звук");

  if (!sounds) return error ? (
    <div>
      <p className={s.error} role="alert">{error}</p>
      <button className={s.btn} type="button" onClick={() => setAttempt((value) => value + 1)}>Повторить</button>
    </div>
  ) : <p className={s.empty} role="status">Загружаем звуки…</p>;

  return (
    <section aria-labelledby="board-sounds-title">
      <h3 id="board-sounds-title" className={s.name}>Звуки созвона · {sounds.length}</h3>
      <p className={s.hint}>
        Кнопка «Звуки» на Планете: звук слышат все в комнате. Здесь — общий набор для всех Звёзд: значок, подпись на кнопке,
        описание (видно при наведении) и сам файл. Свои звуки Звезда добавляет в своих настройках.
      </p>
      <form className={`${s.toolbar} ${s.soundForm}`} onSubmit={add} aria-label="Новый звук">
        <Fields value={draft} onChange={setDraft} disabled={busy} />
        <input ref={draftFileRef} type="file" accept={AUDIO} hidden disabled={busy} aria-label="Файл звука"
          onChange={(event) => setDraftFile(event.target.files?.[0] ?? null)} />
        <button className={`${s.btn} ${s.soundFile}`} type="button" disabled={busy} onClick={() => draftFileRef.current?.click()}>
          <Mark icon={Paperclip} /> {draftFile ? draftFile.name : "Выбрать файл"}
        </button>
        <button className={s.btn} type="submit" disabled={busy || !filled(draft) || !draftFile}>Добавить</button>
      </form>
      <p className={s.hint}>Файл — OGG, MP3, WAV, WebM или M4A до 1 МБ. Лучше короткий, на 1–3 секунды.</p>
      <input ref={replaceRef} type="file" accept={AUDIO} hidden onChange={(event) => replaceFile(event.target.files?.[0])} />
      {error && <p className={s.error} role="alert">{error}</p>}
      {sounds.length === 0 ? (
        <p className={s.empty}>Звуков нет: на кнопке «Звуки» останутся только звуки самой Звезды.</p>
      ) : (
        <ol className={`${s.list} ${s.phraseList}`} aria-label="Звуки созвона">
          {sounds.map((sound) => (
            <li key={sound.id} className={s.row}>
              {editing?.id === sound.id ? (
                <form className={`${s.main} ${s.toolbar} ${s.soundForm}`} onSubmit={save}>
                  <Fields value={editing.fields} disabled={busy}
                    onChange={(fields) => setEditing({ id: sound.id, fields })} />
                  <button className={s.btn} type="submit" disabled={busy || !filled(editing.fields)}>Сохранить</button>
                  <button className={s.btn} type="button" disabled={busy} onClick={() => setEditing(null)}>Отмена</button>
                </form>
              ) : (
                <>
                  <span className={s.soundIcon} aria-hidden>{sound.emoji}</span>
                  <div className={s.main}>
                    <span className={s.name}>{sound.name}</span>
                    <span className={s.meta}>{sound.description || "Без описания"}</span>
                  </div>
                  <div className={s.actions}>
                    <button className={s.btn} type="button" onClick={() => listen(sound.url)}
                      aria-label={`Послушать «${sound.name}»`}><Mark icon={Play} /> Послушать</button>
                    <button className={s.btn} type="button" disabled={busy}
                      onClick={() => setEditing({ id: sound.id, fields: { name: sound.name, emoji: sound.emoji, description: sound.description } })}>
                      Изменить
                    </button>
                    <button className={s.btn} type="button" disabled={busy} onClick={() => pickFile(sound)}>Заменить звук</button>
                    {sound.can_reset && (
                      <button className={s.btn} type="button" disabled={busy} onClick={() => reset(sound)}>Вернуть стандартный</button>
                    )}
                    {confirmDelete === sound.id ? (
                      <>
                        <button className={`${s.btn} ${s.btnDanger}`} type="button" disabled={busy}
                          onClick={() => remove(sound)}>Да, удалить</button>
                        <button className={s.btn} type="button" disabled={busy} onClick={() => setConfirmDelete(null)}>Нет</button>
                      </>
                    ) : (
                      <button className={`${s.btn} ${s.btnDanger}`} type="button" disabled={busy}
                        onClick={() => setConfirmDelete(sound.id)}>Удалить</button>
                    )}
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
