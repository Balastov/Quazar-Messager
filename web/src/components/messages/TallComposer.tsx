import { useEffect, useState, type CSSProperties } from "react";
import { Maximize2, Minimize2 } from "lucide-react";

/** Обычная высота поля ввода; развёрнутое — до 60% окна. */
const NORMAL_MAX = 200;

/**
 * Развернуть поле ввода для длинного текста (компьютер): кнопка появляется, когда текст длинный
 * (от трёх строк) или поле уже развёрнуто. Сменили чат — снова обычное.
 */
export function useTallComposer(text: string, resetKey: unknown, enabled: boolean) {
  const [tall, setTall] = useState(false);
  useEffect(() => setTall(false), [resetKey]);
  const long = text.split("\n").length >= 3 || text.length > 240;
  const on = enabled && tall;
  return {
    tall: on,
    showToggle: enabled && (long || tall),
    toggle: () => setTall((value) => !value),
    maxHeight: on ? Math.max(NORMAL_MAX, Math.round(window.innerHeight * 0.6)) : NORMAL_MAX,
    style: on ? ({ minHeight: "min(38vh, 360px)" } as CSSProperties) : undefined,
  };
}

export function TallComposerButton({ tall, onToggle, className }: { tall: boolean; onToggle: () => void; className?: string }) {
  return (
    <button
      type="button"
      className={className}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onToggle}
      aria-pressed={tall}
      aria-label={tall ? "Свернуть поле ввода" : "Развернуть поле ввода"}
      title={tall ? "Обычное поле" : "Развернуть поле для длинного текста"}
    >
      {tall ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
    </button>
  );
}
