/**
 * Знак Quazar «Q-джет»: кольцо буквы Q, ядро и луч-хвост.
 * Цвета берутся из темы: --qz-logo-ring (кольцо) и --qz-logo-jet (ядро и луч),
 * см. styles/theme.css и styles/themes.css.
 * Рамка 0..60 с центром в ядре (30,30): ядро всегда ровно посередине контейнера,
 * луч заканчивается у угла квадрата, в который вписано кольцо.
 * compact — упрощённый знак для 16–24 px: без ядра, линии толще.
 */
type Props = {
  className?: string;
  size?: number;
  title?: string;
  compact?: boolean;
};

export default function QuazarMark({ className, size, title, compact = false }: Props) {
  const ring = { stroke: "var(--qz-logo-ring)" };
  const jet = { stroke: "var(--qz-logo-jet)" };
  return (
    <svg
      className={className}
      viewBox="0 0 60 60"
      width={size}
      height={size}
      fill="none"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {compact ? (
        <>
          <circle cx="30" cy="30" r="18" strokeWidth="7.5" style={ring} />
          <line x1="38.5" y1="38.5" x2="48.8" y2="48.8" strokeWidth="7.5" strokeLinecap="round" style={jet} />
        </>
      ) : (
        <>
          <circle cx="30" cy="30" r="18" strokeWidth="5" style={ring} />
          <line x1="37" y1="37" x2="50.1" y2="50.1" strokeWidth="5" strokeLinecap="round" style={jet} />
          <circle cx="30" cy="30" r="4.5" style={{ fill: "var(--qz-logo-jet)" }} />
        </>
      )}
    </svg>
  );
}
