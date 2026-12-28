import { useState } from "react";
import { Ban } from "lucide-react";
import Mark from "../constellation/Mark";
import { notifyInfo } from "../../notifications/notify";
import { BLOCK_SCOPES, NO_BLOCK, isAnyBlock, normalizeBlock, useBlockOf, useBlocksStore, type BlockFlags, type BlockScope } from "../../store/blocks";
import s from "./UserProfile.module.css";

export const SCOPE_TEXT: Record<BlockScope, { label: string; hint: string }> = {
  calls: { label: "Звонки", hint: "Звонки не доходят — у звонящего вы «не в сети»" },
  dm: { label: "Личные сообщения", hint: "Сообщения, реакции и «печатает…» в личке не приходят" },
  satellites: { label: "В Спутниках", hint: "Сообщения свёрнуты, упоминания и ответы не тревожат" },
  rooms: { label: "В Планетах и Комнатах", hint: "Голос и экран без звука, чат свёрнут, «Позвать» не приходит" },
};

/** «Звонки, личные сообщения» — коротко, что сейчас заблокировано. */
export function blockSummary(flags: BlockFlags): string {
  if (flags.full) return "полностью";
  const parts = BLOCK_SCOPES.filter((scope) => flags[scope]).map((scope) => SCOPE_TEXT[scope].label.toLowerCase());
  return parts.join(", ");
}

interface Props {
  userId: string;
  name: string;
  /** Сразу раскрыть выбор (открыли из «Заблокировать…» в меню чата). */
  initiallyOpen?: boolean;
}

/**
 * Блокировка в профиле: одна или несколько частей. «Полная» отмечает все и не даёт
 * снимать их по одной. Заблокированный об этом не узнаёт.
 */
export default function BlockPanel({ userId, name, initiallyOpen = false }: Props) {
  const current = useBlockOf(userId);
  const setBlock = useBlocksStore((st) => st.setBlock);
  const [open, setOpen] = useState(initiallyOpen);
  const [draft, setDraft] = useState<BlockFlags>(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blocked = isAnyBlock(current);
  const next = normalizeBlock(draft);
  const changed = BLOCK_SCOPES.some((scope) => next[scope] !== current[scope]) || next.full !== current.full;

  const toggle = (scope: BlockScope | "full") =>
    setDraft((d) => (scope === "full" ? (d.full ? { ...NO_BLOCK } : normalizeBlock({ ...d, full: true })) : { ...d, [scope]: !d[scope] }));

  const save = async (flags: BlockFlags) => {
    setBusy(true);
    setError(null);
    try {
      await setBlock(userId, flags);
      notifyInfo({
        title: name,
        body: isAnyBlock(flags) ? `Заблокирован(а): ${blockSummary(normalizeBlock(flags))}` : "Разблокирован(а)",
      });
      setOpen(false);
    } catch {
      setError("Не получилось — попробуйте ещё раз");
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <div className={s.blockRow}>
        {blocked && <span className={s.blockState}><Mark icon={Ban} /> Заблокирован(а): {blockSummary(current)}</span>}
        <button
          type="button"
          className={blocked ? s.blockLink : `${s.blockLink} ${s.blockLinkDanger}`}
          onClick={() => {
            setDraft(current);
            setOpen(true);
          }}
        >
          {blocked ? "Изменить" : "Заблокировать…"}
        </button>
      </div>
    );
  }

  return (
    <fieldset className={s.blockPanel} disabled={busy}>
      <legend className={s.blockTitle}>Что заблокировать</legend>
      <label className={`${s.blockOption} ${s.blockFull}`}>
        <input type="checkbox" checked={next.full} onChange={() => toggle("full")} />
        <span>
          <b>Полная блокировка</b>
          <small>Всё сразу: звонки, личка, Спутники, Планеты и Комнаты</small>
        </span>
      </label>
      {BLOCK_SCOPES.map((scope) => (
        <label key={scope} className={`${s.blockOption} ${next.full ? s.blockLocked : ""}`}>
          <input type="checkbox" checked={next[scope]} disabled={next.full} onChange={() => toggle(scope)} />
          <span>
            <b>{SCOPE_TEXT[scope].label}</b>
            <small>{SCOPE_TEXT[scope].hint}</small>
          </span>
        </label>
      ))}
      <p className={s.blockNote}>Человек не узнает о блокировке. Снять её можно здесь же, в профиле.</p>
      {error && <p className={s.blockError}>{error}</p>}
      <div className={s.blockButtons}>
        {blocked && (
          <button type="button" className={s.blockSecondary} onClick={() => void save(NO_BLOCK)}>
            Разблокировать
          </button>
        )}
        <span className={s.blockSpacer} />
        <button type="button" className={s.blockSecondary} onClick={() => setOpen(false)}>
          Отмена
        </button>
        <button
          type="button"
          className={s.blockSave}
          disabled={!changed || (!blocked && !isAnyBlock(next))}
          onClick={() => void save(next)}
        >
          {blocked && !isAnyBlock(next) ? "Разблокировать" : "Сохранить"}
        </button>
      </div>
    </fieldset>
  );
}
