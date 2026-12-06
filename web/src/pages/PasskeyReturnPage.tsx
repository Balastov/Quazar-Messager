import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { finishDesktopPasskeyLogin } from "../auth/desktopPasskey";
import { pathAfterLogin } from "../auth/returnAfterLogin";
import { installAccountSeed } from "../crypto/keys";
import { useAuthStore } from "../store/auth";
import { apiErrorText } from "../utils/profile";
import s from "./AuthPage.module.css";

/** Приложение для компьютера: браузер вернул одноразовый код входа ключом доступа (#passkey=…). */
export default function PasskeyReturnPage() {
  const navigate = useNavigate();
  const setToken = useAuthStore((st) => st.setToken);
  const [error, setError] = useState("");
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const code = new URLSearchParams(window.location.hash.slice(1)).get("passkey") ?? "";
    window.history.replaceState(null, "", window.location.pathname);
    void (async () => {
      try {
        if (!code) throw new Error("Нет кода входа — начните вход заново");
        const result = await finishDesktopPasskeyLogin(code);
        await setToken(result.token, async (user) => {
          if (result.seed) await installAccountSeed(user.id, result.seed).catch(() => false);
        });
        navigate(pathAfterLogin(), { replace: true });
      } catch (err) { setError(apiErrorText(err)); }
    })();
  }, [navigate, setToken]);

  return <div className={s.root}><div className={s.card}>
    <h2 className={s.formTitle}>Вход по ключу доступа</h2>
    {error ? <>
      <p className={s.error} role="alert">{error}</p>
      <button type="button" className={s.primary} onClick={() => navigate("/auth", { replace: true })}>Ко входу</button>
    </> : <p className={s.lead}>Входим…</p>}
  </div></div>;
}
