import { useState } from "react";
import { createPortal } from "react-dom";
import { adminApi, type AdminUser } from "../../api/admin";
import Dialog from "../constellation/Dialog";
import { apiError } from "../constellation/rules";
import { premiumDate } from "../premium/premiumText";
import s from "./BlackHole.module.css";

function label(name: string, state: AdminUser["premium_kind"], until?: string | null): string {
  if (!state) return "";
  if (state === "superuser") return `${name} бессрочно`;
  const kind = state === "trial" ? "пробный" : state === "purchase" ? "куплен" : "выдан";
  return until ? `${name} ${kind} до ${premiumDate(until)}` : `${name} ${kind}, бессрочно`;
}
export const premiumLabel = (u: AdminUser) => label("Premium", u.premium_kind, u.premium_until);
export const businessLabel = (u: AdminUser) => label("«Бизнес»", u.business_kind, u.business_until);

export type Plan = "premium" | "business";
/** Чем подписки отличаются в этом окне. */
const PLANS = {
  premium: { title: "Quazar Premium", name: "Premium", of: premiumLabel, grant: (...args: Parameters<typeof adminApi.grantPremium>) => adminApi.grantPremium(...args), revoke: (...args: Parameters<typeof adminApi.revokePremium>) => adminApi.revokePremium(...args),
    note: "Подарок добавляется к концу действующего Premium; пробный месяц при этом заканчивается и подарок считается с сегодняшнего дня.",
    after: "Его Звёзды останутся, но новых сверх 2 не создать." },
  business: { title: "Подписка «Бизнес»", name: "«Бизнес»", of: businessLabel, grant: (...args: Parameters<typeof adminApi.grantBusiness>) => adminApi.grantBusiness(...args), revoke: (...args: Parameters<typeof adminApi.revokeBusiness>) => adminApi.revokeBusiness(...args),
    note: "С ним создают «Путеводные». Новый срок добавляется к концу действующего. Premium выдаётся отдельно.",
    after: "Его «Путеводные» останутся, но новую не создать." },
};

const OPTIONS: [number | null, string][] = [[1, "1 месяц"], [12, "1 год"], [null, "Бессрочно"]];

/** Выдать или снять подписку — подарок или проверка. */
export default function PremiumGrantDialog({ user, plan = "premium", onClose, onDone }: { user: AdminUser; plan?: Plan; onClose(): void; onDone(next: AdminUser): void }) {
  const p = PLANS[plan];
  const now = p.of(user);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<AdminUser>) => {
    setBusy(true);
    setError(null);
    try {
      onDone(await fn());
    } catch (err) {
      setError(apiError(err));
      setBusy(false);
    }
  };
  return createPortal(
    <Dialog title={`${p.title} · @${user.username}`} onClose={onClose}>
      <p className={s.hint}>
        {now ? `Сейчас: ${now}.` : plan === "premium" ? "Сейчас Premium нет." : "Сейчас «Бизнеса» нет."} {p.note}
      </p>
      <div className={s.actions}>
        {OPTIONS.map(([months, label]) => (
          <button key={label} type="button" className={s.btn} disabled={busy} onClick={() => void run(() => p.grant(user.id, months))}>
            {label}
          </button>
        ))}
      </div>
      {now && (
        <div className={s.actions}>
          <button
            type="button"
            className={`${s.btn} ${s.btnDanger}`}
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Снять ${p.name} с @${user.username}? ${p.after}`)) {
                void run(() => p.revoke(user.id));
              }
            }}
          >
            Снять {p.name}
          </button>
        </div>
      )}
      {error && <div className={s.error}>{error}</div>}
    </Dialog>,
    document.body
  );
}
