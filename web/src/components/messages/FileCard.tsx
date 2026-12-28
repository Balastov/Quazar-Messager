import { useState } from "react";
import FileIcon from "./FileIcon";
import { isAxiosError } from "axios";
import { formatSize, SaveError } from "../../attachments/file";
import s from "./FileCard.module.css";

interface Props {
  name: string;
  size?: number;
  /** Скачать и отдать браузеру «Сохранить как». */
  onDownload: () => Promise<void>;
  /** Есть — карточка открывает просмотр, а «скачать» уходит в отдельную кнопку справа. */
  onPlay?: () => void;
  /** Что писать, если файла на сервере уже нет (404). */
  goneText?: string;
  tone?: "own" | "other";
}

/** Карточка файла в сообщении: значок, название, размер, «Скачать» (у видео — ещё и «Смотреть»). */
export default function FileCard({ name, size, onDownload, onPlay, goneText = "Файл удалён", tone = "other" }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const download = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onDownload();
    } catch (err) {
      setError(isAxiosError(err) && err.response?.status === 404 ? goneText
        : err instanceof SaveError ? err.message : "Не удалось скачать");
    } finally {
      setBusy(false);
    }
  };

  const cardClass = tone === "own" ? `${s.card} ${s.own}` : s.card;
  const action = busy ? "скачиваем…" : onPlay ? "смотреть" : "скачать";
  const meta = error ?? (size === undefined ? action : `${formatSize(size)} · ${action}`);
  const main = (
    <span className={s.main}>
      <span className={s.name}>{name}</span>
      <span className={error ? `${s.meta} ${s.error}` : s.meta}>{meta}</span>
    </span>
  );

  if (onPlay) {
    return (
      <div className={`${cardClass} ${s.split}`}>
        <button type="button" className={s.open} onClick={onPlay} title={`Смотреть «${name}»`} aria-label={`Смотреть видео ${name}`}>
          <span className={`${s.icon} ${s.play}`} aria-hidden>▶</span>
          {main}
        </button>
        <button
          type="button"
          className={s.save}
          onClick={() => void download()}
          disabled={busy}
          title={`Скачать «${name}»`}
          aria-label={`Скачать файл ${name}`}
        >
          {busy ? <span className={s.spinner} /> : "⬇"}
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      className={cardClass}
      onClick={() => void download()}
      title={`Скачать «${name}»`}
      aria-label={`Скачать файл ${name}`}
    >
      <span className={s.icon} aria-hidden>
        {busy ? <span className={s.spinner} /> : <FileIcon name={name} />}
      </span>
      {main}
    </button>
  );
}
