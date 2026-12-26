import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { premiumApi, type PremiumInfo } from "../../api/premium";
import { useUiStore } from "../../store/ui";
import Dialog from "../constellation/Dialog";
import { apiError } from "../constellation/rules";
import BuyPremiumDialog from "./BuyPremiumDialog";
import PremiumBadge from "./PremiumBadge";
import { startPremiumTrial, usePremiumActive } from "./trial";
import s from "./Premium.module.css";
import base from "../SettingsView.module.css";

interface Props {
  /** «Свой фон чата — с Premium». */
  title: string;
  /** Одна строка: что откроется. */
  text: string;
  onClose(): void;
  /** Premium подключён (пробный месяц или выдали, пока окно открыто) — можно сразу сделать то, что хотели. Окно тогда
   * закрывает сам вызывающий; без onUpgraded окно закрывается. */
  onUpgraded?(): void;
}

/**
 * «Это с Quazar Premium» — одно окно для всего закрытого: открывается только когда человек сам
 * нажал на то, что требует Premium. Пробный месяц в одно нажатие, «Купить», все возможности.
 */
export default function PremiumLockDialog({ title, text, onClose, onUpgraded }: Props) {
  const [info, setInfo] = useState<PremiumInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [buying, setBuying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    premiumApi.get().then(setInfo).catch(() => {});
  }, []);

  const active = usePremiumActive();
  const wasActive = useRef(active);
  useEffect(() => {
    if (active === wasActive.current) return;
    wasActive.current = active;
    if (!active) return;
    if (onUpgraded) onUpgraded();
    else onClose();
  }, [active, onUpgraded, onClose]);

  const trial = async () => {
    setBusy(true);
    setError(null);
    try {
      await startPremiumTrial();
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };
  const limits = info?.limits;
  const perks = [
    "Все 10 тем оформления",
    `До ${info?.star_limits.premium ?? 5} своих Звёзд и рабочие Звёзды`,
    `Файлы в чатах хранятся год, каждый — до ${limits?.file_mb?.premium ?? 500} МБ`,
    `В своих Звёздах — до ${limits?.star_members?.premium ?? 200} участников и ${limits?.stickers?.premium ?? 200} стикеров`,
  ];

  return createPortal(
    <Dialog title="Quazar Premium" onClose={onClose} className={s.lockDialog}>
      <div className={s.lockHero}>
        <PremiumBadge size={30} />
      </div>
      <h3 className={s.lockTitle}>{title}</h3>
      <p className={s.lockText}>{text}</p>
      <ul className={s.lockPerks}>
        <li className={s.lockPerksHead}>Ещё в Premium</li>
        {perks.map((p) => (
          <li key={p}>
            <PremiumBadge size={13} filled /> {p}
          </li>
        ))}
      </ul>
      {error && <p className={base.statusErr}>{error}</p>}
      <div className={s.lockButtons}>
        {info?.trial_available && (
          <button type="button" className={s.lockPrimary} disabled={busy} onClick={() => void trial()}>
            Попробовать бесплатно — 1 месяц
          </button>
        )}
        <button
          type="button"
          className={info?.trial_available ? s.lockSecondary : s.lockPrimary}
          onClick={() => setBuying(true)}
        >
          Купить
        </button>
        <button
          type="button"
          className={s.lockLink}
          onClick={() => {
            onClose();
            useUiStore.getState().openSettings("premium");
          }}
        >
          Все возможности Premium
        </button>
      </div>
      {info?.trial_available ? (
        <p className={s.lockNote}>Пробный месяц даётся один раз. После него всё сделанное останется.</p>
      ) : (
        info?.trial_unavailable_reason && !info.active && <p className={s.lockNote}>{info.trial_unavailable_reason}</p>
      )}
      {buying && (
        <BuyPremiumDialog info={info} trialAvailable={!!info?.trial_available} onTrial={() => void trial()} onClose={() => setBuying(false)} />
      )}
    </Dialog>,
    document.body
  );
}
