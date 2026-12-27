import type { LucideIcon } from "lucide-react";
import s from "./Constellation.module.css";

/** Значок в строке текста вместо эмодзи: на всех системах одинаковый и цвета самой строки. */
export default function Mark({ icon: Icon, size = 14 }: { icon: LucideIcon; size?: number }) {
  return <Icon size={size} className={s.inlineIcon} aria-hidden />;
}
