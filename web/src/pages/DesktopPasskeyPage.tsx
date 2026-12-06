import { useMemo, useState } from "react";
import { approveDesktopLogin } from "../auth/desktopPasskey";
import { noPasskeys, passkeyCancelled } from "../auth/passkeys";
import QuazarMark from "../components/brand/QuazarMark";
import { apiErrorText } from "../utils/profile";
import s from "./AuthPage.module.css";

/**
 * Открывается в системном браузере из приложения для компьютера: здесь работает Face ID / Touch ID /
 * Windows Hello. Сам браузер в аккаунт не входит — только передаёт приложению одноразовый код.
 */
export default function DesktopPasskeyPage() {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const challenge = params.get("challenge") ?? "";
  const box = params.get("box") ?? "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [back, setBack] = useState<string | null>(null);
  const valid = /^[\w-]{43}$/.test(challenge) && /^[\w-]{43}$/.test(box);

  const approve = async () => {
    setBusy(true); setError("");
    try {
      const link = await approveDesktopLogin(challenge, box);
      setBack(link);
      window.location.href = link;
    } catch (err) {
      if (noPasskeys(err)) setError("На этом устройстве нет ключа доступа Quazar. Войдите в приложении по номеру или QR-коду.");
      else if (!passkeyCancelled(err)) setError(apiErrorText(err));
    } finally { setBusy(false); }
  };

  return <div className={s.root}><div className={s.card}>
    <QuazarMark className={s.logoMark} />
    <h2 className={s.formTitle}>Вход в Quazar для компьютера</h2>
    {!valid ? <p className={s.error} role="alert">Ссылка повреждена. Начните вход в приложении Quazar заново.</p> : back ? <>
      <p className={s.lead}>Готово — вернитесь в приложение Quazar. Если оно не открылось само, нажмите кнопку.</p>
      <a className={s.primary} href={back}>Открыть Quazar</a>
    </> : <>
      <p className={s.lead}>Подтвердите вход по Face ID, Touch ID или Windows Hello — приложение Quazar на этом компьютере войдёт в ваш аккаунт.</p>
      <p className={s.hint}>Нажимайте, только если сами начали вход в приложении. Если ссылку вам прислали — закройте страницу.</p>
      <div className={s.actions}>
        <button type="button" className={s.primary} disabled={busy} onClick={() => void approve()}>{busy ? "Ждём подтверждения…" : "Подтвердить вход"}</button>
      </div>
    </>}
    {error && <p className={s.error} role="alert">{error}</p>}
  </div></div>;
}
