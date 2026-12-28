import { version } from "../../../package.json";
import { desktop } from "../../platform/desktop";
import { useUiStore } from "../../store/ui";
import ConnectionDiagnostics from "../ConnectionDiagnostics";
import DesktopDownloadButton from "../DesktopDownloadButton";
import { PhoneAppCodes, phoneQrUseful } from "../PhoneApps";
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
        <p className={s.hint}>
          Эмодзи реакций: Noto Emoji, © Google, лицензия{" "}
          <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>, размер изменён.
        </p>
      </section>
      {phoneQrUseful() && <section className={s.card}>
        <h3 className={s.sectionTitle}>Quazar на телефон</h3>
        <p className={s.hint}>Наведите камеру телефона на код для своей системы.</p>
        <PhoneAppCodes />
      </section>}
      <section className={s.card}>
        <h3 className={s.sectionTitle}>Проверка связи</h3>
        <p className={s.hint}>
          Не приходят уведомления, не слышно звонка или вас не слышат — проверьте по шагам, что
          доходит до этого устройства.
        </p>
        <ConnectionDiagnostics />
      </section>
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
