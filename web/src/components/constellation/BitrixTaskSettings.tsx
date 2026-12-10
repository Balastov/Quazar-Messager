import { useEffect, useState, type FormEvent } from "react";
import { bitrixTasksApi, type BitrixTaskSettings as Settings } from "../../api/bitrixTasks";
import controls from "../SettingsView.module.css";
import s from "./Constellation.module.css";
import w from "./Work.module.css";
import g from "./Gaming.module.css";
import { apiError } from "./rules";

const empty: Settings = {
  portal: "", project_url: "", responsible_url: "", enabled: false, webhook_saved: false, revision: 0,
};

export default function BitrixTaskSettings({ starId }: { starId: string }) {
  const [values, setValues] = useState<Settings | null>(null);
  const [webhook, setWebhook] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setError("");
    void bitrixTasksApi.get(starId).then((data) => {
      if (active) setValues(data ?? empty);
    }).catch((failure) => {
      if (active) setError(apiError(failure, "Не удалось загрузить настройки Б24"));
    });
    return () => { active = false; };
  }, [starId, loadAttempt]);

  const patch = (change: Partial<Settings>) => {
    setValues((current) => current && ({ ...current, ...change }));
    setSaved(false);
  };

  const complete = !!(values?.portal.trim() && values.project_url.trim() && values.responsible_url.trim());
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!values || saving || !complete) return;
    setSaving(true);
    setSaved(false);
    setError("");
    const { webhook_saved: _saved, ...settings } = values;
    try {
      setValues(await bitrixTasksApi.save(starId, { ...settings, webhook: webhook.trim() || null }));
      setWebhook("");
      setSaved(true);
    } catch (failure) {
      setError(apiError(failure, "Не удалось сохранить настройки Б24"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={w.hookCard} aria-labelledby="star-bitrix-tasks-title">
      <h4 id="star-bitrix-tasks-title" className={w.sectionTitle}>Задачи Б24</h4>
      {values ? (
        <form className={g.form} onSubmit={(event) => void save(event)}>
          <label className={s.label}>Адрес портала Б24
            <input className={s.input} type="url" required maxLength={255} value={values.portal} disabled={saving}
              placeholder="https://company.bitrix24.ru"
              onChange={(event) => patch({ portal: event.target.value })} />
          </label>
          <label className={s.label}>Ссылка на проект
            <input className={s.input} type="url" required maxLength={512} value={values.project_url} disabled={saving}
              onChange={(event) => patch({ project_url: event.target.value })} />
          </label>
          <label className={s.label}>Ссылка на профиль ответственного
            <input className={s.input} type="url" required maxLength={512} value={values.responsible_url} disabled={saving}
              onChange={(event) => patch({ responsible_url: event.target.value })} />
          </label>
          <label className={s.label}>Входящий вебхук с правом «Задачи»
            <input className={s.input} type="password" maxLength={512} autoComplete="new-password" spellCheck={false}
              value={webhook} disabled={saving} placeholder={values.webhook_saved ? "Вебхук сохранён" : "URL входящего вебхука"}
              onChange={(event) => { setWebhook(event.target.value); setSaved(false); }} />
          </label>
          <label className={controls.toggle}>
            <input type="checkbox" role="switch" checked={values.enabled} disabled={saving}
              onChange={(event) => patch({ enabled: event.target.checked })} />
            <span className={controls.toggleUi} aria-hidden="true" />
            <span className={controls.toggleLabel}>Создавать в Б24 задачи из поручений в итогах встреч</span>
          </label>
          <div className={s.row}>
            <button type="submit" className={s.primary} disabled={saving || !complete}>
              {saving ? "Сохраняем…" : "Сохранить настройки Б24"}
            </button>
            {saved && <span className={s.hint} role="status">Настройки сохранены</span>}
          </div>
        </form>
      ) : !error && <span className={s.hint} role="status">Загружаем настройки…</span>}
      {error && <p className={s.error} role="alert">{error}</p>}
      {!values && error && (
        <button type="button" className={s.secondary} onClick={() => setLoadAttempt((attempt) => attempt + 1)}>Повторить</button>
      )}
    </section>
  );
}
