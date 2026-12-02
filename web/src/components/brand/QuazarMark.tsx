/**
 * Знак Quazar «Q-джет»: кольцо буквы Q, ядро и луч-хвост.
 * Цвета берутся из темы: --qz-logo-ring (кольцо) и --qz-logo-jet (ядро и луч),
 * см. styles/theme.css и styles/themes.css.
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
      viewBox="4 4 60 60"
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
          <line x1="38" y1="38" x2="55" y2="55" strokeWidth="7.5" strokeLinecap="round" style={jet} />
        </>
      ) : (
        <>
          <circle cx="30" cy="30" r="18" strokeWidth="5" style={ring} />
          <line x1="37" y1="37" x2="56" y2="56" strokeWidth="5" strokeLinecap="round" style={jet} />
          <circle cx="30" cy="30" r="4.5" style={{ fill: "var(--qz-logo-jet)" }} />
        </>
      )}
    </svg>
  );
}
