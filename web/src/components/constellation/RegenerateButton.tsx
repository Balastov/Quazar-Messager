import { useCallback, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { RegenerateMode } from "../../api/telescope";
import MessageMenu from "../messages/MessageMenu";

/** Пункты как в меню OWUI под ответом. */
export const REGENERATE_CHOICES: { mode: RegenerateMode; label: string }[] = [
  { mode: "retry", label: "Перегенерировать" },
  { mode: "details", label: "Больше деталей" },
  { mode: "concise", label: "Меньше деталей" },
];

/** Кнопка под ответом ИИ: открывает меню «Перегенерировать / Больше деталей / Меньше деталей». */
export default function RegenerateButton({ className, disabled, onPick }: {
  className: string;
  disabled?: boolean;
  onPick: (mode: RegenerateMode) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  // Нажатие на саму кнопку при открытом меню сначала закрывает его (клик вне меню) — не открываем снова.
  const closedAt = useRef(0);
  const close = useCallback(() => {
    closedAt.current = Date.now();
    setAt(null);
  }, []);
  const toggle = () => {
    if (at) return close();
    if (Date.now() - closedAt.current < 400) return;
    const rect = button.current?.getBoundingClientRect();
    if (rect) setAt({ x: rect.left, y: rect.bottom + 4 });
  };
  return (
    <>
      <button ref={button} type="button" className={className} disabled={disabled} onClick={toggle}
        aria-haspopup="menu" aria-expanded={!!at} aria-label="Перегенерировать" title="Перегенерировать">
        <RefreshCw size={15} aria-hidden />
      </button>
      {at && <MessageMenu at={at} reaction={null} onClose={close}
        actions={REGENERATE_CHOICES.map(({ mode, label }) => ({ label, onClick: () => onPick(mode) }))} />}
    </>
  );
}
