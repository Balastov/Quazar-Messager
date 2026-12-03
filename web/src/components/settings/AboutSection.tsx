import { version } from "../../../package.json";
import { desktop } from "../../platform/desktop";
import { useState } from "react";
import { useUiStore } from "../../store/ui";
import { linkApp, readLinkChoice, saveLinkChoice, type LinkChoice } from "../../platform/appLinks";
import { inAndroidApp } from "../../platform/android";
import { inIosApp } from "../../platform/ios";
import DesktopDownloadButton from "../DesktopDownloadButton";
import s from "../SettingsView.module.css";

export default function AboutSection() {
  const bridge = desktop();
  return (
    <>
      <section className={s.card}>
        <h3 className={s.sectionTitle}>Версия</h3>
        <p className={s.hint}>
          {bridge ? `Приложение для компьютера ${bridge.version}` : `Веб-версия ${version}`}
        </p>
        <DesktopDownloadButton />
      </section>
      {!bridge && !inAndroidApp() && !inIosApp() && linkApp(navigator) && <LinkChoiceSetting />}
      <section className={s.card}>
        <h3 className={s.sectionTitle}>Обратная связь</h3>
        <p className={s.hint}>
          Предложение, вопрос или ошибка — напишите команде Квазара. Ответим в чате с Quazar_Admin_bot.
        </p>
        <div className={s.rowBtns}>
          <button type="button" className={s.secondary} onClick={() => useUiStore.getState().setFeedbackOpen(true)}>
            Написать команде
          </button>
        </div>
      </section>
    </>
  );
}

/** Как открывать ссылки на Quazar в этом браузере (выбор с экрана «Открыть в приложении Quazar?»). */
function LinkChoiceSetting() {
  const [choice, setChoice] = useState<LinkChoice>(readLinkChoice);
  return (
    <section className={s.card}>
      <h3 className={s.sectionTitle}>Ссылки на Quazar</h3>
      <p className={s.hint}>Приглашения, гостевые ссылки и ссылки из уведомлений, открытые в этом браузере.</p>
      <select className={s.select} aria-label="Как открывать ссылки на Quazar" value={choice}
        onChange={event => { const next = event.target.value as LinkChoice; saveLinkChoice(next); setChoice(next); }}>
        <option value="ask">Спрашивать</option>
        <option value="app">Открывать в приложении</option>
        <option value="browser">Открывать в браузере</option>
      </select>
    </section>
  );
}
