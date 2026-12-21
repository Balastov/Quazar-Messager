import { useEffect, useRef, useState } from "react";
import { adminApi, type PremiumPaymentSettings } from "../../api/admin";
import { apiError } from "../constellation/rules";
import s from "./BlackHole.module.css";

const IMAGES = "image/png,image/jpeg,image/gif,image/webp";

/** Оплата Quazar Premium: QR-код и подсказка, которые видят все в окне «Купить». */
export default function PremiumPayment() {
  const [saved, setSaved] = useState<PremiumPaymentSettings | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    void adminApi.premiumPayment().then((value) => {
      if (!active) return;
      setSaved(value);
      setNote(value.note);
    }).catch((err) => active && setError(apiError(err, "Не удалось загрузить настройки оплаты")));
    return () => { active = false; };
  }, []);

  const run = async (action: () => Promise<PremiumPaymentSettings>, done: string, fail: string) => {
    setBusy(true);
    setStatus("");
    setError("");
    try {
      const value = await action();
      setSaved(value);
      setNote(value.note);
      setStatus(done);
    } catch (err) {
      setError(apiError(err, fail));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };
  const upload = (file: File | undefined) => {
    if (file) void run(() => adminApi.uploadPremiumQr(file), "QR-код сохранён.", "Не удалось загрузить QR-код");
  };

  return (
    <section className={s.serverSetting} aria-labelledby="server-premium-pay-title">
      <h3 id="server-premium-pay-title" className={s.name}>Оплата Quazar Premium</h3>
      <p className={s.hint}>
        QR-код и подсказку видят все в окне «Купить». После оплаты человек пишет в поддержку, а Premium
        выдают здесь же: «Пользователи» → «Выдать Premium».
      </p>
      {saved?.qr_url ? (
        <img className={s.payQr} src={saved.qr_url} alt="QR-код для оплаты Quazar Premium" />
      ) : (
        saved && <p className={s.meta}>QR-код не загружен.</p>
      )}
      <div className={s.toolbar}>
        <button type="button" className={s.btn} disabled={busy || !saved} onClick={() => fileRef.current?.click()}>
          {saved?.qr_url ? "Заменить QR-код" : "Загрузить QR-код"}
        </button>
        {saved?.qr_url && (
          <button type="button" className={`${s.btn} ${s.btnDanger}`} disabled={busy}
            onClick={() => void run(adminApi.deletePremiumQr, "QR-код убран.", "Не удалось убрать QR-код")}>
            Убрать QR-код
          </button>
        )}
      </div>
      <input ref={fileRef} type="file" accept={IMAGES} hidden aria-label="Картинка QR-кода"
        onChange={(event) => upload(event.target.files?.[0])} />
      <label className={s.field}>
        <span className={s.fieldLabel}>Подсказка под QR-кодом</span>
        <textarea className={`${s.input} ${s.payNote}`} value={note} maxLength={500} rows={3} disabled={busy || !saved}
          placeholder="Например: 499 ₽ за месяц. В комментарии к переводу укажите свой ник."
          onChange={(event) => { setNote(event.target.value); setStatus(""); }} />
      </label>
      <button type="button" className={`${s.btn} ${s.btnPrimary}`} disabled={busy || !saved || note.trim() === saved.note}
        onClick={() => void run(() => adminApi.setPremiumPaymentNote(note), "Подсказка сохранена.", "Не удалось сохранить подсказку")}>
        Сохранить подсказку
      </button>
      {status && <p className={s.meta} role="status">{status}</p>}
      {error && <p className={s.error} role="alert">{error}</p>}
    </section>
  );
}
