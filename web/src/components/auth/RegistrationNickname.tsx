import { useId } from "react";
import { USERNAME_MAX } from "../../utils/profile";
import type { UsernameCheck } from "../profile/useUsernameCheck";
import s from "../../pages/AuthPage.module.css";

export default function RegistrationNickname({ value, onChange, check, autoFocus }: {
  value: string;
  onChange: (value: string) => void;
  check: UsernameCheck;
  autoFocus?: boolean;
}) {
  const id = useId();
  const status = check.state === "bad" ? check.message
    : check.state === "checking" ? "Проверяем никнейм…"
    : check.state === "ok" ? "Никнейм свободен"
    : check.state === "unavailable" ? "Не удалось проверить никнейм."
    : "";
  const statusStyle = check.state === "bad" || check.state === "unavailable" ? s.hintBad
    : check.state === "ok" ? s.hintOk : s.hint;

  return (
    <div className={s.field}>
      <label className={s.fieldLabel} htmlFor={id}>Никнейм — обязательно</label>
      <div className={s.nickField}>
        <span className={s.nickAt} aria-hidden="true">@</span>
        <input id={id} className={`${s.input} ${s.nickInput}`}
          value={value}
          onChange={event => onChange(event.target.value.replace(/\s/g, ""))}
          aria-describedby={`${id}-hint ${id}-status`}
          aria-invalid={check.state === "bad" || undefined}
          maxLength={USERNAME_MAX + 1} required autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus={autoFocus} />
      </div>
      <p className={s.fieldHint} id={`${id}-hint`}>Латиницей, например @anna_ivanova. По никнейму вас смогут найти и упомянуть.</p>
      <div id={`${id}-status`} role="status" className={`${statusStyle} ${s.fieldStatus}`}>{status}</div>
      {check.state === "unavailable" && <button type="button" className={s.skip} onClick={check.retry}>Повторить проверку</button>}
    </div>
  );
}
