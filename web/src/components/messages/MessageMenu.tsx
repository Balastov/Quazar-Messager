import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";
import { REACTIONS, REACTIONS_SHORT } from "../../chat/reactions";
import ReactionIcon from "./ReactionIcon";
import s from "./Messages.module.css";
import { useBackButton } from "../../platform/backButton";
import { usePhoneLayout } from "../../navigation/usePhoneLayout";

export interface MenuAction {
  label: string;
  /** Линейный значок слева; в одном меню — у всех пунктов или ни у одного. */
  icon?: ReactNode;
  onClick: () => void;
  danger?: boolean;
  /** Подсказка справа, например быстрый способ: «Alt+клик». */
  hint?: string;
}

interface Props {
  /** Точка, у которой открыть меню (клик правой кнопкой, долгое нажатие, кнопка «⋯»). */
  at: { x: number; y: number };
  /** null — реакции здесь ставить нельзя (например, нет ключей шифрования). */
  reaction: { current: string | null; onPick: (emoji: string) => void } | null;
  actions: MenuAction[];
  onClose: () => void;
  /** Короткий текст сообщения: на телефоне показываем его над шторкой, чтобы было видно, к чему меню. */
  preview?: string;
}

const EDGE = 8;

/**
 * Меню сообщения: строка реакций и действия. Рисуется в body — пузыри и панели
 * со стеклом (backdrop-filter) иначе перекрывают его, какой z-index ни ставь.
 */
export default function MessageMenu({ at, reaction, actions, onClose, preview }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  // На телефоне — шторка снизу: до неё дотягивается большой палец, и она не закрывает само сообщение.
  const sheet = usePhoneLayout();
  // Своя реакция из дальних рядов видна сразу: иначе её не снять, не зная, где она.
  const [allReactions, setAllReactions] = useState(
    () => (REACTIONS as readonly string[]).indexOf(reaction?.current ?? "") >= REACTIONS_SHORT
  );
  const [hovered, setHovered] = useState<string | null>(null);

  // Не вылезать за край экрана: у нижнего края — раскрываться вверх, у правого — влево.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || sheet) return;
    // offset*, а не getBoundingClientRect: тот учитывает scale анимации появления.
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const left = Math.max(EDGE, Math.min(at.x, window.innerWidth - width - EDGE));
    // И не выше верхнего края — даже если точку передали неудачно.
    const top = Math.max(
      EDGE,
      at.y + height + EDGE > window.innerHeight ? at.y - height : at.y
    );
    setPos({ left, top });
  }, [at.x, at.y, sheet, allReactions]);

  useBackButton(onClose);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    // Прокрутили ленту или изменили окно — меню уже не у своего сообщения.
    const onMove = () => { if (!sheet) onClose(); };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onMove);
    document.addEventListener("wheel", onMove, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onMove);
      document.removeEventListener("wheel", onMove);
    };
  }, [onClose, sheet]);

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  const item = (a: MenuAction) => (
    <button
      key={a.label}
      type="button"
      role="menuitem"
      className={a.danger ? s.menuItemDanger : s.menuItem}
      onClick={() => run(a.onClick)}
    >
      {a.icon ? <span className={s.menuIcon}>{a.icon}{a.label}</span> : a.label}
      {a.hint && !sheet && <span className={s.menuHint}>{a.hint}</span>}
    </button>
  );
  // В шторке опасные действия — отдельной группой в самом низу, подальше от «Ответить».
  const safe = sheet ? actions.filter((a) => !a.danger) : actions;
  const danger = sheet ? actions.filter((a) => a.danger) : [];

  const body = (
    <div ref={ref} className={sheet ? s.menuSheet : s.menu} style={sheet ? undefined : pos} role="menu">
      {sheet && <div className={s.sheetGrip} aria-hidden="true" />}
      {reaction && (
        <div className={s.menuReactions} role="group" aria-label="Реакции">
          {(allReactions ? REACTIONS : REACTIONS.slice(0, REACTIONS_SHORT)).map((emoji) => (
            <button
              key={emoji}
              type="button"
              className={emoji === reaction.current ? s.menuEmojiActive : s.menuEmoji}
              aria-pressed={emoji === reaction.current}
              aria-label={emoji === reaction.current ? `Убрать ${emoji}` : `Реакция ${emoji}`}
              onPointerEnter={(e) => { if (e.pointerType === "mouse") setHovered(emoji); }}
              onPointerLeave={() => setHovered(null)}
              onClick={() => run(() => reaction.onPick(emoji))}
            >
              <ReactionIcon emoji={emoji} playing={hovered === emoji} />
            </button>
          ))}
          {!allReactions && (
            <button type="button" className={s.menuEmoji} aria-label="Все реакции" title="Все реакции" onClick={() => setAllReactions(true)}>
              <ChevronDown size={20} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {safe.map(item)}
      {danger.length > 0 && <div className={s.sheetDangerGroup}>{danger.map(item)}</div>}
    </div>
  );

  return createPortal(
    sheet ? (
      <div className={s.sheetBackdrop}>
        {preview && <div className={s.sheetPreview}>{preview}</div>}
        {body}
      </div>
    ) : body,
    document.fullscreenElement ?? document.body
  );
}
