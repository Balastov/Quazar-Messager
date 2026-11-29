import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { isAxiosError } from "axios";
import { formatSize } from "../../attachments/file";
import { fitSize } from "../../attachments/image";
import { formatDuration } from "../../attachments/voice";
import { useBackButton } from "../../platform/backButton";
import { stopMessageGestures } from "./parts";
import s from "./VideoPlayer.module.css";

/** Что играть и как сохранить: в чатах — расшифрованный blob:, в Спутниках — ссылка на час. */
export interface VideoSource {
  /** null — файл получен, но это не видео, которое умеет браузер: только «Сохранить». */
  url: string | null;
  save: () => void | Promise<void>;
}

/** Подготовить видео; share — доля загрузки (null — неизвестна), decrypting — идёт расшифровка. */
export type LoadVideo = (onProgress: (share: number | null) => void, onDecrypting: () => void) => Promise<VideoSource>;

type State =
  | { kind: "loading"; share: number | null }
  | { kind: "decrypting" }
  | { kind: "ready"; source: VideoSource }
  | { kind: "unsupported"; source: VideoSource }
  | { kind: "error"; text: string };

interface PlayerProps {
  name: string;
  size: number;
  load: LoadVideo;
  onClose: () => void;
  /** Текст, если файла на сервере уже нет (404). */
  goneText?: string;
}

/** Видео на весь экран со своим плеером; Esc, ✕ или клик по фону — закрыть. */
export function VideoPlayer({ name, size, load, onClose, goneText = "Файл удалён" }: PlayerProps) {
  const [state, setState] = useState<State>({ kind: "loading", share: null });
  const [saveError, setSaveError] = useState(false);

  useEffect(() => {
    let alive = true;
    load(
      (share) => alive && setState({ kind: "loading", share }),
      () => alive && setState({ kind: "decrypting" })
    )
      .then((source) => alive && setState(source.url ? { kind: "ready", source } : { kind: "unsupported", source }))
      .catch((err) => {
        if (alive) setState({ kind: "error", text: isAxiosError(err) && err.response?.status === 404 ? goneText : "Не удалось открыть видео" });
      });
    return () => {
      alive = false;
    };
    // load — новая функция на каждый рендер родителя, а видео то же, пока плеер открыт: грузим один раз.
  }, []);

  useBackButton(onClose);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const source = state.kind === "ready" || state.kind === "unsupported" ? state.source : null;
  const save = () => {
    if (!source) return;
    setSaveError(false);
    void Promise.resolve()
      .then(() => source.save())
      .catch(() => setSaveError(true));
  };
  const closeOnBackdrop = (e: React.MouseEvent) => e.target === e.currentTarget && onClose();

  return createPortal(
    <div className={s.lightbox} data-qz-dark="" role="dialog" aria-label={`Видео ${name}`} onClick={closeOnBackdrop} {...stopMessageGestures}>
      <div className={s.bar}>
        <span className={s.title}>{name}</span>
        {saveError && <span className={s.barError}>Не удалось сохранить</span>}
        {source && (
          <button type="button" className={s.barButton} onClick={save}>
            ⬇ Сохранить
          </button>
        )}
        <button type="button" className={s.barButton} onClick={onClose} aria-label="Закрыть" title="Закрыть (Esc)">
          ✕
        </button>
      </div>
      <div className={s.stage} onClick={closeOnBackdrop}>
        {state.kind === "ready" ? (
          <video
            className={s.video}
            src={state.source.url!}
            controls
            autoPlay
            playsInline
            onError={() => setState({ kind: "unsupported", source: state.source })}
          />
        ) : state.kind === "unsupported" ? (
          <div className={s.message}>
            Этот формат не открыть в Квазаре.
            <button type="button" className={s.primary} onClick={save}>
              Сохранить файл · {formatSize(size)}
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

interface CoverProps {
  name: string;
  size: number;
  w: number;
  h: number;
  /** Секунды; 0 — неизвестна, не показываем. */
  dur: number;
  /** blob: URL кадра; null — ещё грузится. */
  cover: string | null;
  onOpen: () => void;
  maxW?: number;
  maxH?: number;
}

/** Обложка видео в ленте: кадр, ▶ по центру, длительность и размер. */
export function VideoCover({ name, size, w, h, dur, cover, onOpen, maxW = 320, maxH = 360 }: CoverProps) {
  const box = fitSize(w, h, maxW, maxH);
  return (
    <button
      type="button"
      className={s.cover}
      style={{ width: box.width, height: Math.max(box.height, 120) }}
      onClick={onOpen}
      aria-label={`Смотреть видео ${name}`}
      title={name}
    >
      {cover ? <img src={cover} alt="" className={s.coverImg} /> : null}
      <span className={s.playBadge} aria-hidden>
        ▶
      </span>
      <span className={s.info}>
        {dur > 0 && `${formatDuration(dur)} · `}
        {formatSize(size)}
      </span>
    </button>
  );
}
