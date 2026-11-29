import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { isAxiosError } from "axios";
import { attachmentsApi } from "../../api/attachments";
import { loadImageUrl, loadVideo, type VideoBlob } from "../../attachments/cache";
import { formatSize, saveBytes, type FileRef } from "../../attachments/file";
import { decryptFile, fitSize } from "../../attachments/image";
import { formatDuration } from "../../attachments/voice";
import FileCard from "../messages/FileCard";
import s from "./ChatVideo.module.css";

const GONE = "Файл удалён — они хранятся 30 дней";

interface Props {
  chatId: string;
  file: FileRef;
  tone?: "own" | "other";
}

/** Видео из чата: обложка (или карточка файла у старых сообщений) и просмотр прямо в Квазаре. */
export default function ChatVideo({ chatId, file, tone }: Props) {
  const [open, setOpen] = useState(false);
  const [cover, setCover] = useState<string | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  const thumb = file.video?.thumb;

  useEffect(() => {
    if (!thumb) return;
    let alive = true;
    setCoverFailed(false);
    loadImageUrl(chatId, thumb)
      .then((u) => alive && setCover(u))
      .catch(() => alive && setCoverFailed(true));
    return () => {
      alive = false;
    };
  }, [chatId, thumb?.id, thumb?.key]);

  const download = async () => {
    const bytes = decryptFile(await attachmentsApi.download(chatId, file.id), file.key);
    if (!bytes) throw new Error("Не удалось расшифровать файл");
    saveBytes(bytes, file.name);
  };

  const player = open && <VideoPlayer chatId={chatId} file={file} onClose={() => setOpen(false)} />;

  if (!thumb || coverFailed || !file.video) {
    return (
      <>
        <FileCard name={file.name} size={file.size} tone={tone} goneText={GONE} onDownload={download} onPlay={() => setOpen(true)} />
        {player}
      </>
    );
  }

  const box = fitSize(file.video.w, file.video.h, 320, 360);
  return (
    <>
      <button
        type="button"
        className={s.cover}
        style={{ width: box.width, height: Math.max(box.height, 120) }}
        onClick={() => setOpen(true)}
        aria-label={`Смотреть видео ${file.name}`}
        title={file.name}
      >
        {cover ? <img src={cover} alt="" className={s.coverImg} /> : null}
        <span className={s.playBadge} aria-hidden>▶</span>
        <span className={s.info}>
          {file.video.dur > 0 && `${formatDuration(file.video.dur)} · `}
          {formatSize(file.size)}
        </span>
      </button>
      {player}
    </>
  );
}

type PlayerState =
  | { kind: "loading"; share: number | null }
  | { kind: "decrypting" }
  | { kind: "ready"; video: VideoBlob }
  | { kind: "unsupported"; video: VideoBlob }
  | { kind: "error"; text: string };

/** Видео на весь экран: скачивает, расшифровывает на устройстве и играет из blob:. */
export function VideoPlayer({ chatId, file, onClose }: { chatId: string; file: FileRef; onClose: () => void }) {
  const [state, setState] = useState<PlayerState>({ kind: "loading", share: null });

  useEffect(() => {
    let alive = true;
    loadVideo(
      chatId,
      file,
      (loaded, total) => {
        const size = total || file.size;
        if (alive) setState({ kind: "loading", share: size ? Math.min(1, loaded / size) : null });
      },
      () => alive && setState({ kind: "decrypting" })
    )
      .then((video) => alive && setState(video.url ? { kind: "ready", video } : { kind: "unsupported", video }))
      .catch((err) => {
        if (!alive) return;
        setState({ kind: "error", text: isAxiosError(err) && err.response?.status === 404 ? GONE : "Не удалось открыть видео" });
      });
    return () => {
      alive = false;
    };
  }, [chatId, file.id, file.key]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const saved = state.kind === "ready" || state.kind === "unsupported" ? state.video : null;

  return createPortal(
    <div className={s.lightbox} role="dialog" aria-label={`Видео ${file.name}`} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className={s.bar}>
        <span className={s.title}>{file.name}</span>
        {saved && (
          <button type="button" className={s.barButton} onClick={() => saveBytes(saved.blob, file.name)}>
            ⬇ Сохранить
          </button>
        )}
        <button type="button" className={s.barButton} onClick={onClose} aria-label="Закрыть" title="Закрыть (Esc)">
          ✕
        </button>
      </div>
      <div className={s.stage} onClick={(e) => e.target === e.currentTarget && onClose()}>
        {state.kind === "ready" ? (
          <video
            className={s.video}
            src={state.video.url!}
            controls
            autoPlay
            playsInline
            onError={() => setState({ kind: "unsupported", video: state.video })}
          />
        ) : state.kind === "unsupported" ? (
          <div className={s.message}>
            Этот формат не открыть в Квазаре.
            <button type="button" className={s.primary} onClick={() => saveBytes(state.video.blob, file.name)}>
              Сохранить файл · {formatSize(file.size)}
            </button>
          </div>
        ) : state.kind === "error" ? (
          <div className={s.message}>{state.text}</div>
        ) : (
          <div className={s.message}>
            <span className={s.spinner} />
            {state.kind === "decrypting"
              ? "Расшифровываем…"
              : `Загружаем видео${state.share !== null ? ` · ${Math.round(state.share * 100)}%` : "…"}`}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
