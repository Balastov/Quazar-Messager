import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import s from "./ImageViewer.module.css";
import { useBackButton } from "../platform/backButton";

/** Сдвиг пальцем больше этого (px) — листаем; меньше — фото возвращается на место. */
const SWIPE_PX = 50;

interface Props {
  count: number;
  /** blob: URL картинки по номеру (кешируется снаружи). */
  load: (index: number) => Promise<string>;
  start: number;
  onClose: () => void;
}

/**
 * Несколько фото на весь экран: свайп влево/вправо, стрелки ‹ › и клавиши ←/→, счётчик «2 / 5».
 * Нажатие по фону или фото, Esc или ✕ — закрыть.
 */
export default function ImageViewer({ count, load, start, onClose }: Props) {
  const [index, setIndex] = useState(start);
  const [urls, setUrls] = useState<Record<number, string>>({});
  const [failed, setFailed] = useState<Record<number, boolean>>({});
  const [dx, setDx] = useState(0);
  // dx — и здесь: быстрый взмах отпускают раньше, чем React перерисует со сдвигом.
  const touch = useRef<{ x: number; y: number; dx: number; horizontal: boolean | null } | null>(null);
  /** Только что листали пальцем — следующий click не закрывает просмотр. */
  const swiped = useRef(false);

  const go = (step: number) => setIndex((i) => Math.min(count - 1, Math.max(0, i + step)));

  // Текущее и соседние — заранее, чтобы листалось без ожидания.
  useEffect(() => {
    let alive = true;
    for (const i of [index, index + 1, index - 1]) {
      if (i < 0 || i >= count || urls[i] || failed[i]) continue;
      load(i)
        .then((u) => alive && setUrls((prev) => ({ ...prev, [i]: u })))
        .catch(() => alive && setFailed((prev) => ({ ...prev, [i]: true })));
    }
    return () => {
      alive = false;
    };
    // urls/failed меняются от этих же загрузок — достаточно номера.
  }, [index, count]);

  useBackButton(onClose);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, count]);

  // stopPropagation: окно — портал внутри пузыря сообщения, его жесты (меню по долгому нажатию) не нужны.
  const onTouchStart = (e: React.TouchEvent) => {
    e.stopPropagation();
    if (e.touches.length !== 1) return;
    touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, horizontal: null };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    e.stopPropagation();
    const t = touch.current;
    if (!t || e.touches.length !== 1) return;
    const moveX = e.touches[0].clientX - t.x;
    const moveY = e.touches[0].clientY - t.y;
    if (t.horizontal === null && Math.hypot(moveX, moveY) > 8) t.horizontal = Math.abs(moveX) > Math.abs(moveY);
    if (!t.horizontal) return;
    // На краях альбома тянется туго — понятно, что дальше фото нет.
    const edge = (moveX > 0 && index === 0) || (moveX < 0 && index === count - 1);
    t.dx = moveX;
    setDx(edge ? moveX / 4 : moveX);
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    e.stopPropagation();
    const t = touch.current;
    touch.current = null;
    if (!t?.horizontal) return;
    swiped.current = true;
    setTimeout(() => (swiped.current = false), 350);
    if (t.dx <= -SWIPE_PX) go(1);
    else if (t.dx >= SWIPE_PX) go(-1);
    setDx(0);
  };

  const close = () => {
    if (!swiped.current) onClose();
  };
  const arrow = (step: number) => (e: React.MouseEvent) => {
    e.stopPropagation();
    go(step);
  };

  const url = urls[index];
  return createPortal(
    <div
      className={s.viewer}
      data-qz-dark=""
      role="dialog"
      aria-label={`Фото ${index + 1} из ${count}`}
      onClick={close}
      onContextMenu={(e) => e.stopPropagation()}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
    >
      <div className={s.bar}>
        <span className={s.counter}>
          {index + 1} / {count}
        </span>
        <button type="button" className={s.close} onClick={onClose} aria-label="Закрыть" title="Закрыть (Esc)">
          ✕
        </button>
      </div>
      <div className={s.stage} style={{ transform: `translateX(${dx}px)`, transition: dx ? "none" : undefined }}>
        {url ? (
          <img key={index} src={url} alt="" className={s.photo} draggable={false} />
        ) : failed[index] ? (
          <span className={s.failed}>Фото недоступно</span>
        ) : (
          <span className={s.spinner} />
        )}
      </div>
      {index > 0 && (
        <button type="button" className={`${s.nav} ${s.prev}`} onClick={arrow(-1)} aria-label="Предыдущее фото">
          ‹
        </button>
      )}
      {index < count - 1 && (
        <button type="button" className={`${s.nav} ${s.next}`} onClick={arrow(1)} aria-label="Следующее фото">
          ›
        </button>
      )}
    </div>,
    document.body
  );
}
