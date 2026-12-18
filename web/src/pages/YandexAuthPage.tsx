import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { authApi, type YandexProfile } from "../api/auth";
import { PROVIDER_TITLES, type OAuthProvider } from "../auth/providers";
import { useAuthStore } from "../store/auth";
import { useUiStore } from "../store/ui";
import { saveReauthCode } from "../auth/reauth";
import { formatPhoneInput, isCompletePhone, toE164 } from "../utils/phone";
import { apiErrorText } from "../utils/profile";
import RegistrationNickname from "../components/auth/RegistrationNickname";
import { useUsernameCheck } from "../components/profile/useUsernameCheck";
import PhoneVisibilityChoice from "../components/profile/PhoneVisibilityChoice";
import PhoneVerification from "../components/profile/PhoneVerification";
import PhoneCountryHint from "../components/profile/PhoneCountryHint";
import s from "./AuthPage.module.css";
import { forgetDesktopYandex } from "../auth/desktopYandex";
import { pathAfterLogin } from "../auth/returnAfterLogin";
import { markFreshSignup } from "../auth/freshLogin";


/** Тексты возврата для каждого провайдера: в родительном/винительном падеже где нужно. */
const TEXTS: Record<OAuthProvider, { errors: Record<string, string>; linked: Record<string, string> }> = {
  yandex: {
    errors: {
      mismatch: "Подтвердить можно только тем Яндекс ID, что привязан к аккаунту.",
      denied: "Вход через Яндекс отменён.",
      expired: "Время входа истекло — попробуйте ещё раз.",
      yandex: "Яндекс не ответил — попробуйте ещё раз через минуту.",
    },
    linked: {
      unavailable: "Привязка недоступна. Войдите в аккаунт и подтвердите телефон.",
      ok: "Яндекс ID привязан — теперь можно входить через него.",
      taken: "Этот Яндекс ID уже привязан к другому аккаунту Quazar.",
      other: "К аккаунту уже привязан другой Яндекс ID — сначала отвяжите его в настройках.",
    },
  },
  bitrix24: {
    errors: {
      mismatch: "Подтвердить можно только той учётной записью Битрикс24, что привязана к аккаунту.",
      denied: "Вход через Битрикс24 отменён.",
      expired: "Время входа истекло — попробуйте ещё раз.",
      bitrix24: "Битрикс24 не ответил — попробуйте ещё раз через минуту.",
      not_employee: "Через Битрикс24 входят только сотрудники компании. Если вы сотрудник, попросите администратора портала проверить вашу учётную запись.",
    },
    linked: {
      unavailable: "Привязка недоступна. Войдите в аккаунт и подтвердите телефон.",
      ok: "Битрикс24 привязан — теперь можно входить через него.",
      taken: "Эта учётная запись Битрикс24 уже привязана к другому аккаунту Quazar.",
      other: "К аккаунту уже привязана другая учётная запись Битрикс24 — сначала отвяжите её в настройках.",
    },
  },
};

/** Параметры после «#» — их кладёт сервер, возвращая человека из Яндекса. */
function readFragment(): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(window.location.hash.slice(1)));
}

// Код одноразовый: StrictMode в разработке вызывает эффект дважды — меняем его один раз.
let exchanged: string | null = null;

/** Возврат из Яндекса или Битрикс24: вход, шаг «Почти готово» для новичка, итог привязки или ошибка. */
export default function YandexAuthPage({ provider = "yandex" }: { provider?: OAuthProvider }) {
  const { errors: ERRORS, linked: LINKED } = TEXTS[provider];
  const title = PROVIDER_TITLES[provider];
  const navigate = useNavigate();
  const token = useAuthStore((st) => st.token);
  const setToken = useAuthStore((st) => st.setToken);
  const [fragment] = useState(readFragment);
  const [profile, setProfile] = useState<YandexProfile | null>(null);
  const [error, setError] = useState<string | null>(fragment.error ? ERRORS[fragment.error] ?? ERRORS.expired : null);
  const started = useRef(false);

  useEffect(() => {
    // Код в адресной строке не нужен — убираем, чтобы не попал в историю и закладки.
    window.history.replaceState(null, "", window.location.pathname);
    const code = fragment.code;
    if (!code || started.current || exchanged === code) return;
    started.current = true;
    exchanged = code;
    authApi
      .oauthExchange(provider, code)
      .then(async (res) => {
        if (res.status === "login") {
          forgetDesktopYandex();
          await setToken(res.access_token);
          navigate(pathAfterLogin(), { replace: true });
        } else {
          setProfile(res.profile);
        }
      })
      .catch((err) => setError(apiErrorText(err)));
  }, [fragment.code, navigate, provider, setToken]);

  if (fragment.reauth) {
    const purpose = saveReauthCode(fragment.reauth);
    return (
      <Shell title="Подтверждено">
        <p className={s.lead}>Это вы — вернитесь и завершите то, что начали. Подтверждение действует 5 минут.</p>
        <button
          type="button"
          className={s.submit}
          onClick={() => {
            if (purpose === "settings") useUiStore.getState().setTab("settings");
            navigate("/", { replace: true });
          }}
        >
          Продолжить
        </button>
      </Shell>
    );
  }

  if (fragment.linked) {
    return (
      <Shell title={title}>
        <p className={s.lead}>{LINKED[fragment.linked] ?? LINKED.taken}</p>
        <button type="button" className={s.submit} onClick={() => navigate("/", { replace: true })}>
          {token ? "Продолжить" : "Ко входу"}
        </button>
      </Shell>
    );
  }

  if (error) {
    return (
      <Shell title="Не получилось войти">
        <p className={s.lead}>{error}</p>
        <button type="button" className={s.submit} onClick={() => navigate("/auth", { replace: true })}>
          Ко входу
        </button>
      </Shell>
    );
  }

  if (!profile) {
    return (
      <Shell title="Входим…">
        <p className={s.lead}>Получаем данные из {provider === "yandex" ? "Яндекса" : "Битрикс24"}.</p>
      </Shell>
    );
  }

  return <AlmostDone provider={provider} code={fragment.code!} profile={profile} />;
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className={s.root}>
      <div className={s.card}>
        <div className={s.formCard}>
          <h2 className={s.formTitle}>{title}</h2>
          {children}
        </div>
      </div>
    </div>
  );
}

