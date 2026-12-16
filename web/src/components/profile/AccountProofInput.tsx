import { useEffect, useState } from "react";
import type { AccountProof } from "../../crypto/keys";
import { useAuthStore } from "../../store/auth";
import { reauthCode, startReauth, type ReauthPurpose } from "../../auth/reauth";
import PhoneVerification from "./PhoneVerification";
import { authApi } from "../../api/auth";
import { OAUTH_PROVIDERS, PROVIDER_TITLES, type OAuthProvider } from "../../auth/providers";

/**
 * Подтвердить важное действие: пароль аккаунта — или, если пароля нет (аккаунт через Яндекс или Б24),
 * кнопка «Подтвердить через Яндекс ID / Битрикс24» (тем входом, что привязан). Готовое подтверждение отдаёт через onChange (null — ещё нет).
 */
export default function AccountProofInput({
  purpose,
  onChange,
  disabled,
  inputClassName,
  buttonClassName,
  hintClassName,
  placeholder = "Пароль аккаунта",
}: {
  purpose: ReauthPurpose;
  onChange: (proof: AccountProof | null) => void;
  disabled?: boolean;
  inputClassName?: string;
  buttonClassName?: string;
  hintClassName?: string;
  placeholder?: string;
}) {
  const hasPassword = useAuthStore((st) => st.user?.has_password !== false);
  const user = useAuthStore(st => st.user);
  const phoneVerified = !!user?.phone_verified_at;
  const [phoneProof, setPhoneProof] = useState<string>();
  const [linked, setLinked] = useState<OAuthProvider[]>([]);
  useEffect(() => {
    void authApi.signInMethods()
      .then(methods => setLinked(OAUTH_PROVIDERS.filter(p => methods.identities.some(i => i.provider === p))))
      .catch(() => {});
  }, [phoneVerified]);
  const reauthButtons = (providers: OAuthProvider[]) => providers.map(provider =>
    <button key={provider} type="button" className={buttonClassName} disabled={disabled}
      onClick={() => void startReauth(purpose, provider).catch(() => setError(`Не получилось открыть ${PROVIDER_TITLES[provider]}`))}>
      Подтвердить через {PROVIDER_TITLES[provider]}</button>);
  const [password, setPassword] = useState("");
  const [code] = useState(reauthCode);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if ((phoneVerified || !hasPassword) && code) onChange({ reauthCode: code });
    else onChange(null);
    // onChange — новая функция на каждый рендер родителя; подтверждение отдаём один раз.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPassword, phoneVerified, code]);

  if (phoneVerified) return <>
    {code ? <p className={hintClassName}>✓ Подтверждено</p> : <>
      <PhoneVerification phone={user!.phone!} account="reauth" proof={phoneProof} onVerified={token => { setPhoneProof(token); onChange({phoneProof: token}); }} />
      {reauthButtons(linked)}
    </>}
    {error && <p className={hintClassName}>{error}</p>}
  </>;

  if (hasPassword) {
    return (
      <input
        className={inputClassName}
        type="password"
        placeholder={placeholder}
        value={password}
        onChange={(e) => {
          setPassword(e.target.value);
          onChange(e.target.value.length >= 8 ? { password: e.target.value } : null);
        }}
        disabled={disabled}
        autoComplete="current-password"
      />
    );
  }
  if (code) return <p className={hintClassName}>✓ Подтверждено</p>;
  return (
    <>
      {reauthButtons(linked.length ? linked : ["yandex"])}
      {error && <p className={hintClassName}>{error}</p>}
    </>
  );
}
