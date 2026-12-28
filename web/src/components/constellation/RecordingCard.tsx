import { useState } from "react";
import { Lock } from "lucide-react";
import Mark from "./Mark";
import { starsApi, type StarDetail, type StarFile, type StarMessage, type StarRecording } from "../../api/stars";
import { formatSize, saveLink } from "../../attachments/file";
import { useAuthStore } from "../../store/auth";
import { apiError } from "./rules";
import { canDeleteRecording, canEditRecording, filesGoneText, keptUntil, recordingWhen } from "./recordingText";
import { useStarDisplayName } from "./StarProfiles";
import r from "./RecordingCard.module.css";
import RecordingTranscript from "./RecordingTranscript";
import SpeakerTranscript from "./SpeakerTranscript";
import MeetingRecapDialog from "./MeetingRecapDialog";
import RecordingEditDialog from "./RecordingEditDialog";

/** Скачать файл записи по ссылке на час (без загрузки сотен мегабайт в память вкладки). */
async function download(starId: string, file: StarFile) {
  await saveLink(await starsApi.fileLink(starId, file.id), file.name);
}

/** Запись встречи в чате комнаты: посмотреть, скачать видео или только звук. */
export default function RecordingCard({ message, detail }: { message: StarMessage; detail: StarDetail }) {
  const [saved, setSaved] = useState<StarRecording | null>(null);
  // Свой ответ на «Закрыть встречу»: общее событие придёт заглушкой, пока полная карточка не догрузится.
  const [own, setOwn] = useState<StarRecording | null>(null);
  const shown = message.recording!;
  const incoming = shown.locked && own?.id === shown.id && own.hidden && !own.locked ? own : shown;
  const rec = saved?.id === incoming.id && (saved.metadata_version ?? 0) > (incoming.metadata_version ?? 0)
    ? { ...incoming, title: saved.title, participants: saved.participants, metadata_version: saved.metadata_version } : incoming;
  const [video, setVideo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recapOpen, setRecapOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const myId = useAuthStore((s) => s.user?.id);
  const displayName = useStarDisplayName(detail);
  const nameOf = (userId: string) =>
    displayName(detail.members.find((mb) => mb.user.id === userId)?.user) ?? "бывший участник";
  const canDelete = canDeleteRecording(rec, myId, detail.my_role);
  const hasRecap = detail.kind === "work" && detail.my_role !== "visitor"
    && (rec.status === "finished" || rec.status === "expired");

  const run = async (fn: () => Promise<void>, failed = "Не получилось открыть запись") => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(apiError(err, failed));
    } finally {
      setBusy(false);
    }
  };

  if (rec.locked) {
    return (
      <div className={r.card}>
        <div className={r.title}><Mark icon={Lock} /> Закрытая встреча</div>
        <div className={r.meta}>{recordingWhen(rec)}</div>
        <div className={r.hint}>Запись, расшифровку и итоги видят только участники встречи.</div>
      </div>
    );
  }

  const setHidden = (hidden: boolean) => {
    if (!hidden && !window.confirm("Открыть встречу? Запись, расшифровку и итоги снова увидят все, кто видит чат комнаты.")) return;
    void run(async () => setOwn(await starsApi.setRecordingHidden(message.star_id, rec.id, hidden)),
      hidden ? "Не получилось закрыть встречу" : "Не получилось открыть встречу");
  };

  return (
    <div className={r.card}>
      <div className={r.title}>{rec.hidden && <><Mark icon={Lock} /> </>}{rec.title || "Запись встречи"}</div>
      <div className={r.meta}>{recordingWhen(rec)}</div>
      {rec.hidden && <div className={r.hint}>
        Закрытая встреча: запись и итоги видят только участники, владелец Звезды и администратор Квазара.
      </div>}
      {!!rec.participants?.length && <div className={r.attendees}>
        <span className={r.meta}>Участники: </span>
        {rec.participants.map((p) => (p.user_id
          ? displayName(detail.members.find((member) => member.user.id === p.user_id)?.user) ?? p.name
          : `${p.name} (гость)`)).join(", ")}
      </div>}
      {(canEditRecording(rec, myId, detail.my_role) || rec.can_hide) && <div className={r.actions}>
        {canEditRecording(rec, myId, detail.my_role) && <button type="button" className={r.secondary}
          onClick={() => setEditOpen(true)}>Изменить запись</button>}
        {rec.can_hide && <button type="button" className={r.secondary} disabled={busy}
          title={rec.hidden ? undefined : "Запись, расшифровку и итоги увидят только участники, владелец Звезды и администратор Квазара"}
          onClick={() => setHidden(!rec.hidden)}>{rec.hidden ? "Открыть для всех" : <><Mark icon={Lock} /> Закрыть встречу</>}</button>}
      </div>}
      {rec.status === "expired" ? (
        <div className={r.meta}>{filesGoneText(rec, nameOf)}</div>
      ) : rec.status === "empty" ? (
        <div className={r.meta}>Ничего не записалось</div>
      ) : rec.status === "recording" ? (
        <div className={r.meta}>Запись ещё идёт</div>
      ) : (
        <>
          {video && (
            <video className={r.player} src={video} controls autoPlay playsInline preload="metadata" />
          )}
          <div className={r.actions}>
            {rec.video && !video && (
              <button
                type="button"
                className={r.primary}
                disabled={busy}
                onClick={() => void run(async () => setVideo(await starsApi.fileLink(message.star_id, rec.video!.id)))}
              >
                ▶ Смотреть
              </button>
            )}
            {rec.video && (
              <button type="button" className={r.secondary} disabled={busy}
                onClick={() => void run(() => download(message.star_id, rec.video!))}>
                ⬇ Видео · {formatSize(rec.video.size)}
              </button>
            )}
            {rec.audio && (
              <button type="button" className={r.secondary} disabled={busy}
                onClick={() => void run(() => download(message.star_id, rec.audio!))}>
                ⬇ Звук · {formatSize(rec.audio.size)}
              </button>
            )}
            {canDelete && (
              <button
                type="button"
                className={r.danger}
                disabled={busy}
                onClick={() => {
                  if (!window.confirm("Удалить видео, звук и расшифровку этой встречи? Вернуть их будет нельзя. "
                    + "Сообщение «Запись встречи» и итоги встречи останутся.")) return;
                  // Карточку поменяет событие star_recording — у всех сразу, включая меня.
                  void run(async () => {
                    setVideo(null);
                    await starsApi.deleteRecordingFiles(message.star_id, rec.id);
                  }, "Не получилось удалить запись");
                }}
              >
                Удалить
              </button>
            )}
          </div>
          <div className={r.hint}>Хранится {keptUntil(rec.started_at)}</div>
          {/* Прежние общие тексты: новые расшифровки — только по участникам. */}
          {rec.audio && <RecordingTranscript key={`${message.star_id}:${rec.id}`}
            starId={message.star_id} recordingId={rec.id} />}
          {rec.has_speaker_tracks && <SpeakerTranscript key={`speakers:${message.star_id}:${rec.id}`}
            starId={message.star_id} recordingId={rec.id} />}
        </>
      )}
      {hasRecap && (
        <div className={r.actions}>
          <button type="button" className={r.secondary} onClick={() => setRecapOpen(true)}>Итоги встречи</button>
        </div>
      )}
      {hasRecap && recapOpen && <MeetingRecapDialog detail={detail} recapId={rec.id} onClose={() => setRecapOpen(false)} />}
      {editOpen && <RecordingEditDialog detail={detail} recording={rec} onClose={() => setEditOpen(false)} onSaved={setSaved} />}
      {error && <div className={r.error}>{error}</div>}
    </div>
  );
}
