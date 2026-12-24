import { useEffect, useRef, useState } from "react";
import { formatDuration } from "../../attachments/voice";
import s from "./RoundVideo.module.css";

interface Props {
  /** Секунды; 0 — неизвестна, не показываем. */
  dur: number;
  /** blob: URL кадра; null — ещё грузится. */
  cover: string | null;
  /** Скачать и расшифровать; возвращает blob: URL. */
  load: () => Promise<string>;
}

/** «Кружок»: играет на своём месте в ленте. Клик — смотреть, пауза, дальше; доиграл — снова обложка. */
export default function RoundVideo({ dur, cover, load }: Props) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const reset = () => {
    setUrl(null);
    setPlaying(false);
  };

  const click = async () => {
    if (busy) return;
    const el = video.current;
    if (el) {
      if (el.paused) void el.play().catch(() => undefined);
      else el.pause();
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      const next = await load();
      if (alive.current) setUrl(next);
    } catch {
      if (alive.current) setFailed(true);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <button type="button" className={s.round} onClick={() => void click()} aria-label={playing ? "Остановить кружок" : "Смотреть кружок"}>
      {cover ? <img src={cover} alt="" className={s.fill} /> : null}
      {url ? (
        <video
          ref={video}
          className={s.fill}
          src={url}
          autoPlay
          playsInline
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={reset}
          onError={() => {
            reset();
            setFailed(true);
          }}
        />
      ) : null}
      {busy ? <span className={s.spinner} aria-hidden /> : null}
      {!playing && !busy ? (
        <span className={s.play} aria-hidden>
          ▶
        </span>
      ) : null}
      {failed ? <span className={s.info}>Не открылось</span> : !playing && dur > 0 ? <span className={s.info}>{formatDuration(dur)}</span> : null}
    </button>
  );
}
