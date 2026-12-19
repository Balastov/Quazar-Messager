import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { PANE_KEY_STEP } from "../../store/layout";
import s from "./PaneResizer.module.css";

interface Props {
  /** Чью ширину меняем — для подписи: «Ширина списка чатов». */
  label: string;
  /** Текущая ширина панели (px). */
  width: number;
  min: number;
  /** Наибольшая ширина сейчас (зависит от окна). */
  max: () => number;
  onChange: (width: number) => void;
  /** Отпустили или нажали клавишу — запомнить. */
  onCommit: (width: number) => void;
  /** Двойной щелчок — ширина по умолчанию. */
  onReset: () => void;
  /** Потянули уже min — свернуть панель (список чатов — в колонку аватаров, каналы — совсем). */
  onCollapse?: () => void;
}

/** Правый край левой панели: тянуть мышью, стрелками с клавиатуры; двойной щелчок — как было. */
export default function PaneResizer({ label, width, min, max, onChange, onCommit, onReset, onCollapse }: Props) {
  const drag = useRef<{ x: number; width: number; last: number; collapse: boolean } | null>(null);
  const clamp = (value: number) => Math.round(Math.min(Math.max(min, max()), Math.max(min, value)));

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, width, last: width, collapse: false };
    document.body.classList.add(s.resizing);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const raw = d.width + e.clientX - d.x;
    // Утянули заметно левее минимума — отпустят, и панель свернётся.
    d.collapse = !!onCollapse && raw < min - 80;
    d.last = clamp(raw);
    onChange(d.last);
  };
  const finish = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    document.body.classList.remove(s.resizing);
    if (d.collapse && onCollapse) {
      onChange(d.width);
      onCollapse();
    } else if (d.last !== d.width) onCommit(d.last);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: PANE_KEY_STEP, ArrowLeft: -PANE_KEY_STEP }[e.key];
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      onCommit(e.key === "Home" ? min : clamp(Number.POSITIVE_INFINITY));
    } else if (step) {
      e.preventDefault();
      onCommit(clamp(width + step));
    }
  };

  return (
    <div
      className={s.resizer}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={Math.max(min, Math.round(max()))}
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      title={`${label}: потяните за край. Двойной щелчок — как было`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
    />
  );
}
