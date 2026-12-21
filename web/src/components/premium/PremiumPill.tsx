import PremiumBadge from "./PremiumBadge";
import s from "./Premium.module.css";

/** «★ Premium» — метка на том, что доступно с Quazar Premium (темы, кнопки, плитки). */
export default function PremiumPill({ className }: { className?: string }) {
  return (
    <span className={[s.pill, className ?? ""].filter(Boolean).join(" ")}>
      <PremiumBadge size={11} filled />
      Premium
    </span>
  );
}
