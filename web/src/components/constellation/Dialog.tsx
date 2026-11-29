import { useEffect } from "react";
import s from "./Constellation.module.css";
import { useBackButton } from "../../platform/backButton";

interface Props {
  title: string;
  onClose: () => void;
  wide?: boolean;
  /** Своя ширина и высота окна (поверх обычной). */
  className?: string;
  children: React.ReactNode;
}

export default function Dialog({ title, onClose, wide = false, className, children }: Props) {
  useBackButton(onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className={s.overlay} onClick={onClose}>
      <div
        className={[s.dialog, wide ? s.dialogWide : "", className ?? ""].filter(Boolean).join(" ")}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className={s.dialogHeader}>
          <h3 className={s.dialogTitle}>{title}</h3>
          <button type="button" className={s.close} onClick={onClose} aria-label="Закрыть">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
