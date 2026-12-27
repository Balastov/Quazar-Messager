import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { authApi } from "../api/auth";
import { phoneVerificationApi } from "../api/phoneVerification";
import { useAuthStore } from "../store/auth";
import { formatPhoneInput, toE164 } from "../utils/phone";
import { apiErrorText } from "../utils/profile";
import { useUsernameCheck } from "../components/profile/useUsernameCheck";
import PhoneVisibilityChoice from "../components/profile/PhoneVisibilityChoice";
import ForgotPasswordDialog from "../components/profile/ForgotPasswordDialog";
import PhoneVerification from "../components/profile/PhoneVerification";
import PhoneCountryHint from "../components/profile/PhoneCountryHint";
import s from "./AuthPage.module.css";
import { desktop } from "../platform/desktop";
import { startDesktopOAuthLogin } from "../auth/desktopYandex";
import type { OAuthProvider } from "../auth/providers";
import DesktopDownloadButton from "../components/DesktopDownloadButton";
import PhoneAppsButton from "../components/PhoneApps";
import DeviceReceiver from "../components/devices/DeviceReceiver";
import CodeLogin from "../components/auth/CodeLogin";
import TrustedLogin from "../components/auth/TrustedLogin";
import RegistrationNickname from "../components/auth/RegistrationNickname";
import { pathAfterLogin, pendingReturn } from "../auth/returnAfterLogin";
import QuazarMark from "../components/brand/QuazarMark";
import { noPasskeys, passkeyCancelled, passkeysSupported, signInWithPasskey } from "../auth/passkeys";
import { startDesktopPasskeyLogin } from "../auth/desktopPasskey";
import { installAccountSeed } from "../crypto/keys";
import { markFreshSignup } from "../auth/freshLogin";

