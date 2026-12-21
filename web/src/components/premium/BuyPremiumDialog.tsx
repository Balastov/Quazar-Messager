import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { premiumApi, type PremiumInfo } from "../../api/premium";
import Dialog from "../constellation/Dialog";
import PremiumBadge from "./PremiumBadge";
import s from "./Premium.module.css";

/** Что входит в Premium — по числам с сервера (app.core.premium.LIMITS), без них — по умолчанию. */
export function premiumPerks(info: PremiumInfo | null): string[] {
  const l = info?.limits;
  const n = (name: keyof NonNullable<PremiumInfo["limits"]>, fallback: number) => l?.[name]?.premium ?? fallback;
  const days = n("attachment_days", 365);
  return [
    "Все 10 тем оформления и свой фон чата",
    `До ${info?.star_limits.premium ?? 5} своих Звёзд, в том числе рабочие`,
    `Файлы в чатах хранятся ${days >= 365 ? "год" : `${days} дней`}, каждый — до ${n("file_mb", 500)} МБ`,
    `Расшифровка голосовых — до ${n("transcription_minutes", 120)} минут в день`,
    `До ${n("scheduled", 500)} отложенных сообщений и напоминаний, ${n("pinned_chats", 50)} закреплённых чатов`,
    `В своих Звёздах — до ${n("star_members", 200)} участников и ${n("star_files_gb", 25)} ГБ под файлы`,
    `${n("stickers", 200)} стикеров, ${n("emoji", 200)} эмодзи и ${n("sounds", 100)} звуков в своей Звезде`,
    `В игровой Звезде — до ${n("gaming_satellites", 10)} Спутников и ${n("gaming_planets", 10)} постоянных Планет`,
    "Демонстрация экрана в 1440p, 60 к/с",
    "Зелёная звезда у имени — её видят все",
  ];
}

/** «Купить»: что входит в Premium и как оплатить — QR-код и подсказка из «Чёрной дыры». */
export default function BuyPremiumDialog({ trialAvailable, onTrial, onClose, info: given }: {
  trialAvailable: boolean; onTrial?(): void; onClose(): void; info?: PremiumInfo | null;
}) {
  const [loaded, setLoaded] = useState<PremiumInfo | null>(null);
  const info = given ?? loaded;
  useEffect(() => {
    if (given) return;
    premiumApi.get().then(setLoaded).catch(() => {});
  }, [given]);
  const payment = info?.payment ?? null;

  return createPortal(
    <Dialog title="Quazar Premium" onClose={onClose} className={s.lockDialog}>
      <div className={s.lockHero}>
        <PremiumBadge size={30} />
      </div>
      <h3 className={s.lockTitle}>Все возможности Premium</h3>
      <ul className={s.lockPerks}>
        {premiumPerks(info).map((p) => (
          <li key={p}>
            <PremiumBadge size={13} filled /> {p}
          </li>
        ))}
      </ul>
      <section className={s.pay} aria-labelledby="premium-pay-title">
        <h4 id="premium-pay-title" className={s.payTitle}>Как оплатить</h4>
        {payment?.qr_url && (
          <img className={s.payQr} src={payment.qr_url} alt="QR-код для оплаты Quazar Premium" />
        )}
        {payment?.note && <p className={s.payNote}>{payment.note}</p>}
        <p className={s.lockText}>
          {payment
            ? "После оплаты напишите в поддержку (Quazar_Admin_bot) — Premium подключат вручную."
            : "Оплату ещё настраивают. Напишите в поддержку (Quazar_Admin_bot) — подскажем, как подключить Premium."}
        </p>
      </section>
      <div className={s.lockButtons}>
        {trialAvailable && onTrial && (
          <button type="button" className={s.lockPrimary} onClick={() => { onClose(); onTrial(); }}>
            Попробовать бесплатно — 1 месяц
          </button>
        )}
        <button type="button" className={trialAvailable && onTrial ? s.lockLink : s.lockSecondary} onClick={onClose}>
          Закрыть
        </button>
      </div>
    </Dialog>,
    document.body
  );
}
