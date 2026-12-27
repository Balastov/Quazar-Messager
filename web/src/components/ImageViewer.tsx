import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import s from "./ImageViewer.module.css";
import { useBackButton } from "../platform/backButton";

/** Сдвиг пальцем больше этого (px) — листаем; меньше — фото возвращается на место. */
const SWIPE_PX = 50;
/** Во столько раз увеличивает двойное нажатие — как в приложении для Android. */
const DOUBLE_ZOOM = 2.5;
const MAX_ZOOM = 6;
const BUTTON_STEP = 1.5;
/** Второе нажатие за это время — двойное; одиночное закрывает фото, только когда ясно, что второго не будет. */
const DOUBLE_MS = 280;

interface Point {
  x: number;
  y: number;
}

/** Масштаб и сдвиг фото; scale 1 — целиком в окне. smooth — переход с анимацией (кнопки, двойное нажатие). */
interface View extends Point {
  scale: number;
  smooth: boolean;
}

const WHOLE: View = { scale: 1, x: 0, y: 0, smooth: true };

const clamp = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value));

interface Props {
  count: number;
  /** blob: URL картинки по номеру (кешируется снаружи). */
  load: (index: number) => Promise<string>;
  start: number;
  onClose: () => void;
  /** Как назвать окно, если фото одно. */
  label?: string;
}

/**
 * Фото на весь экран, одно или альбомом: свайп влево/вправо, стрелки ‹ › и клавиши ←/→, счётчик «2 / 5».
 * Масштаб: колесо, щипок, двойное нажатие, кнопки − и +, клавиши + − 0; увеличенное фото двигается мышью или пальцем.
 * Нажатие по фону или целому фото, Esc или ✕ — закрыть.
 */
