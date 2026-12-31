import { useState } from "react";
import { createPortal } from "react-dom";
import { Briefcase } from "lucide-react";
import { useAuthStore } from "../../store/auth";
import FeedbackDialog from "../support/FeedbackDialog";
import Button from "../ui/Button";
import { premiumDate } from "./premiumText";
import s from "./Premium.module.css";
import base from "../SettingsView.module.css";

/** Подписка «Бизнес»: действует ли, что даёт и как подключить. Онлайн-оплаты нет: подключают через поддержку. */
export default function BusinessCard() {
  const state = useAuthStore((st) => st.user?.business);
  const [asking, setAsking] = useState(false);
  const status = !state?.active ? null
    : state.until ? `Действует до ${premiumDate(state.until)}.` : "Действует бессрочно.";
  return (
    <div className={s.upsell}>
      <div className={s.upsellTitle}>
        <Briefcase size={16} aria-hidden /> Подписка «Бизнес»
      </div>
      <p className={base.hint}>
        {status ? `${status} ` : ""}С ней можно создавать «Путеводные» — Звёзды для репетиторов и врачей: у каждого ученика
        своя Комната, а следующий не видит предыдущего. Quazar Premium — отдельная подписка.
      </p>
      {!status && <div className={base.rowBtns}>
        <Button look="primary" onClick={() => setAsking(true)}>Подключить через поддержку</Button>
      </div>}
      {asking && createPortal(
        <FeedbackDialog initial={{ kind: "question", text: "Хочу подключить подписку «Бизнес», чтобы создать «Путеводную»." }}
          onClose={() => setAsking(false)} />, document.body)}
    </div>
  );
}