export default function AuthPage() {
  const [screen, setScreen] = useState<"welcome" | "login" | "register" | "profile" | "device" | "trusted">("welcome");
  const [returnTo] = useState(pendingReturn);
  const [phone, setPhone] = useState("+7");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [legacy, setLegacy] = useState(false);
  const [passwordAllowed, setPasswordAllowed] = useState(false);
  const [proof, setProof] = useState<string>();
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [discoverable, setDiscoverable] = useState<boolean | null>(null);
  const [yandex, setYandex] = useState(false);
  const [bitrix24, setBitrix24] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [forgot, setForgot] = useState(false);
  const [round, setRound] = useState(0);
  const setToken = useAuthStore(st => st.setToken);
  const navigate = useNavigate();
  const check = useUsernameCheck(screen === "profile" ? username : "");
  const nicknameBlocker = check.state === "idle" ? "Введите никнейм."
    : check.state === "bad" ? "Исправьте никнейм по подсказке под полем."
    : check.state === "checking" ? "Дождитесь проверки никнейма."
    : check.state === "unavailable" ? "Повторите проверку никнейма."
    : "";
  const e164 = toE164(phone);
  useEffect(() => { void authApi.providers().then(p => { setYandex(p.yandex); setBitrix24(!!p.bitrix24); }).catch(() => {}); }, []);
  useEffect(() => {
    let active = true;
    setPasswordAllowed(false); setLegacy(false); setPassword("");
    if (!e164 || screen !== "login") return;
    const timer = setTimeout(() => {
      void authApi.phoneOptions(e164).then(result => { if (active) setPasswordAllowed(result.password_login_allowed); })
        .catch(() => { if (active) setError("Не удалось проверить способы входа. Повторите попытку."); });
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [e164, screen]);
  const go = (value: typeof screen) => { setError(""); setScreen(value); setLegacy(false); };
  const finish = async (token: string) => { await setToken(token); navigate(pathAfterLogin(), { replace: true }); };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError("");
    if (!e164 || busy || (screen === "profile" && check.state !== "ok")) return;
    setBusy(true);
    try {
      if (screen === "login" && legacy) await finish((await authApi.login(e164, password)).access_token);
      else if (screen === "profile") {
        if (!proof) { go("register"); return; }
        if (discoverable === null) { setError("Выберите, можно ли найти вас по номеру"); return; }
        const created = await authApi.register({ username: username.trim().replace(/^@/, ""), phone: e164,
          phone_discoverable: discoverable, phone_verification_token: proof, first_name: firstName, last_name: lastName, email });
        markFreshSignup();
        await finish(created.access_token);
      }
    } catch (err) {
      const text = apiErrorText(err); setError(text);
      if (screen === "login" && legacy && text.startsWith("Телефон подтверждён.")) {
        setLegacy(false); setPasswordAllowed(false); setPassword("");
      }
      if (/Подтвердите телефон/.test(text)) { setProof(undefined); setScreen("register"); }
    } finally { setBusy(false); }
  };
  const withPasskey = async () => {
    if (busy) return;
    setError(""); setBusy(true);
    try {
      if (desktop()) {
        // Приложение для компьютера: подтверждение в браузере, код вернётся ссылкой quazar-desktop://.
        await startDesktopPasskeyLogin();
        setError("Подтвердите вход в открывшемся браузере — приложение войдёт само.");
        return;
      }
      const result = await signInWithPasskey();
      // Ключ переписки из ключа доступа ставим до первой проверки ключей — переписка откроется сразу.
      await setToken(result.token, async (user) => {
        if (result.seed) await installAccountSeed(user.id, result.seed).catch(() => false);
      });
      navigate(pathAfterLogin(), { replace: true });
    } catch (err) {
      if (noPasskeys(err)) setError("На этом телефоне нет ключа доступа Quazar. Войдите по номеру, а потом добавьте ключ.");
      else if (!passkeyCancelled(err)) setError(apiErrorText(err));
    } finally { setBusy(false); }
  };
  const passkeyButton = (passkeysSupported() || !!desktop()) && <button type="button" className={s.ghost} disabled={busy} onClick={() => void withPasskey()}>
    Войти по Face ID или отпечатку</button>;
  const oauthLink = (provider: OAuthProvider, children: React.ReactNode) => <a className={s.yandex} href={authApi.oauthStartUrl(provider)}
    onClick={event => { if (desktop()) { event.preventDefault(); void startDesktopOAuthLogin(provider).catch(err => setError(apiErrorText(err))); } }}>
    {children}</a>;
  const yandexButton = (yandex || bitrix24) && <><div className={s.or}>или</div>
    {bitrix24 && oauthLink("bitrix24", <><span className={`${s.yandexMark} ${s.bitrixMark}`} aria-hidden>Б24</span>Войти через Битрикс24</>)}
    {yandex && oauthLink("yandex", <><span className={s.yandexMark} aria-hidden>Я</span>Войти с Яндекс ID</>)}</>;
  if (screen === "device") return <div className={s.root}><div className={s.card}><div className={s.formCard}>
    <button type="button" className={s.back} onClick={() => go("welcome")}>← Назад</button>
    <h2 className={s.formTitle}>Вход с другого устройства</h2>
    <DeviceReceiver onDone={() => navigate(pathAfterLogin(), { replace: true })} />
  </div></div></div>;
  if (screen === "trusted") return <div className={s.root}><div className={s.card}><div className={s.formCard}>
    <button type="button" className={s.back} onClick={() => go("login")}>← Назад</button>
    <h2 className={s.formTitle}>Вход через доверенный номер</h2>
    <p className={s.lead}>Нет доступа к своему телефону? Войдите с помощью человека, чей номер вы указали доверенным в настройках.</p>
    <TrustedLogin initialPhone={phone} onToken={finish} />
  </div></div></div>;
  if (screen === "welcome") return <div className={s.root}><div className={s.card}>
    <QuazarMark className={s.logoMark} />
    <h1 className={s.brandName}>Quazar</h1><p className={s.tagline}>Общение. Звонки. Люди.<br />В одном пространстве.</p>
    {returnTo && <p className={s.lead}>Войдите в Quazar — потом вернём вас в {returnTo.name}.</p>}
    <div className={s.actions}><button type="button" className={s.primary} onClick={() => go("login")}>Войти</button>
      {passkeyButton}
      <button type="button" className={s.ghost} onClick={() => go("device")}>Войти по QR-коду</button>
      <button type="button" className={s.ghost} onClick={() => go("register")}>Создать аккаунт</button>{yandexButton}<DesktopDownloadButton /><PhoneAppsButton className={s.ghost} /></div>
    {error && <p className={s.error} role="alert">{error}</p>}
  </div></div>;
  return <div className={s.root}><div className={s.card}><div className={s.formCard}>
    <button type="button" className={s.back} onClick={() => go(screen === "profile" ? "register" : "welcome")}>← Назад</button>
    {(screen === "register" || screen === "profile") && <p className={s.hint}>Шаг {screen === "register" ? 1 : 2} из 2</p>}
    <h2 className={s.formTitle}>{screen === "login" ? "Вход" : screen === "profile" ? "Настройте профиль" : "Регистрация"}</h2>
    {screen === "login" && !legacy && <p className={s.lead}>Введите номер телефона и войдите звонком или кодом из Telegram. Уже вошли в Quazar на другом устройстве — получите туда код.</p>}
    {screen === "login" && !legacy && passkeyButton}
    {screen === "login" && !legacy && <button type="button" className={s.ghost} onClick={() => go("device")}>Войти по QR-коду</button>}
    {screen === "login" && !legacy && <button type="button" className={s.ghost} onClick={() => go("trusted")}>Войти через доверенный номер</button>}
    {screen === "register" && <p className={s.lead}>Сначала подтвердите телефон.</p>}
    <form className={s.form} onSubmit={event => void submit(event)}>
      {screen === "profile" ? <>
        <p className={s.hint}>✓ Телефон {phone} подтверждён</p>
        <RegistrationNickname value={username} onChange={setUsername} check={check} />
        <fieldset className={s.optionalFields}>
          <legend className={s.fieldLabel}>Необязательные поля</legend>
          <div className={s.pair}>
            <label className={s.field}>Имя
              <input className={s.input} value={firstName} onChange={event => setFirstName(event.target.value)} maxLength={64} autoComplete="given-name" />
            </label>
            <label className={s.field}>Фамилия
              <input className={s.input} value={lastName} onChange={event => setLastName(event.target.value)} maxLength={64} autoComplete="family-name" />
            </label>
          </div>
          <label className={s.field}>Почта
            <input className={s.input} type="email" value={email} onChange={event => setEmail(event.target.value)} maxLength={254} autoComplete="email" />
          </label>
        </fieldset>
        <PhoneVisibilityChoice value={discoverable} onChange={setDiscoverable} disabled={busy} showSettingsHint />
        <p id="registration-next-action" className={s.nextAction} aria-live="polite">
          {!busy && [nicknameBlocker, discoverable === null && "Выберите, можно ли найти вас по номеру."].filter(Boolean).join(" ")}
        </p>
        <button className={s.submit} type="submit" aria-describedby="registration-next-action" disabled={busy || check.state !== "ok" || discoverable === null}>{busy ? "Создаём аккаунт…" : "Создать аккаунт"}</button>
      </> : <>
        <input className={s.input} type="tel" inputMode="tel" aria-label="Номер телефона" placeholder="+7 (999) 000-00-00" value={phone}
          onChange={event => { setPhone(formatPhoneInput(event.target.value)); setProof(undefined); setError(""); }} required autoComplete="tel" />
        <PhoneCountryHint phone={phone} className={s.hint} />
        {screen === "login" && legacy ? <>
          <input className={s.input} type="password" placeholder="Пароль" value={password} onChange={event => setPassword(event.target.value)} required autoComplete="current-password" />
          <button className={s.submit} type="submit" disabled={busy || !e164 || !password}>Войти</button>
          <button type="button" className={s.skip} onClick={() => setForgot(true)}>Забыл пароль</button>
          <button type="button" className={s.skip} onClick={() => setLegacy(false)}>Вернуться ко входу звонком</button>
        </> : <>
          <PhoneVerification centered key={`${screen}:${e164}:${round}`} phone={e164 ?? ""} account={screen === "login" ? "login" : false}
            disabled={!e164 || busy}
            proof={screen === "register" ? proof : undefined} buttonLabel={screen === "login" ? "Войти звонком" : "Подтвердить телефон звонком"}
            onVerified={token => {
              if (screen === "register") { setProof(token); go("profile"); }
              else {
                setBusy(true);
                void phoneVerificationApi.completeLogin(token).then(result => finish(result.access_token)).catch(err => {
                  setError(apiErrorText(err));
                  sessionStorage.removeItem(`quazar-phone-check:login:${e164}`); setRound(value => value + 1);
                }).finally(() => setBusy(false));
              }
            }} />
          {screen === "login" && <CodeLogin key={e164 ?? ""} phone={e164} disabled={busy} onToken={finish} />}
          {!e164 && <p className={s.hint}>Введите номер полностью, чтобы продолжить.</p>}
          {screen === "register" && proof && <button className={s.submit} type="button" onClick={() => go("profile")}>Продолжить</button>}
          {screen === "login" && passwordAllowed && <button type="button" className={s.skip} onClick={() => setLegacy(true)}>Войти паролем — старый аккаунт</button>}
        </>}
      </>}
      {error && <p className={s.error} role="alert">{error}</p>}
    </form>{yandexButton}
    {forgot && <ForgotPasswordDialog initialLogin={e164 ?? ""} onClose={() => setForgot(false)} />}
  </div></div></div>;
}
