import { useEffect, useState } from "react";
import { passkeysApi } from "../api/passkeys";
import { freshLoginAt } from "../auth/freshLogin";
import { addPasskey, passkeyCancelled, platformPasskeyAvailable } from "../auth/passkeys";
import { useAuthStore } from "../store/auth";
import { useE2EStore } from "../store/e2e";
import s from "./E2EKeyGate.module.css";

/** Свежий вход сервер принимает как подтверждение 15 минут — предлагаем чуть меньше. */
const FRESH_MS = 14 * 60_000;
const dismissedKey = (userId: string) => `quazar-passkey-offer:${userId}`;

/**
 * Сразу после входа звонком, кодом или по QR: «Входить по Face ID?». Одно касание — и в следующий раз
 * ни звонка, ни второго устройства. Показываем один раз на аккаунт и браузер.
 */
export default function PasskeyOffer() {
  const userId = useAuthStore((st) => st.user?.id);
  const ready = useE2EStore((st) => st.status === "ready");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!userId || !ready) return;
    const at = freshLoginAt();
    if (!at || Date.now() - at > FRESH_MS || localStorage.getItem(dismissedKey(userId))) return;
    let active = true;
    void (async () => {
      if (!(await platformPasskeyAvailable())) return;
      const list = await passkeysApi.list().catch(() => null);
      if (active && list && list.length === 0) setShow(true);
    })();
    return () => { active = false; };
  }, [userId, ready]);

  if (!show || !userId) return null;
  const close = () => { localStorage.setItem(dismissedKey(userId), "1"); setShow(false); };
  const add = async () => {
    setBusy(true); setError(null);
    try {
      const passkey = await addPasskey(userId);
      localStorage.setItem(dismissedKey(userId), "1");
      setDone(passkey.key_backup ? "Готово: в следующий раз — Face ID или отпечаток, и переписка откроется сама."
        : "Готово: в следующий раз — Face ID или отпечаток.");
    } catch (err) {
      if (!passkeyCancelled(err)) setError("Не получилось. Добавить ключ можно в «Настройки → Безопасность».");
    } finally { setBusy(false); }
  };

  return (
    <div className={`${s.banner} ${s.bannerWrap}`} role="status" aria-label="Вход по Face ID">
      <span className={s.bannerText}>
        {done ?? error ?? "Входить без звонков и кодов? Добавьте вход по Face ID или отпечатку — займёт пару секунд."}
      </span>
      {!done && (
        <button type="button" className={s.bannerAction} disabled={busy} onClick={() => void add()}>
          {busy ? "Ждём…" : "Добавить"}
        </button>
      )}
      <button type="button" className={`${s.close} ${s.bannerClose}`} aria-label="Скрыть" title="Скрыть" onClick={close}>
        ✕
      </button>
    </div>
  );
}
