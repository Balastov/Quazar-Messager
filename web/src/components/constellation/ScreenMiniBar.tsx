import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { IconStarMic, IconStarMicOff } from "../icons";
import { Ellipsis, GripVertical, Minimize2, X } from "lucide-react";
import s from "./ScreenMiniBar.module.css";

const KEY = "quazar-screen-mini";
interface Saved { closed: boolean; x: number; y: number }

function read(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Saved> | null;
    const part = (value: unknown, or: number) => (typeof value === "number" && value >= 0 && value <= 1 ? value : or);
    return { closed: saved?.closed === true, x: part(saved?.x, 0.5), y: part(saved?.y, 1) };
  } catch { return { closed: false, x: 0.5, y: 1 }; }
}

/**
 * Мини-форма поверх полноэкранного показа: кнопки разговора, «Ещё» и возврат. Перетаскивается за ручку,
 * ✕ сворачивает её в точку в углу. Место и «свёрнута» запоминаются на устройстве.
 */
export default function ScreenMiniBar({ name, hint, micOn, children, more, exitLabel, onExit }: {
  name: string;
  hint: string;
  /** Микрофон — на точке свёрнутой формы; undefined — значок без состояния. */
  micOn?: boolean;
  /** Кнопки разговора. */
  children?: ReactNode;
  /** Всё остальное — в панели «Ещё». */
  more?: ReactNode;
  exitLabel: string;
  onExit: () => void;
}) {
  const [place, setPlace] = useState(read);
  const [moreOpen, setMoreOpen] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  // За какое место ручки взялись; null — не тянут.
  const grab = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(place)); } catch { /* только на этот раз */ }
  }, [place]);

  const move = (event: PointerEvent) => {
    if (!grab.current || !area.current || !bar.current) return;
    const outer = area.current.getBoundingClientRect(), inner = bar.current.getBoundingClientRect();
    const part = (at: number, room: number) => (room <= 0 ? 0.5 : Math.min(1, Math.max(0, at / room)));
    const x = part(event.clientX - grab.current.x - outer.left, outer.width - inner.width);
    const y = part(event.clientY - grab.current.y - outer.top, outer.height - inner.height);
    setPlace((current) => ({ ...current, x, y }));
  };

  if (place.closed) {
    return (
      <button type="button" className={`${s.dot} ${micOn === false ? s.dotOff : ""}`}
        onClick={() => setPlace((current) => ({ ...current, closed: false }))}
        aria-label="Показать кнопки созвона" title="Показать кнопки созвона">
        {micOn === false ? <IconStarMicOff size={22} /> : <IconStarMic size={22} />}
      </button>
    );
  }

  return (
    // Сетка держит форму внутри экрана при любом его размере: место — доля свободного пространства.
    <div className={s.area}>
      <div ref={area} className={s.grid} style={{
        gridTemplateColumns: `minmax(0, ${place.x}fr) auto minmax(0, ${1 - place.x}fr)`,
        gridTemplateRows: `minmax(0, ${place.y}fr) auto minmax(0, ${1 - place.y}fr)`,
      }}>
        <div ref={bar} className={s.bar} role="toolbar" aria-label="Кнопки созвона поверх показа">
          {more && moreOpen && (
            <div className={`${s.more} ${place.y < 0.5 ? s.moreBelow : ""} ${place.x < 0.3 ? s.moreLeft : place.x > 0.7 ? s.moreRight : ""}`}>
              {more}
            </div>
          )}
          <span className={s.grip} title="Перетащить"
            onPointerDown={(event) => {
              if (event.button !== 0 || !bar.current) return;
              const box = bar.current.getBoundingClientRect();
              grab.current = { x: event.clientX - box.left, y: event.clientY - box.top };
              event.currentTarget.setPointerCapture?.(event.pointerId);
            }}
            onPointerMove={move}
            onPointerUp={() => { grab.current = null; }}
            onPointerCancel={() => { grab.current = null; }}>
            <GripVertical size={18} aria-hidden />
          </span>
          <span className={s.who}><b>{name}</b><small>{hint}</small></span>
          {children}
          <span className={s.line} aria-hidden />
          {more && (
            <button type="button" className={s.small} aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}
              aria-label="Ещё: звук показа, указатели и другое" title="Ещё: звук показа, указатели и другое">
              <Ellipsis size={20} aria-hidden />
            </button>
          )}
          <button type="button" className={s.small} onClick={onExit} aria-label={exitLabel} title={exitLabel}>
            <Minimize2 size={18} aria-hidden />
          </button>
          <button type="button" className={s.small} onClick={() => { setMoreOpen(false); setPlace((current) => ({ ...current, closed: true })); }}
            aria-label="Скрыть кнопки созвона" title="Скрыть кнопки созвона — останется точка в углу">
            <X size={18} aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}
