import { useState } from "react";
import { adminApi, type StargazerProviderId, type StargazerSettings as Settings, type StargazerSettingsInput } from "../../api/admin";
import { apiError } from "../constellation/rules";
import s from "./BlackHole.module.css";

type ProviderEdit = NonNullable<StargazerSettingsInput["providers"][StargazerProviderId]>;

export default function StargazerSettings({ initial }: { initial: Settings }) {
  const [saved, setSaved] = useState(initial);
  const [primary, setPrimary] = useState(initial.primary);
  const [backup, setBackup] = useState(initial.backup);
  const [editorId, setEditorId] = useState<StargazerProviderId>(initial.primary ?? "brovibe");
  const [edits, setEdits] = useState<StargazerSettingsInput["providers"]>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const selected = saved.providers.find((provider) => provider.id === editorId)!;
  const current = edits[editorId] ?? { model: selected.model, api_key: null, remove_key: false };
  const update = (patch: Partial<ProviderEdit>) => {
    setEdits({ ...edits, [editorId]: { ...current, ...patch } });
    setStatus("");
  };
  const configured = saved.providers.filter(({ id, model, key_saved }) => {
    const edit = edits[id];
    return !!(edit?.model ?? model).trim() && !edit?.remove_key && (key_saved || !!edit?.api_key?.trim());
  });
  const dirty = Object.keys(edits).length > 0 || primary !== saved.primary || backup !== saved.backup;
  const invalid = !!primary && !configured.some(({ id }) => id === primary)
    || !!backup && !configured.some(({ id }) => id === backup);

  const run = async (action: "save" | "check") => {
    setBusy(true);
    setStatus("");
    setError("");
    try {
      if (action === "save") {
        setSaved(await adminApi.setStargazer({ revision: saved.revision, primary, backup, providers: edits }));
        setEdits({});
        setStatus("Настройки Звездочёта сохранены.");
      } else {
        await adminApi.checkStargazer(editorId);
        setStatus(`${selected.label} отвечает.`);
      }
    } catch (failure) {
      setError(apiError(failure, action === "save" ? "Не удалось сохранить настройки" : "Провайдер не ответил"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={s.serverSetting} aria-labelledby="server-stargazer-title">
      <h3 id="server-stargazer-title" className={s.name}>ИИ: Звездочёт</h3>
      <div className={`${s.field} ${s.aiKeys}`}>
        <label className={s.field}>
          <span className={s.fieldLabel}>Провайдер для настройки</span>
          <select className={s.select} value={editorId} disabled={busy}
            onChange={(event) => { setEditorId(event.target.value as StargazerProviderId); setStatus(""); setError(""); }}>
            {saved.providers.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label className={s.field}>
          <span className={s.fieldLabel}>ID модели</span>
          <input className={s.input} value={current.model} disabled={busy} maxLength={180}
            autoComplete="off" spellCheck={false} onChange={(event) => update({ model: event.target.value })} />
        </label>
        <label className={s.field}>
          <span className={s.fieldLabel}>API-ключ</span>
          <input className={s.input} type="password" value={current.api_key ?? ""} disabled={busy}
            placeholder={selected.key_saved && !current.remove_key ? "Ключ сохранён" : "Вставьте ключ"}
            autoComplete="new-password" spellCheck={false} maxLength={2048}
            onChange={(event) => update({ api_key: event.target.value || null, remove_key: false })} />
        </label>
        <div className={s.toolbar}>
          {selected.key_saved && !current.remove_key && (
            <button type="button" className={s.btn} disabled={busy}
              onClick={() => {
                update({ api_key: null, remove_key: true });
                if (primary === editorId) { setPrimary(null); setBackup(null); }
                if (backup === editorId) setBackup(null);
              }}>Удалить ключ</button>
          )}
          <button type="button" className={s.btn} disabled={busy || !!edits[editorId] || !selected.key_saved || !selected.model}
            onClick={() => void run("check")}>Проверить подключение</button>
        </div>
      </div>
      <label className={s.field}>
        <span className={s.fieldLabel}>Основной провайдер</span>
        <select className={s.select} value={primary ?? ""} disabled={busy} onChange={(event) => {
          const value = (event.target.value || null) as StargazerProviderId | null;
          setPrimary(value);
          if (!value || value === backup) setBackup(null);
        }}>
          <option value="">Не выбран</option>
          {saved.providers.filter(({ id }) => id === primary || configured.some((provider) => provider.id === id))
            .map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <label className={s.field}>
        <span className={s.fieldLabel}>Резервный провайдер</span>
        <select className={s.select} value={backup ?? ""} disabled={busy || !primary}
          onChange={(event) => setBackup((event.target.value || null) as StargazerProviderId | null)}>
          <option value="">Без резервного</option>
          {saved.providers.filter(({ id }) => id !== primary && (id === backup || configured.some((provider) => provider.id === id)))
            .map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <p className={s.hint}>При временном сбое основного провайдера вопрос и найденные фрагменты получит резервный.</p>
      <button type="button" className={`${s.btn} ${s.btnPrimary}`} disabled={busy || !dirty || invalid}
        onClick={() => void run("save")}>Сохранить настройки Звездочёта</button>
      {invalid && <p className={s.hint}>Для выбранных провайдеров нужны модель и ключ.</p>}
      {status && <p className={s.meta} role="status">{status}</p>}
      {error && <p className={s.error} role="alert">{error}</p>}
    </section>
  );
}
