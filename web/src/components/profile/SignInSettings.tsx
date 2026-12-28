import { useCallback, useEffect, useState } from "react";
import { authApi, type SignInMethods } from "../../api/auth";
import { OAUTH_PROVIDERS, PROVIDER_TITLES, type OAuthProvider } from "../../auth/providers";
import { apiErrorText } from "../../utils/profile";
import { clearReauth, reauthCode, startReauth } from "../../auth/reauth";
import { openYandex } from "../../auth/desktopYandex";
import { newPasswordProblem } from "../../auth/password";
import { useAuthStore } from "../../store/auth";
import { usePhoneMethod } from "../../auth/phoneMethod";
import AccountProofInput from "./AccountProofInput";
import type { AccountProof } from "../../crypto/keys";
import s from "../SettingsView.module.css";

/** «Вход в аккаунт»: пароль (задать или сменить), Яндекс ID и Битрикс24 (привязать или отвязать). */
export default function SignInSettings() {
  const phoneVerified = useAuthStore(st => !!st.user?.phone_verified_at);
  const [methods, setMethods] = useState<SignInMethods | null>(null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Вернулись после подтверждения через Яндекс — сразу форма пароля.
  const [reauth] = useState(reauthCode);
  const reload = useCallback(() => authApi.signInMethods().then(setMethods), []);
  useEffect(() => {
    void reload().catch(() => {});
    if (reauth) setEditing(true);
  }, [reload, reauth, phoneVerified]);

  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await fn();
      await reload().catch(() => {});
      if (done) setStatus(done);
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (!methods) return null;
  if (phoneVerified || methods.phone_verified_at) return <VerifiedSignIn methods={methods} reload={reload} />;
  const external = OAUTH_PROVIDERS.filter(p => methods.providers[p] || methods.identities.some(i => i.provider === p));
  const reauthWith = OAUTH_PROVIDERS.find(p => methods.identities.some(i => i.provider === p)) ?? "yandex";

  return (
    <>
      <h3 className={s.sectionTitle}>Вход в аккаунт</h3>
      <p className={s.hint}>
        Пароль: {methods.has_password ? "задан" : "не задан — задайте, чтобы входить и по номеру с паролем"}
      </p>
      {editing ? (
        <form
          className={s.rowBtns}
          onSubmit={(e) => {
            e.preventDefault();
            const problem = newPasswordProblem(next, confirmation);
            if (problem) { setError(problem); return; }
            void run(async () => {
              const response = await authApi.setPassword(
                next,
                { ...(methods.has_password ? { currentPassword: current } : { reauthCode: reauth ?? undefined }),
                  confirmPassword: confirmation }
              );
              if (response?.access_token) await useAuthStore.getState().refreshSession(response.access_token);
              setMethods((value) => value ? { ...value, has_password: true } : value);
              clearReauth();
              setEditing(false);
              setCurrent("");
              setNext("");
              setConfirmation("");
            }, "Пароль изменён");
          }}
        >
          {methods.has_password && (
            <input
              className={s.input}
              type="password"
              placeholder="Текущий пароль"
              aria-label="Старый пароль"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              autoComplete="current-password"
              required
              disabled={busy}
            />
          )}
          <input
            className={s.input}
            type="password"
            placeholder="Новый пароль, от 8 символов"
            aria-label="Новый пароль"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            autoComplete="new-password"
            required
            disabled={busy}
            maxLength={72}
          />
          <input className={s.input} type="password" placeholder="Повторите новый пароль" aria-label="Повторите новый пароль"
            value={confirmation} onChange={(e) => setConfirmation(e.target.value)} autoComplete="new-password"
            required disabled={busy} maxLength={72} />
          {confirmation && next !== confirmation && <p className={s.statusErr} role="alert">Новые пароли не совпадают</p>}
          <button type="submit" className={s.primary} disabled={busy || !!newPasswordProblem(next, confirmation) || (methods.has_password && !current)}>
            Изменить пароль
          </button>
          <button type="button" className={s.secondary} disabled={busy} onClick={() => { setEditing(false); setCurrent(""); setNext(""); setConfirmation(""); }}>
            Отмена
          </button>
        </form>
      ) : (
        <div className={s.rowBtns}>
          <button
            type="button"
            className={s.secondary}
            disabled={busy}
            onClick={() =>
              methods.has_password || reauth
                ? setEditing(true)
                : // Без пароля — сначала подтвердить себя через Яндекс: одной сессии мало.
                  void run(() => startReauth("settings", reauthWith))
            }
          >
            {methods.has_password ? "Изменить пароль" : "Задать пароль"}
          </button>
        </div>
      )}
      {external.map(p => <p key={p} className={s.hint}>{PROVIDER_TITLES[p]}: {methods.identities.some(i => i.provider === p) ? "привязан" : "не привязан"}. Подтвердите телефон, чтобы управлять привязкой.</p>)}
      {status && <p className={s.hint}>✓ {status}</p>}
      {error && <p className={s.hint} role="alert" style={{ color: "var(--qz-danger)" }}>{error}</p>}
    </>
  );
}

function VerifiedSignIn({ methods, reload }: { methods: SignInMethods; reload: () => Promise<unknown> }) {
  const byTelegram = usePhoneMethod(useAuthStore(st => st.user?.phone ?? "")) === "telegram";
  const linkedTitles = OAUTH_PROVIDERS.filter(p => methods.identities.some(i => i.provider === p)).map(p => PROVIDER_TITLES[p]);
  const shown = OAUTH_PROVIDERS.filter(p => methods.providers[p] || methods.identities.some(i => i.provider === p));
  return <>
    <h3 className={s.sectionTitle}>Вход в аккаунт</h3>
    <p className={s.hint}>Телефон подтверждён. Входите {byTelegram ? "кодом из Telegram" : "звонком"}{linkedTitles.length ? ` или через ${linkedTitles.join(" или ")}` : ""}.</p>
    {shown.map(provider => <ProviderLink key={provider} provider={provider} methods={methods} reload={reload} />)}
  </>;
}

/** Привязать или отвязать один внешний вход — после свежего подтверждения (звонок или другой вход). */
function ProviderLink({ provider, methods, reload }: { provider: OAuthProvider; methods: SignInMethods; reload: () => Promise<unknown> }) {
  const [action, setAction] = useState<"link" | "unlink" | null>(null);
  const [proof, setProof] = useState<AccountProof | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const linked = methods.identities.find(identity => identity.provider === provider);
  const title = PROVIDER_TITLES[provider];
  const run = async () => {
    if (!proof || !action) return;
    setBusy(true); setError(null);
    const body = "phoneProof" in proof ? {phone_proof: proof.phoneProof} : "reauthCode" in proof ? {reauth_code: proof.reauthCode} : {password: proof.password};
    try {
      if (action === "link") await openYandex((await authApi.oauthLink(provider, body)).url);
      else { await authApi.unlink(provider, body); await reload(); setAction(null); setProof(null); }
      clearReauth();
    } catch (err) { setError(apiErrorText(err)); }
    finally { setBusy(false); }
  };
  const label = linked?.login || linked?.email;
  return <>
    <div className={s.selectRow}>
    <p className={s.hint}>{title}: {linked ? `привязан${label ? ` (${label})` : ""}` : "не привязан"}</p>
    {!action && <button type="button" className={s.secondary} aria-label={linked ? `Отвязать ${title}` : `Привязать ${title}`} onClick={() => { setAction(linked ? "unlink" : "link"); setProof(null); }}>{linked ? "Отвязать" : "Привязать"}</button>}
    </div>
    {action && <div className={s.rowBtns}>
      <AccountProofInput purpose="settings" onChange={setProof} disabled={busy} inputClassName={s.input} buttonClassName={s.secondary} hintClassName={s.hint} />
      <button type="button" className={s.primary} disabled={busy || !proof} onClick={() => void run()}>{action === "link" ? `Привязать ${title}` : `Отвязать ${title}`}</button>
      <button type="button" className={s.secondary} disabled={busy} onClick={() => { setAction(null); setProof(null); }}>Отмена</button>
    </div>}
    {error && <p className={s.statusErr} role="alert">{error}</p>}
  </>;
}