/** Новичок: ник и телефон (обязательны в Quazar), остальное подставлено от провайдера. */
function AlmostDone({ provider, code, profile }: { provider: OAuthProvider; code: string; profile: YandexProfile }) {
  const title = PROVIDER_TITLES[provider];
  const navigate = useNavigate();
  const setToken = useAuthStore((st) => st.setToken);
  const [username, setUsername] = useState(profile.username ?? "");
  const [phone, setPhone] = useState(profile.phone ? formatPhoneInput(profile.phone) : "+7");
  const [firstName, setFirstName] = useState(profile.first_name ?? "");
  const [lastName, setLastName] = useState(profile.last_name ?? "");
  const [phoneDiscoverable, setPhoneDiscoverable] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [phoneProof, setPhoneProof] = useState<string>();
  const usernameCheck = useUsernameCheck(username);
  // Номер из Яндекс ID уже подтверждён Яндексом: оставили его — звонок не нужен.
  const yandexPhone = profile.phone_confirmed && profile.phone ? toE164(formatPhoneInput(profile.phone)) : null;
  const phoneOk = !!phoneProof || (!!yandexPhone && toE164(phone) === yandexPhone);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!isCompletePhone(phone)) return setError("Введите номер полностью: +7 (999) 000-00-00 или с кодом другой страны");
    if (phoneDiscoverable === null) return setError("Выберите, можно ли найти вас по номеру");
    if (!phoneOk) return setError("Подтвердите телефон");
    if (loading || usernameCheck.state !== "ok") return;
    setLoading(true);
    try {
      const data = await authApi.oauthComplete(provider, {
        code,
        username: username.trim().replace(/^@/, ""),
        phone: toE164(phone)!,
        phone_discoverable: phoneDiscoverable,
        phone_verification_token: phoneProof,
        first_name: firstName.trim() || null,
        last_name: lastName.trim() || null,
      });
      markFreshSignup();
      await setToken(data.access_token);
      forgetDesktopYandex();
      navigate(pathAfterLogin(), { replace: true });
    } catch (err) {
      const text = apiErrorText(err); setError(text);
      if (/Подтвердите телефон/.test(text)) setPhoneProof(undefined);
    } finally {
      setLoading(false);
    }
  };

  if (!phoneOk) return <Shell title="Подтвердите телефон">
    <p className={s.lead}>Вы вошли через {title}. Подтвердите телефон, чтобы создать аккаунт Quazar без пароля.</p>
    {profile.phone_taken && <p className={s.hint}>Номер из вашего профиля {title} уже есть в Quazar. Если это ваш аккаунт, войдите в него
      по телефону и привяжите {title} в настройках.</p>}
    <input className={s.input} type="tel" inputMode="tel" value={phone} onChange={e => setPhone(formatPhoneInput(e.target.value))}
      placeholder="+7 (999) 000-00-00" autoComplete="tel" />
    <PhoneCountryHint phone={phone} className={s.hint} />
    {isCompletePhone(phone) && <PhoneVerification centered phone={toE164(phone)!} onVerified={setPhoneProof} />}
    {error && <p className={s.error}>{error}</p>}
    {!profile.phone_taken && <p className={s.hint}>Уже есть аккаунт? Войдите в него и привяжите {title} в настройках.</p>}
  </Shell>;
  return (
    <Shell title="Настройте профиль">
      {profile.email && <p className={s.lead}>К аккаунту Quazar привяжется почта {profile.email} из {title}.</p>}
      <form className={s.form} onSubmit={(e) => void submit(e)}>
        <RegistrationNickname value={username} onChange={setUsername} check={usernameCheck} autoFocus={!profile.username} />
        <input
          className={s.input}
          type="tel"
          inputMode="tel"
          placeholder="+7 (999) 000-00-00"
          value={phone}
          onChange={(e) => { setPhone(formatPhoneInput(e.target.value)); setPhoneProof(undefined); }}
          required
          autoComplete="tel"
        />
        {yandexPhone && toE164(phone) === yandexPhone && !phoneProof && <p className={s.hint}>✓ Номер подтверждён в Яндекс ID</p>}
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
        </fieldset>
        <div className={s.choice}>
          <PhoneVisibilityChoice value={phoneDiscoverable} onChange={setPhoneDiscoverable} showSettingsHint />
        </div>
        {error && <p className={s.error}>{error}</p>}
        {phoneDiscoverable === null && <p className={s.nextAction}>Выберите, можно ли найти вас по номеру.</p>}
        <button
          className={s.submit}
          type="submit"
          disabled={loading || usernameCheck.state !== "ok" || !isCompletePhone(phone) || phoneDiscoverable === null || !phoneOk}
        >
          {loading ? "..." : "Готово"}
        </button>
        <p className={s.hint}>Уже есть аккаунт Quazar? Войдите в него и привяжите {title} в настройках.</p>
      </form>
    </Shell>
  );
}
