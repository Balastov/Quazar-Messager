import { Gamepad2 } from "lucide-react";
import { useGame } from "../../store/presence";
import { gameText } from "../../utils/presence";
import s from "./CustomStatus.module.css";

/** «Играет в Dota 2 · 1 ч 20 мин» (compact — только значок, текст в подсказке). */
export default function GameBadge({
  userId,
  compact = false,
  className,
}: {
  userId: string | null | undefined;
  compact?: boolean;
  className?: string;
}) {
  const game = useGame(userId);
  if (!game) return null;
  const text = gameText(game);
  return (
    <span className={`${compact ? s.badgeCompact : s.badge} ${className ?? ""}`} title={text}>
      <Gamepad2 size={compact ? 14 : 15} strokeWidth={2} aria-label={compact ? text : undefined} aria-hidden={!compact} />
      {!compact && <span className={s.text}>{text}</span>}
    </span>
  );
}
