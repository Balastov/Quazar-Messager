import { CircleHelp } from "lucide-react";
import { openHelp } from "./store";

/** Знак вопроса рядом с заголовком: открывает нужную статью справки. */
export default function HelpButton({ article, className, label }: { article: string; className?: string; label: string }) {
  return (
    <button type="button" className={className} onClick={() => openHelp(article)} aria-label={label} title={label}>
      <CircleHelp size={18} aria-hidden />
    </button>
  );
}
