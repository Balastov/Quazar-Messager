import { useState } from "react";
import { createPortal } from "react-dom";
import { isAxiosError } from "axios";
import { starsApi, type RecordingParticipant, type StarDetail, type StarRecording } from "../../api/stars";
import Dialog from "./Dialog";
import { apiError } from "./rules";
import { useStarDisplayName } from "./StarProfiles";
import r from "./RecordingCard.module.css";

export default function RecordingEditDialog({ detail, recording, onClose, onSaved }: {
  detail: StarDetail;
  recording: StarRecording;
  onClose: () => void;
  onSaved: (recording: StarRecording) => void;
}) {
  const [title, setTitle] = useState(recording.title ?? "");
  const [participants, setParticipants] = useState<RecordingParticipant[]>(recording.participants ?? []);
  const [guest, setGuest] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const displayName = useStarDisplayName(detail);
  const available = detail.members.filter((member) => !participants.some((p) => p.user_id === member.user.id));
  const nameOf = (p: RecordingParticipant) => p.user_id
    ? displayName(detail.members.find((member) => member.user.id === p.user_id)?.user) ?? p.name : p.name;
  const addGuest = () => {
    const name = guest.trim();
    if (!name || participants.length >= 500) return;
    setParticipants([...participants, { id: `new:${crypto.randomUUID()}`, user_id: null, name }]);
    setGuest("");
  };
  const close = () => { if (!busy) onClose(); };

  return createPortal(<Dialog title="Изменить запись встречи" onClose={close}>
    <form className={r.editor} onSubmit={(event) => {
      event.preventDefault();
      if (busy || stale) return;
      setBusy(true);
      setError(null);
      void starsApi.updateRecordingMetadata(detail.id, recording.id, {
        version: recording.metadata_version ?? 0,
        title: title.trim(),
        participants: participants.map((p) => ({
          ...(p.id.startsWith("new:") ? {} : { id: p.id }), user_id: p.user_id, name: p.name,
        })),
      }).then((saved) => { onSaved(saved); onClose(); }).catch((cause) => {
        const conflict = isAxiosError(cause) && cause.response?.status === 409;
        setStale(conflict);
        setError(conflict ? "Запись уже изменена. Закройте окно и откройте его заново, чтобы увидеть актуальные данные."
          : apiError(cause, "Не удалось сохранить запись"));
      }).finally(() => setBusy(false));
    }}>
      <label className={r.field}>Название встречи
        <input value={title} maxLength={200} placeholder="Запись встречи" disabled={busy || stale}
          onChange={(event) => setTitle(event.target.value)} autoFocus />
      </label>
      <div className={r.field}>
        <span>Участники встречи · {participants.length}</span>
        <div className={r.hint}>Присутствовавшие в комнате во время записи добавляются автоматически. Список можно исправить.</div>
        <ul className={r.participantList}>
          {participants.map((p) => <li key={p.id} className={r.participantRow}>
            <span>{nameOf(p)}{!p.user_id && <span className={r.hint}> · гость</span>}</span>
            <button type="button" className={r.secondary} disabled={busy || stale}
              aria-label={`Удалить участника ${nameOf(p)}`}
              onClick={() => setParticipants(participants.filter((item) => item.id !== p.id))}>Удалить</button>
          </li>)}
        </ul>
        {!participants.length && <div className={r.hint}>Участники не указаны</div>}
        <select aria-label="Добавить участника Звезды" value="" disabled={busy || stale || participants.length >= 500}
          onChange={(event) => {
            const member = available.find((item) => item.user.id === event.target.value);
            if (member) setParticipants([...participants, { id: `new:${crypto.randomUUID()}`,
              user_id: member.user.id, name: displayName(member.user) ?? member.user.username }]);
          }}>
          <option value="">Добавить участника Звезды</option>
          {available.map((member) => <option key={member.user.id} value={member.user.id}>
            {displayName(member.user) ?? member.user.username}
          </option>)}
        </select>
      </div>
      <label className={r.field}>Добавить гостя
        <div className={r.guestInput}>
          <input value={guest} maxLength={100} placeholder="Имя гостя" disabled={busy || stale}
            onChange={(event) => setGuest(event.target.value)} onKeyDown={(event) => {
              if (event.key === "Enter") { event.preventDefault(); addGuest(); }
            }} />
          <button type="button" className={r.secondary} disabled={busy || stale || !guest.trim() || participants.length >= 500}
            onClick={addGuest}>Добавить</button>
        </div>
      </label>
      {error && <div className={r.error} role="alert">{error}</div>}
      <div className={r.actions}>
        <button type="submit" className={r.primary} disabled={busy || stale || !!guest.trim()}>
          {busy ? "Сохранение…" : "Сохранить"}
        </button>
        <button type="button" className={r.secondary} disabled={busy} onClick={close}>Отмена</button>
      </div>
      {!!guest.trim() && <div className={r.hint}>Нажмите «Добавить», чтобы включить гостя в список.</div>}
    </form>
  </Dialog>, document.body);
}
