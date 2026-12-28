import { useState } from "react";
import { AtSign, Bell, BellOff, Reply, Star, type LucideIcon } from "lucide-react";
import Mark from "./constellation/Mark";
import ChatDialog from "./chat/ChatDialog";
import {
  LEVEL_LABEL,
  MUTE_OPTIONS,
  levelSummary,
  mutedNow,
  settingKey,
  useNotifyStore,
  type NotifyLevel,
  type NotifyScope,
} from "../notifications/levels";
import c from "./constellation/Constellation.module.css";
import s from "./chat/Chat.module.css";

interface Props {
  scope: NotifyScope;
  targetId: string;
  /** О чём настройка, в предложном падеже: «Звезде „…“», «чате с …». */
  place: string;
  /** Как в этой Звезде зовутся голосовые места: «Комнат» или «Планет». Только для Звезды. */
  rooms?: string;
  /** Что будет без своей настройки: для Спутника — «как в Звезде (…)», для остального — по умолчанию. */
  inherited: NotifyLevel;
  /** Подпись для «как уровнем выше»; нет — пункта нет (у чатов и Звёзд — это сам уровень по умолчанию). */
  inheritLabel?: string;
  onClose: () => void;
}

/** Три основных режима; остальные два — под «Настроить точнее». */
const MAIN: NotifyLevel[] = ["all", "mentions", "none"];
const EXACT: NotifyLevel[] = ["mentions_only", "replies"];
const ICON: Record<NotifyLevel, LucideIcon> = { all: Bell, mentions: Star, mentions_only: AtSign, replies: Reply, none: BellOff };

/** Уровень уведомлений и «выключить на время» для чата, Звезды или Спутника. */
export default function NotifyDialog({ scope, targetId, place, rooms, inherited, inheritLabel, onClose }: Props) {
  const setting = useNotifyStore((st) => st.settings[settingKey(scope, targetId)]);
  const save = useNotifyStore((st) => st.save);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const own = setting?.level ?? null;
  const muted = mutedNow(setting);

  const apply = async (body: { level: NotifyLevel | null; muted_until: string | null }, close = true) => {
    setBusy(true);
    setError(null);
    try {
      await save(scope, targetId, body);
      if (close) onClose();
    } catch {
      setError("Не удалось сохранить — попробуйте ещё раз");
    } finally {
      setBusy(false);
    }
  };

  const current = own ?? (inheritLabel ? null : inherited);
  const [exact, setExact] = useState(current !== null && EXACT.includes(current));
  const hints: Record<NotifyLevel, string> = {
    all: rooms ? `Каждое сообщение в Спутниках. В чатах ${rooms} — только упоминания и ответы вам` : "Каждое новое сообщение",
    mentions: "Когда вас упомянули, написали @все или ответили вам",
    none: "Без всплывашек и звука. Непрочитанные посмотрите, когда будет удобно",
    mentions_only: "Когда вас зовут по имени или пишут @все",
    replies: scope === "chat" ? "Когда отвечают на ваше сообщение" : "Когда отвечают на ваше сообщение или в вашей ветке",
  };
  const option = (level: NotifyLevel) => (
    <button
      key={level}
      type="button"
      className={current === level ? s.optionActive : s.option}
      disabled={busy}
      aria-pressed={current === level}
      onClick={() => void apply({ level, muted_until: setting?.muted_until ?? null })}
    >
      <span className={s.optionIcon} aria-hidden>
        <Mark icon={ICON[level]} size={18} />
      </span>
      <span className={s.optionText}>
        <span>{LEVEL_LABEL[level]}</span>
        <span className={s.optionHint}>{hints[level]}</span>
      </span>
      {current === level && <span className={s.optionHint}>сейчас</span>}
    </button>
  );

  return (
    <ChatDialog title="Как часто вас отвлекать?" onClose={onClose}>
      <p className={s.notifyLead}>Настройка для сообщений в {place}. Видите и меняете её только вы.</p>
      <div className={s.options}>
        {inheritLabel && (
          <button
            type="button"
            className={current === null ? s.optionActive : s.option}
            disabled={busy}
            onClick={() => void apply({ level: null, muted_until: setting?.muted_until ?? null })}
          >
            {inheritLabel}
            {current === null && <span className={s.optionHint}>сейчас</span>}
          </button>
        )}
        {MAIN.map(option)}
        {exact && EXACT.map(option)}
      </div>
      {!exact && (
        <button type="button" className={`${c.helpLink} ${s.exact}`} onClick={() => setExact(true)}>
          Настроить точнее: упоминания или ответы ⌄
        </button>
      )}
      <p className={c.hint} style={{ marginTop: 4 }}>
        {muted ? `${levelSummary(own ?? inherited, setting)}.` : "Нужна тишина на время?"}
      </p>
      <div className={c.row}>
        {muted ? (
          <button
            type="button"
            className={`${c.secondary} ${c.small}`}
            disabled={busy}
            onClick={() => void apply({ level: own, muted_until: null })}
          >
            <Mark icon={Bell} /> Включить сейчас
          </button>
        ) : (
          MUTE_OPTIONS.map((o) => (
            <button
              key={o.minutes}
              type="button"
              className={`${c.secondary} ${c.small}`}
              disabled={busy}
              onClick={() =>
                void apply({ level: own, muted_until: new Date(Date.now() + o.minutes * 60_000).toISOString() })
              }
            >
              {o.label}
            </button>
          ))
        )}
      </div>
      {scope === "star" && (
        <p className={c.hint}>
          Стук в дверь и приглашения от этого выбора не зависят. Для отдельного Спутника можно выбрать своё: колокольчик в
          его шапке.
        </p>
      )}
      {error && <div className={c.error}>{error}</div>}
    </ChatDialog>
  );
}
