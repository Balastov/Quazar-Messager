import { useEffect, useState } from "react";
import s from "./Messages.module.css";

/** Рисунки Noto Emoji; лицензии — public/reactions/ATTRIBUTION.md. Имя файла — коды символов эмодзи. */
const PICTURES = import.meta.glob<string>("../../chat/reactions/*.webp", { eager: true, query: "?url", import: "default" });

const code = (emoji: string) => [...emoji].map((c) => c.codePointAt(0)!.toString(16)).join("-");

/** Сколько играет анимация после того, как реакцию поставили. */
const PLAY_MS = 2400;

const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * Реакция картинкой: одинаковая на всех системах. Анимация лежит отдельно от сборки и качается,
 * только когда нужна; не скачалась — остаётся неподвижный рисунок.
 * Незнакомый эмодзи (из более новой версии) показываем как есть.
 */
export default function ReactionIcon({ emoji, playing, fresh }: {
  emoji: string;
  /** Играть, пока true (наведение). */
  playing?: boolean;
  /** Меняется, когда реакцию поставили: проиграть один раз. 0 — не ставили при нас. */
  fresh?: number;
}) {
  const [once, setOnce] = useState(false);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    if (!fresh) return;
    setOnce(true);
    const timer = window.setTimeout(() => setOnce(false), PLAY_MS);
    return () => window.clearTimeout(timer);
  }, [fresh]);

  const still = PICTURES[`../../chat/reactions/${code(emoji)}.webp`];
  if (!still) return <span>{emoji}</span>;
  const moving = (playing || once) && !broken && !calm();
  return (
    <img
      className={s.reactionIcon}
      src={moving ? `/reactions/${code(emoji)}.webp` : still}
      alt={emoji}
      draggable={false}
      onError={() => { if (moving) setBroken(true); }}
    />
  );
}
