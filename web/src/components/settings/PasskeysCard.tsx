import axios from "axios";
import { useEffect, useState } from "react";
import { passkeysApi, type Passkey } from "../../api/passkeys";
import { addPasskey, passkeyCancelled, passkeysSupported, storeChatKey } from "../../auth/passkeys";
import { proofBody, type AccountProof } from "../../crypto/keys";
import { useAuthStore } from "../../store/auth";
import { desktop } from "../../platform/desktop";
import { useE2EStore } from "../../store/e2e";
import AccountProofInput from "../profile/AccountProofInput";
import { apiErrorMessage } from "./useSettingsRun";
import s from "../SettingsView.module.css";

const date = (value: string) => new Date(value).toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });

/**
 * Ключи доступа: вход по Face ID, отпечатку или Windows Hello. Если браузер умеет, ключ доступа хранит
 * и ключ переписки — тогда новое устройство открывает старые сообщения без второго устройства и пароля.
 */
export default function PasskeysCard() {
  const userId = useAuthStore((st) => st.user?.id);
  const ready = useE2EStore((st) => st.status === "ready");
  const [passkeys, setPasskeys] = useState<Passkey[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [needProof, setNeedProof] = useState(false);
  const [proof, setProof] = useState<AccountProof | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const supported = passkeysSupported();

  useEffect(() => {
    let active = true;
    void passkeysApi.list().then((list) => active && setPasskeys(list)).catch(() => active && setPasskeys([]));
    return () => { active = false; };
  }, []);

  if (!userId) return null;

  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null); setStatus(null);
    try { await fn(); } catch (err) {
      if (!passkeyCancelled(err)) setError(apiErrorMessage(err, "Не получилось"));
    } finally { setBusy(false); }
  };

  const add = () => act(async () => {
    try {
      const added = await addPasskey(userId, proof ? proofBody(proof) : undefined);
      setPasskeys((list) => [...(list ?? []), added]);
      setNeedProof(false); setProof(null);
      setStatus(added.key_backup
        ? "Готово. Входите по Face ID или отпечатку — переписка откроется сама."
        : "Готово. Входите по Face ID или отпечатку. Переписку этот ключ не хранит — браузер этого не умеет.");
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 403) { setNeedProof(true); return; }
      throw err;
    }
  });

  const save = (passkey: Passkey) => act(async () => {
    const updated = await storeChatKey(passkey, userId);
    if (!updated) throw new Error("Этот ключ доступа не умеет хранить переписку — браузер не поддерживает PRF");
    setPasskeys((list) => list?.map((p) => (p.id === updated.id ? updated : p)) ?? null);
    setStatus("Переписка сохранена в ключ доступа");
  });

  const remove = (passkey: Passkey) => act(async () => {
    await passkeysApi.remove(passkey.id);
    setPasskeys((list) => list?.filter((p) => p.id !== passkey.id) ?? null);
    setStatus("Ключ доступа удалён. Удалите его и из менеджера паролей устройства");
  });

  return (
    <section className={s.card} aria-label="Ключи доступа" data-tour="security-passkeys">
      <h3 className={s.sectionTitle}>Вход по Face ID и отпечатку</h3>
      <p className={s.hint}>
        Ключ доступа — вход без звонков, кодов и паролей: Face ID, отпечаток пальца или Windows Hello.
        Он хранится в iCloud или Google и переходит на ваш новый телефон. Если браузер умеет, в нём же
        хранится ключ переписки — тогда на новом устройстве откроются и старые личные сообщения.
      </p>
      {passkeys?.map((passkey) => (
        <div key={passkey.id} className={s.selectRow}>
          <span>
            <b>{passkey.name}</b>
            <span className={s.meta}>
              {" "}· добавлен {date(passkey.created_at)}
              {passkey.last_used_at ? ` · вход ${date(passkey.last_used_at)}` : ""}
              {passkey.key_backup ? " · хранит переписку" : ""}
            </span>
          </span>
          <span className={s.rowBtns}>
            {!passkey.key_backup && ready && supported && (
              <button type="button" className={s.secondary} disabled={busy} onClick={() => void save(passkey)}>
                Сохранить переписку
              </button>
            )}
            <button type="button" className={s.secondary} disabled={busy} onClick={() => void remove(passkey)}>
              Удалить
            </button>
          </span>
        </div>
      ))}
      {supported ? (
        <>
          {needProof && (
            <>
              <p className={s.hint}>Вы вошли давно — подтвердите, что это вы, и нажмите «Добавить» ещё раз.</p>
              <AccountProofInput purpose="settings" onChange={setProof} disabled={busy}
                inputClassName={s.input} buttonClassName={s.secondary} hintClassName={s.hint} />
            </>
          )}
          <div className={s.rowBtns}>
            <button type="button" className={s.primary} disabled={busy || (needProof && !proof)} onClick={() => void add()}>
              {busy ? "Ждём Face ID…" : "Добавить ключ доступа"}
            </button>
          </div>
        </>
      ) : (
        <p className={s.hint}>
          {desktop()
            ? "В приложении для компьютера ключ доступа добавляется на телефоне или на сайте quazar-msg.ru. Входить им сюда можно: «Войти по Face ID или отпечатку» откроет браузер."
            : "В этом приложении ключи доступа пока не работают — добавьте ключ на сайте quazar-msg.ru или в приложении для Android."}
        </p>
      )}
      {status && <p className={s.statusOk}>{status}</p>}
      {error && <p className={s.statusErr} role="alert">{error}</p>}
    </section>
  );
}
