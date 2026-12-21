import { useState } from "react";
import { trustedLoginApi, type TrustedAttempt, type TrustedMethod } from "../../api/trustedPhones";
import { formatPhoneInput, toE164 } from "../../utils/phone";
import { apiErrorText } from "../../utils/profile";
import TrustedCheck from "../trusted/TrustedCheck";
import { METHOD_LABELS } from "../settings/TrustedPhonesCard";
import page from "../../pages/AuthPage.module.css";
import t from "../trusted/TrustedCheck.module.css";

/**
 * Вход через доверенный номер: свой номер аккаунта + номер человека, которого вы указали доверенным.
 * Номер в Quazar — код от Quazar_Admin_bot его владельцу; иначе звонок с доверенного номера.
 */
export default function TrustedLogin({ initialPhone, onToken }: { initialPhone: string; onToken(token: string): Promise<void> }) {
  const [phone, setPhone] = useState(initialPhone || "+7");
  const [trusted, setTrusted] = useState("+7");
  const [methods, setMethods] = useState<TrustedMethod[] | null>(null);
  const [method, setMethod] = useState<TrustedMethod | null>(null);
  const [attempt, setAttempt] = useState<TrustedAttempt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const account = toE164(phone), helper = toE164(trusted);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await fn(); } catch (err) { setError(apiErrorText(err, "Не получилось")); } finally { setBusy(false); }
  };
  const lookUp = (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!account || !helper || busy) return;
    void run(async () => setMethods(await trustedLoginApi.options(account, helper)));
  };
  const start = (chosen: TrustedMethod) => run(async () => {
    if (!account || !helper) return;
    setMethod(chosen);
    setAttempt(await trustedLoginApi.start(account, helper, chosen));
  });
  const edit = () => { setMethods(null); setAttempt(null); setError(""); };

  if (attempt) return <div className={t.root}>
    <TrustedCheck attempt={attempt} purpose="login" check={trustedLoginApi.check}
      onVerified={async result => { if (result.access_token) await onToken(result.access_token); }}
      onResend={async () => { if (method && account && helper) setAttempt(await trustedLoginApi.start(account, helper, method)); }}
      onRestart={edit} />
    <button type="button" className={page.skip} onClick={edit}>Изменить номера</button>
    {error && <p className={page.error} role="alert">{error}</p>}
  </div>;

  return <form className={page.form} onSubmit={lookUp}>
    <label className={page.field}>Ваш номер — от аккаунта, в который входите
      <input className={page.input} type="tel" inputMode="tel" placeholder="+7 (999) 000-00-00" value={phone} autoComplete="tel"
        onChange={event => { setPhone(formatPhoneInput(event.target.value)); edit(); }} />
    </label>
    <label className={page.field}>Доверенный номер — который вы указали в настройках
      <input className={page.input} type="tel" inputMode="tel" placeholder="+7 (999) 000-00-00" value={trusted} autoComplete="off"
        onChange={event => { setTrusted(formatPhoneInput(event.target.value)); edit(); }} />
    </label>
    {methods ? (methods.length ? <>
      <p className={page.hint}>{methods.includes("bot")
        ? "Владелец доверенного номера получит код в Quazar. Или пусть он позвонит со своего номера."
        : "Владелец доверенного номера должен позвонить со своего номера на проверочный."}</p>
      {methods.map((item, index) => <button key={item} type="button" className={index === 0 ? page.submit : page.ghost}
        disabled={busy} onClick={() => void start(item)}>{METHOD_LABELS[item]}</button>)}
    </> : <p className={page.error}>Подтвердить этот номер сейчас нечем. Попробуйте позже.</p>)
      : <button className={page.submit} type="submit" disabled={busy || !account || !helper}>{busy ? "Проверяем…" : "Продолжить"}</button>}
    {error && <p className={page.error} role="alert">{error}</p>}
  </form>;
}
