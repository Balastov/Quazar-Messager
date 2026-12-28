import { useState } from "react";
import { useContactsStore } from "../../store/contacts";
import { desktop } from "../../platform/desktop";
import { linkApp, readLinkChoice, saveLinkChoice, type LinkChoice } from "../../platform/appLinks";
import { inAndroidApp } from "../../platform/android";
import { inIosApp } from "../../platform/ios";
import ContactsImport from "../ContactsImport";
import { useSettingsRun } from "./useSettingsRun";
import s from "../SettingsView.module.css";

/** Чаты и контакты: контакты из телефона и как открывать ссылки на Quazar. */
export default function ChatsSection() {
  const phonebook = useContactsStore((st) => st.contacts);
  const phonebookSyncedAt = useContactsStore((st) => st.syncedAt);
  const phonebookTotal = useContactsStore((st) => st.total);
  const forgetPhonebook = useContactsStore((st) => st.forget);
  const { busy, run, setStatus, feedback } = useSettingsRun();

  return (
    <>
      <section className={s.card}>
        <h3 className={s.sectionTitle}>Контакты из телефона</h3>
        <p className={s.hint}>
          Покажем, кто из ваших контактов уже в Quazar. Номера сверяются на сервере и не
          сохраняются: остаются только найденные люди и имена, под которыми они у вас записаны.
        </p>
        <ContactsImport />
        {phonebookSyncedAt && (
          <>
            <p className={s.hint}>
              Найдено в Quazar: {phonebook.length} (сверено контактов: {phonebookTotal}) ·
              обновлено {new Date(phonebookSyncedAt).toLocaleString("ru")}. Эти люди есть в списке
              «Нового чата»: кнопка «+» в «Чатах».
            </p>
            <div className={s.rowBtns}>
              <button
                type="button"
                className={s.secondary}
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      "Удалить найденные контакты с сервера? Люди останутся в Quazar, просто пропадут из списка «Нового чата»."
                    )
                  ) {
                    void run(async () => {
                      await forgetPhonebook();
                      setStatus("Контакты удалены с сервера");
                    });
                  }
                }}
              >
                Очистить список
              </button>
            </div>
          </>
        )}
      </section>
      {!desktop() && !inAndroidApp() && !inIosApp() && linkApp(navigator) && <LinkChoiceSetting />}
      {feedback}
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
