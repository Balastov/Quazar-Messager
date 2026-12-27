import { Hand } from "lucide-react";
import s from "./HandMark.module.css";

/** Поднятая рука: ярко-жёлтый кружок. corner — на углу аватарки или видео. */
export default function HandMark({ size = 22, corner = false }: { size?: number; corner?: boolean }) {
  return (
    <span className={corner ? `${s.mark} ${s.corner}` : s.mark} style={{ width: size, height: size }} role="img"
      aria-label="Рука поднята" title="Рука поднята">
      <Hand size={Math.round(size * 0.64)} strokeWidth={2.4} aria-hidden />
    </span>
  );
}
