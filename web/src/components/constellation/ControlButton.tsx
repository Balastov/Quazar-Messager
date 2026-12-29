import UnreadBadge from "../chat/UnreadBadge";
import s from "./Constellation.module.css";

/** Круглая стеклянная кнопка-иконка: подсказка при наведении, подпись — для экранных дикторов. */
export default function ControlButton({
  icon,
  label,
  onClick,
  tone = "default",
  pressed,
  disabled,
  badge = 0,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  tone?: "default" | "on" | "off" | "hand" | "leave";
  pressed?: boolean;
  disabled?: boolean;
  /** Число новых (сообщений в чате) на кружке. */
  badge?: number;
}) {
  const toneClass = tone === "on" ? s.ctrlOn : tone === "off" ? s.ctrlOff : tone === "hand" ? s.ctrlHand : tone === "leave" ? s.ctrlLeave : "";
  return (
    <button
      type="button"
      className={`${s.ctrl} ${toneClass}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
    >
      {icon}
      {badge > 0 && <UnreadBadge count={badge} className={s.ctrlBadge} />}
    </button>
  );
}