export default function ImageViewer({ count, load, start, onClose, label = "Картинка" }: Props) {
  const [index, setIndex] = useState(start);
  const [urls, setUrls] = useState<Record<number, string>>({});
  const [failed, setFailed] = useState<Record<number, boolean>>({});
  const [dx, setDx] = useState(0);
  // dx — и здесь: быстрый взмах отпускают раньше, чем React перерисует со сдвигом.
  const touch = useRef<{ x: number; y: number; dx: number; horizontal: boolean | null } | null>(null);
  /** Только что листали пальцем — следующий click не закрывает просмотр. */
  const swiped = useRef(false);

  const viewerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const photoRef = useRef<HTMLImageElement>(null);
  const [view, setView] = useState<View>(WHOLE);
  // Жесты идут чаще перерисовок — считаем от последнего значения, а не от нарисованного.
  const latest = useRef(view);
  /** Прошлое положение пальцев: dist — между двумя, 0 — палец один и двигает увеличенное фото. */
  const fingers = useRef<(Point & { dist: number }) | null>(null);
  const clickTimer = useRef<ReturnType<typeof setTimeout>>();
  const stopDrag = useRef<() => void>();

  const show = (next: View) => {
    latest.current = next;
    setView(next);
  };

  /** Увеличить в by раз вокруг точки экрана (без неё — вокруг центра): что было под ней, там и остаётся. */
  const zoom = (by: number, at?: Point, smooth = false, pan: Point = { x: 0, y: 0 }) => {
    const photo = photoRef.current;
    const area = stageRef.current?.getBoundingClientRect();
    if (!photo || !area) return;
    const prev = latest.current;
    // Длинный снимок экрана в окне совсем узкий: ему нужно больше обычного предела.
    const max = Math.max(MAX_ZOOM, photo.offsetWidth ? (photo.naturalWidth / photo.offsetWidth) * 2 : 0);
    const scale = Math.min(max, Math.max(1, prev.scale * by));
    const from = at ? { x: at.x - area.left - area.width / 2, y: at.y - area.top - area.height / 2 } : { x: 0, y: 0 };
    const ratio = scale / prev.scale;
    // Край фото не отходит от края окна.
    const limitX = Math.max(0, (photo.offsetWidth * scale - area.width) / 2);
    const limitY = Math.max(0, (photo.offsetHeight * scale - area.height) / 2);
    show({
      scale,
      x: clamp(from.x + (prev.x - from.x) * ratio + pan.x, limitX),
      y: clamp(from.y + (prev.y - from.y) * ratio + pan.y, limitY),
      smooth,
    });
  };

  const go = (step: number) => {
    show(WHOLE);
    setIndex((i) => Math.min(count - 1, Math.max(0, i + step)));
  };

  /** Жест закончился: click, который браузер пришлёт следом, не должен закрыть просмотр. */
  const skipClick = () => {
    swiped.current = true;
    setTimeout(() => (swiped.current = false), 350);
  };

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
      else if (e.ctrlKey || e.metaKey || e.altKey) return; // Ctrl и + — масштаб самой страницы
      else if (e.key === "+" || e.key === "=") zoom(BUTTON_STEP, undefined, true);
      else if (e.key === "-") zoom(1 / BUTTON_STEP, undefined, true);
      else if (e.key === "0") show(WHOLE);
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, count]);

  // Колесо и щипок тачпада. Не через React: его обработчик wheel пассивный, страницу под окном не удержать.
  useEffect(() => {
    const el = viewerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const px = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      // Щипок тачпада браузер присылает как колесо с Ctrl и мелким шагом.
      zoom(Math.exp(-clamp(px, 120) * (e.ctrlKey ? 0.01 : 0.002)), { x: e.clientX, y: e.clientY });
    };
    // Safari на Mac шлёт щипок тачпада своими событиями; на iPhone они дублируют касания.
    let last = 1;
    const onGesture = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale: number; clientX: number; clientY: number };
      if (e.type === "gesturechange" && !fingers.current) zoom(g.scale / last, { x: g.clientX, y: g.clientY });
      last = g.scale;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGesture);
    el.addEventListener("gesturechange", onGesture);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGesture);
      el.removeEventListener("gesturechange", onGesture);
    };
  }, []);

  useEffect(
    () => () => {
      clearTimeout(clickTimer.current);
      stopDrag.current?.();
    },
    []
  );

  /** Запомнить пальцы; true — жест про масштаб, а не про листание. */
  const holdFingers = (touches: React.TouchList): boolean => {
    const [a, b] = [touches[0], touches[1]];
    if (b) {
      fingers.current = {
        x: (a.clientX + b.clientX) / 2,
        y: (a.clientY + b.clientY) / 2,
        dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      };
    } else if (a && latest.current.scale > 1) fingers.current = { x: a.clientX, y: a.clientY, dist: 0 };
    else fingers.current = null;
    return !!fingers.current;
  };

  // stopPropagation: окно — портал внутри пузыря сообщения, его жесты (меню по долгому нажатию) не нужны.
  const onTouchStart = (e: React.TouchEvent) => {
    e.stopPropagation();
    if (holdFingers(e.touches)) {
      // Второй палец лёг посреди листания — фото возвращается на место.
      touch.current = null;
      setDx(0);
      return;
    }
    if (e.touches.length !== 1) return;
    touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, horizontal: null };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    e.stopPropagation();
    const prev = fingers.current;
    if (prev) {
      if (!holdFingers(e.touches)) return;
      const now = fingers.current!;
      const pinch = prev.dist > 0 && now.dist > 0;
      if (pinch || Math.hypot(now.x - prev.x, now.y - prev.y) > 0) swiped.current = true;
      if (pinch) zoom(now.dist / prev.dist, prev, false, { x: now.x - prev.x, y: now.y - prev.y });
      else if (!prev.dist && !now.dist) zoom(1, undefined, false, { x: now.x - prev.x, y: now.y - prev.y });
      return;
    }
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
    if (fingers.current) {
      holdFingers(e.touches); // один из двух пальцев остался — дальше он двигает фото
      if (swiped.current) skipClick();
      return;
    }
    const t = touch.current;
    touch.current = null;
    if (!t?.horizontal) return;
    skipClick();
    if (t.dx <= -SWIPE_PX) go(1);
    else if (t.dx >= SWIPE_PX) go(-1);
    setDx(0);
  };

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || latest.current.scale === 1) return;
    e.preventDefault();
    let last = { x: e.clientX, y: e.clientY };
    let moved = 0;
    const move = (m: MouseEvent) => {
      const pan = { x: m.clientX - last.x, y: m.clientY - last.y };
      last = { x: m.clientX, y: m.clientY };
      moved += Math.hypot(pan.x, pan.y);
      zoom(1, undefined, false, pan);
    };
    const stop = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", stop);
      if (moved > 3) skipClick();
    };
    stopDrag.current = stop;
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", stop);
  };

  const close = () => {
    if (!swiped.current) onClose();
  };
  const onPhotoClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (swiped.current) return;
    if (clickTimer.current) {
      clearTimeout(clickTimer.current);
      clickTimer.current = undefined;
      if (latest.current.scale > 1) show(WHOLE);
      else zoom(DOUBLE_ZOOM, { x: e.clientX, y: e.clientY }, true);
      return;
    }
    clickTimer.current = setTimeout(() => {
      clickTimer.current = undefined;
      if (latest.current.scale === 1) onClose();
    }, DOUBLE_MS);
  };
  const arrow = (step: number) => (e: React.MouseEvent) => {
    e.stopPropagation();
    go(step);
  };

  const url = urls[index];
  return createPortal(
    <div
      ref={viewerRef}
      className={s.viewer}
      data-qz-dark=""
      role="dialog"
      aria-label={count > 1 ? `Фото ${index + 1} из ${count}` : label}
      onClick={close}
      onMouseDown={onMouseDown}
      onContextMenu={(e) => e.stopPropagation()}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
    >
      <div className={s.bar}>
        {count > 1 && (
          <span className={s.counter}>
            {index + 1} / {count}
          </span>
        )}
        <div className={s.tools} onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            className={`${s.tool} ${s.zoom}`}
            onClick={() => zoom(1 / BUTTON_STEP, undefined, true)}
            disabled={view.scale === 1}
            aria-label="Уменьшить"
            title="Уменьшить (−)"
          >
            −
          </button>
          <button type="button" className={s.percent} onClick={() => show(WHOLE)} aria-label="Показать целиком" title="Показать целиком (0)">
            {Math.round(view.scale * 100)}%
          </button>
          <button
            type="button"
            className={`${s.tool} ${s.zoom}`}
            onClick={() => zoom(BUTTON_STEP, undefined, true)}
            disabled={!url}
            aria-label="Увеличить"
            title="Увеличить (+)"
          >
            +
          </button>
          <button type="button" className={s.tool} onClick={onClose} aria-label="Закрыть" title="Закрыть (Esc)">
            ✕
          </button>
        </div>
      </div>
      <div ref={stageRef} className={s.stage} style={{ transform: `translateX(${dx}px)`, transition: dx ? "none" : undefined }}>
        {url ? (
          <img
            key={index}
            ref={photoRef}
            src={url}
            alt=""
            className={s.photo}
            style={{
              transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
              transition: view.smooth ? undefined : "none",
              cursor: view.scale > 1 ? "grab" : undefined,
            }}
            onClick={onPhotoClick}
            draggable={false}
          />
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
