import axios from "axios";
import { useEffect, useState } from "react";
import { trustedPhonesApi, type TrustedAttempt, type TrustedMethod, type TrustedPhone } from "../../api/trustedPhones";
import { proofBody, type AccountProof } from "../../crypto/keys";
import { formatPhoneDisplay, formatPhoneInput, toE164 } from "../../utils/phone";
import AccountProofInput from "../profile/AccountProofInput";
import TrustedCheck from "../trusted/TrustedCheck";
import { apiErrorMessage } from "./useSettingsRun";
import s from "../SettingsView.module.css";
import t from "../trusted/TrustedCheck.module.css";

const dateTime = (value: string) => new Date(value).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const date = (value: string) => new Date(value).toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });

export const METHOD_LABELS: Record<TrustedMethod, string> = {
  bot: "Получить код в Quazar",
  call: "Позвонить с доверенного номера",
  telegram: "Получить код в Telegram",
};

/**
 * Доверенные номера: через них можно вернуть доступ к аккаунту на экране входа.
 * Номер в Quazar подтверждается кодом от Quazar_Admin_bot его владельцу, любой номер — звонком с него.
 */
export default function TrustedPhonesCard() {
  const [list, setList] = useState<TrustedPhone[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [phone, setPhone] = useState("+7");
  const [methods, setMethods] = useState<TrustedMethod[] | null>(null);
  const [method, setMethod] = useState<TrustedMethod | null>(null);
  const [attempt, setAttempt] = useState<TrustedAttempt | null>(null);
  const [needProof, setNeedProof] = useState(false);
  const [proof, setProof] = useState<AccountProof | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const e164 = toE164(phone);

  useEffect(() => {
    let active = true;
    void trustedPhonesApi.list().then(rows => active && setList(rows)).catch(() => active && setList([]));
    return () => { active = false; };
  }, []);

  const reset = () => { setAdding(false); setPhone("+7"); setMethods(null); setMethod(null); setAttempt(null); setNeedProof(false); setProof(null); setError(""); };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(""); setStatus("");
    try { await fn(); } catch (err) { setError(apiErrorMessage(err, "Не получилось")); } finally { setBusy(false); }
  };
  const lookUp = () => run(async () => {
    if (!e164) return;
    setMethods(await trustedPhonesApi.options(e164));
  });
  const start = (chosen: TrustedMethod) => run(async () => {
    if (!e164) return;
    setMethod(chosen);
    try {
      setAttempt(await trustedPhonesApi.start(e164, chosen, proof ? proofBody(proof) : undefined));
      setNeedProof(false); setProof(null);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 403) { setNeedProof(true); setProof(null); return; }
      throw err;
    }
  });
  const remove = (row: TrustedPhone) => run(async () => {
    await trustedPhonesApi.remove(row.id);
    setList(rows => rows?.filter(item => item.id !== row.id) ?? null);
    setStatus(`Номер ${formatPhoneDisplay(row.phone)} больше не доверенный`);
  });

  return (
    <section className={s.card} aria-label="Доверенные номера" data-settings-card="trusted-phones">
      <h3 className={s.sectionTitle}>Доверенные номера</h3>
      <p className={s.hint}>
        Если потеряете доступ к аккаунту, войдите через номер близкого человека или коллеги: «Вход → Войти через доверенный номер».
        Номер может быть любым, в том числе чужим аккаунтом Quazar. Связь односторонняя: для владельца номера ваш номер доверенным не становится.
        Новый номер начинает пускать в аккаунт через 24 часа — на случай, если его добавил не вы.
      </p>
      {list?.map(row => (
        <div key={row.id} className={s.selectRow}>
          <span>
            <b>{formatPhoneDisplay(row.phone)}</b>
            <span className={s.meta}>
              {" "}· добавлен {date(row.created_at)}
              {Date.parse(row.active_from) > Date.now() ? ` · для входа заработает ${dateTime(row.active_from)}` : ""}
              {row.last_used_at ? ` · вход ${date(row.last_used_at)}` : ""}
            </span>
          </span>
          <span className={s.rowBtns}>
            <button type="button" className={s.secondary} disabled={busy} onClick={() => void remove(row)}>Удалить</button>
          </span>
        </div>
      ))}
      {!adding ? (
        <div className={s.rowBtns}>
          <button type="button" className={s.secondary} disabled={busy || (list?.length ?? 0) >= 5}
            onClick={() => { reset(); setStatus(""); setAdding(true); }}>Добавить доверенный номер</button>
        </div>
      ) : attempt ? (
        <>
          <TrustedCheck attempt={attempt} purpose="add" check={trustedPhonesApi.check}
            onVerified={result => {
              const added = result.trusted_phone;
              if (added) setList(rows => [...(rows ?? []), added]);
              reset();
              setStatus(`Готово: ${formatPhoneDisplay(attempt.phone)} — доверенный номер. Для входа он заработает через 24 часа`);
            }}
            onResend={async () => { if (method) setAttempt(await trustedPhonesApi.start(attempt.phone, method)); }}
            onRestart={() => { setAttempt(null); setMethods(null); }} />
          <div className={s.rowBtns}><button type="button" className={s.secondary} onClick={reset}>Отмена</button></div>
        </>
      ) : (
        <>
          <input className={s.input} type="tel" inputMode="tel" aria-label="Доверенный номер" placeholder="+7 (999) 000-00-00"
            value={phone} disabled={busy} autoFocus
            onChange={event => { setPhone(formatPhoneInput(event.target.value)); setMethods(null); setError(""); }}
            onKeyDown={event => { if (event.key === "Enter" && !methods) { event.preventDefault(); void lookUp(); } }} />
          {needProof && <>
            <p className={s.hint}>Вы вошли давно — подтвердите, что это вы, и выберите способ ещё раз.</p>
            <AccountProofInput purpose="settings" onChange={setProof} disabled={busy}
              inputClassName={s.input} buttonClassName={s.secondary} hintClassName={s.hint} />
          </>}
          {methods ? (
            methods.length ? <>
              <p className={s.hint}>{methods.includes("bot")
                ? "Этот номер есть в Quazar: код придёт его владельцу. Или пусть он позвонит с этого номера."
                : "Этого номера нет в Quazar — подтвердите его звонком с этого номера."}</p>
              <div className={t.methods}>
                {methods.map((item, index) => (
                  <button key={item} type="button" className={index === 0 ? s.primary : s.secondary}
                    disabled={busy || (needProof && !proof)} onClick={() => void start(item)}>{METHOD_LABELS[item]}</button>
                ))}
              </div>
            </> : <p className={s.statusErr}>Подтвердить этот номер сейчас нечем. Попробуйте позже.</p>
          ) : (
            <div className={s.rowBtns}>
              <button type="button" className={s.primary} disabled={busy || !e164} onClick={() => void lookUp()}>Продолжить</button>
              <button type="button" className={s.secondary} disabled={busy} onClick={reset}>Отмена</button>
            </div>
          )}
        </>
      )}
      {status && <p className={s.statusOk} role="status">{status}</p>}
      {error && <p className={s.statusErr} role="alert">{error}</p>}
    </section>
  );
}
