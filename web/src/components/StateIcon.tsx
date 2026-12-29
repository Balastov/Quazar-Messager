import type { LucideIcon } from "lucide-react";
import s from "./StateIcon.module.css";

/**
 * Контурный значок с состоянием: включено — зелёный, выключено — фиолетовый, перечёркнут красным.
 * idle — действие, которое сейчас не идёт (показ экрана): фиолетовый без черты.
 */
export default function StateIcon({ icon: Icon, state, size = 20 }: { icon: LucideIcon; state: "on" | "off" | "idle"; size?: number }) {
  return (
    <span className={`${s.icon} ${state === "on" ? s.on : ""}`} aria-hidden>
      <Icon size={size} strokeWidth={1.9} className={state === "off" ? s.cut : undefined} />
      {state === "off" && (
        <svg className={s.slash} viewBox="0 0 24 24" width={size} height={size} fill="none" strokeWidth="2.2" strokeLinecap="round">
          <path d="M3.5 3.5l17 17" />
        </svg>
      )}
    </span>
  );
}
