import { useEffect, useRef, useState } from "react";
import type { TrustedAttempt, TrustedState } from "../../api/trustedPhones";
import { apiErrorText } from "../../utils/profile";
import { formatPhoneDisplay } from "../../utils/phone";
import { secondsUntil } from "../auth/loginCode";
import settings from "../SettingsView.module.css";
import s from "./TrustedCheck.module.css";

export const TRUSTED_CODE_LENGTH = 6;
const clock = (value: Date) => value.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });

/**
 * Подтверждение доверенного номера — при добавлении и при входе:
 * - bot: Quazar_Admin_bot прислал код владельцу доверенного номера, тот его диктует;
 * - telegram: код пришёл в Telegram доверенного номера;
 * - call: с доверенного номера (не со своего!) звонят на проверочный номер — жёлтая рамка.
 */
export default function TrustedCheck<R extends { state: TrustedState }>({ attempt, purpose, check, onVerified, onResend, onRestart }: {
  attempt: TrustedAttempt;
  /** add — подтверждаем новый доверенный номер, login — вход через него. */
  purpose: "add" | "login";
  check(token: string, code?: string): Promise<R>;
  onVerified(result: R): void | Promise<void>;
  onResend(): Promise<void>;
  onRestart(): void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [state, setState] = useState<TrustedState>("pending");
  const [copied, setCopied] = useState("");
  const [, tick] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(onVerified); done.current = onVerified;
  const checkRef = useRef(check); checkRef.current = check;
  const trusted = formatPhoneDisplay(attempt.phone);
  const waitResend = secondsUntil(attempt.resend_at);

  useEffect(() => { setCode(""); setError(""); setState("pending"); setCopied(""); }, [attempt.token]);
  useEffect(() => {
    if (!waitResend) return;
    const timer = setTimeout(() => tick(value => value + 1), 1000);
    return () => clearTimeout(timer);
  });
  // Звонок: ждём, пока провайдер увидит вызов с доверенного номера.
  useEffect(() => {
    if (attempt.method !== "call" || state !== "pending") return;
    let active = true, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await checkRef.current(attempt.token);
        if (!active) return;
        setError(""); setState(result.state);
        if (result.state === "verified") await done.current(result);
        else if (result.state === "pending") timer = setTimeout(poll, 4000);
      } catch (err) {
        if (!active) return;
        setError(apiErrorText(err, "Не удалось проверить звонок"));
        timer = setTimeout(poll, 8000);
      }
    };
    timer = setTimeout(poll, 4000);
    return () => { active = false; clearTimeout(timer); };
  }, [attempt.token, attempt.method, state]);

  const submit = async (value: string) => {
    if (value.length !== TRUSTED_CODE_LENGTH || busy) return;
    setBusy(true); setError("");
    try {
      const result = await check(attempt.token, value);
      setState(result.state);
      if (result.state === "verified") await done.current(result);
    } catch (err) {
      setError(apiErrorText(err, "Не удалось проверить код"));
      setCode("");
      requestAnimationFrame(() => input.current?.focus());
    } finally { setBusy(false); }
  };
  const resend = async () => {
    setBusy(true); setError("");
    try { await onResend(); } catch (err) { setError(apiErrorText(err, "Не удалось отправить код")); } finally { setBusy(false); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(attempt.call_phone ?? ""); setCopied("Номер скопирован"); }
    catch { setCopied("Не удалось скопировать. Продиктуйте номер."); }
  };

  if (state === "verified") return <p className={settings.statusOk} role="status">✓ Доверенный номер подтверждён</p>;
  if (state !== "pending") return <div className={s.root}>
    <p className={settings.hint}>{state === "expired" ? "Время проверки истекло." : "Номер не подтверждён."} Начните заново.</p>
    <button type="button" className={settings.secondary} onClick={onRestart}>Начать заново</button>
  </div>;

  if (attempt.method === "call") return <div className={s.root} role="group" aria-label="Звонок с доверенного номера">
    <div className={s.warning} role="note">
      <p className={s.warningTitle}>Звонить должен доверенный номер, а не ваш!</p>
      <p>Попросите владельца номера <b className={s.nowrap}>{trusted}</b> позвонить с него на проверочный номер:</p>
      <p className={s.callNumber}>{formatPhoneDisplay(attempt.call_phone ?? "")}</p>
      <p className={s.small}>Разговаривать и вводить код не нужно. С двумя SIM-картами — выбрать SIM с номером {trusted}.</p>
    </div>
    <button type="button" className={settings.secondary} onClick={() => void copy()}>Скопировать проверочный номер</button>
    {copied && <p className={settings.hint} role="status">{copied}</p>}
    <p className={settings.hint} role="status">Ждём звонка с {trusted}. После звонка всё продолжится само.</p>
    {error && <p className={settings.statusErr} role="alert">{error}</p>}
  </div>;

  const bot = attempt.method === "bot";
  const sentAt = new Date(Date.parse(attempt.resend_at) - 60_000);
  return <div className={s.root} role="group" aria-label="Код для доверенного номера">
    <div className={s.warning} role="note">
      <p className={s.warningTitle}>{purpose === "login" ? "Код для входа — у владельца доверенного номера" : "Код — у владельца доверенного номера"}</p>
      <dl className={s.facts}>
        <dt>Кому пришёл</dt>
        <dd>владельцу номера <b className={s.nowrap}>{trusted}</b>, {bot ? <>в Quazar, чат <b>Quazar_Admin_bot</b></> : "в Telegram"}</dd>
        <dt>Какой код</dt><dd>6 цифр</dd>
        <dt>Когда</dt><dd>отправлен в {clock(sentAt)}, действует до {clock(new Date(attempt.expires_at))}</dd>
        <dt>Зачем</dt>
        <dd>{purpose === "login" ? "подтвердить, что вы — хозяин аккаунта, и войти" : "подтвердить, что владелец номера согласен стать доверенным"}</dd>
        <dt>Куда передать</dt>
        <dd>владелец номера диктует код <b>вам</b> — лично или голосом, а вы вводите его в поле ниже</dd>
      </dl>
    </div>
    <input ref={input} className={s.code} value={code} aria-label="Код от владельца доверенного номера" autoFocus
      placeholder={"•".repeat(TRUSTED_CODE_LENGTH)} inputMode="numeric" autoComplete="one-time-code" maxLength={TRUSTED_CODE_LENGTH + 2}
      disabled={busy}
      onChange={event => {
        const value = event.target.value.replace(/\D/g, "").slice(0, TRUSTED_CODE_LENGTH);
        setCode(value); setError("");
        if (value.length === TRUSTED_CODE_LENGTH) void submit(value);
      }} />
    {error && <p className={settings.statusErr} role="alert">{error}</p>}
    <button type="button" className={s.resend} disabled={busy || waitResend > 0} onClick={() => void resend()}>
      {waitResend > 0 ? `Новый код — через ${waitResend} с` : "Отправить код ещё раз"}
    </button>
  </div>;
}
