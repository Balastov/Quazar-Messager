import { useState } from "react";
import { previewsEnabled, setPreviewsEnabled } from "../../chat/linkPreview";
import { useAuthStore } from "../../store/auth";
import PhoneVisibilitySetting from "../profile/PhoneVisibilitySetting";
import { useSettingsRun } from "./useSettingsRun";
import s from "../SettingsView.module.css";

export default function PrivacySection() {
  const user = useAuthStore((st) => st.user);
  const [linkPreviews, setLinkPreviews] = useState(() => previewsEnabled());
  const { feedback } = useSettingsRun();
  if (!user) return null;

  return (
    <>
      <section className={s.card}>
        <h3 className={s.sectionTitle}>Номер телефона</h3>
        <PhoneVisibilitySetting user={user} />
      </section>

      <section className={s.card}>
        <h3 className={s.sectionTitle}>Превью ссылок</h3>
        <label className={s.toggle}>
          <input
            type="checkbox"
            checked={linkPreviews}
            onChange={(e) => {
              setLinkPreviews(e.target.checked);
              setPreviewsEnabled(e.target.checked);
            }}
          />
          <span className={s.toggleUi} />
          <span className={s.toggleLabel}>Показывать превью ссылок, которые я отправляю</span>
        </label>
        <p className={s.hint}>
          Пока вы пишете, сервер Quazar открывает первую ссылку из сообщения и берёт заголовок и
          картинку — переписку он при этом не видит. В личных чатах превью уходит внутри
          зашифрованного сообщения, собеседник сайт не открывает. Выключите, если не хотите,
          чтобы сервер узнавал ваши ссылки.
        </p>
      </section>

      {feedback}
    </>
  );
}
