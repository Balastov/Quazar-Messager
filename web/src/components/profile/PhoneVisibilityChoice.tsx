import { useId } from "react";
import { EyeOff, Phone } from "lucide-react";
import s from "./PhoneVisibilityChoice.module.css";

export const PHONE_VISIBILITY_QUESTION = "Разрешить искать меня в Quazar по моему номеру?";

const OPTIONS = [
  {
    value: true,
    label: "Да",
    Icon: Phone,
    hint: "вас можно найти по номеру, и другие пользователи увидят его в вашем профиле.",
  },
  {
    value: false,
    label: "Нет",
    Icon: EyeOff,
    hint: "по номеру вас не найдут, и в вашем профиле он будет скрыт.",
  },
] as const;

interface Props {
  /** null — ещё не выбрано: значения по умолчанию нет, выбор обязателен. */
  value: boolean | null;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  /** Вопрос над переключателем (в окне он уже в заголовке). */
  showQuestion?: boolean;
  showSettingsHint?: boolean;
}

/** «Да / Нет» с бегунком и расшифровкой вариантов. */
export default function PhoneVisibilityChoice({ value, onChange, disabled, showQuestion = true, showSettingsHint = false }: Props) {
  const questionId = useId();
  const settingsHintId = `${questionId}-settings`;

  const onKey = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") onChange(true);
    else if (e.key === "ArrowRight" || e.key === "ArrowDown") onChange(false);
    else return;
    e.preventDefault();
  };

  return (
    <div className={s.root}>
      {showQuestion && (
        <div id={questionId} className={s.question}>
          {PHONE_VISIBILITY_QUESTION}
        </div>
      )}
      <div
        role="radiogroup"
        aria-labelledby={showQuestion ? questionId : undefined}
        aria-label={showQuestion ? undefined : PHONE_VISIBILITY_QUESTION}
        aria-describedby={showSettingsHint ? settingsHintId : undefined}
        className={s.track}
        data-value={value === null ? "none" : value ? "yes" : "no"}
        data-disabled={disabled || undefined}
        onKeyDown={onKey}
      >
        <span className={s.thumb} aria-hidden />
        {OPTIONS.map(({ value: v, label, Icon }) => {
          const checked = value === v;
          return (
            <button
              key={label}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-describedby={`${questionId}-${v}`}
              // Пока не выбрано — в группу попадаем на «Да», дальше стрелками.
              tabIndex={checked || (value === null && v) ? 0 : -1}
              className={s.option}
              disabled={disabled}
              onClick={() => onChange(v)}
            >
              <Icon size={16} strokeWidth={2.2} aria-hidden />
              {label}
            </button>
          );
        })}
      </div>
      <ul className={s.legend}>
        {OPTIONS.map(({ value: v, label, hint }) => (
          <li key={label} className={s.legendItem} data-state={value === null ? "none" : value === v ? "on" : "off"}>
            <b>{label}</b> — <span id={`${questionId}-${v}`}>{hint}</span>
          </li>
        ))}
      </ul>
      {showSettingsHint && <p id={settingsHintId} className={s.settingsHint}>Выбор можно изменить в разделе «Настройки → Конфиденциальность».</p>}
    </div>
  );
}
