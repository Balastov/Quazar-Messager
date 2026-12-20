import { useEffect, useState } from "react";
import { adminApi, type AiSettings as AiSettingsValue, type RecordingTracksSettings, type StargazerSettings as StargazerSettingsValue } from "../../api/admin";
import AiSettings from "./AiSettings";
import PremiumPayment from "./PremiumPayment";
import StargazerSettings from "./StargazerSettings";
import { apiError } from "../constellation/rules";
import controls from "../SettingsView.module.css";
import s from "./BlackHole.module.css";

export default function ServerSettings() {
  const [tracks, setTracks] = useState<RecordingTracksSettings | null>(null);
  const [ai, setAi] = useState<AiSettingsValue | null>(null);
  const [stargazer, setStargazer] = useState<StargazerSettingsValue | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setError("");
    void adminApi.settings().then(value => {
      if (active) {
        setTracks(value.recording_tracks);
        setAi(value.ai);
        setStargazer(value.stargazer ?? null);
      }
    }).catch(err => {
      if (active) setError(apiError(err, "Не удалось загрузить настройки сервера"));
    });
    return () => { active = false; };
  }, [attempt]);

  const change = async (enabled: boolean) => {
    setSaving(true);
    setError("");
    try {
      setTracks(await adminApi.setRecordingTracks(enabled));
    } catch (err) {
      setError(apiError(err, "Не удалось сохранить настройку сервера"));
    } finally {
      setSaving(false);
    }
  };

  if (!tracks) return error ? (
    <div>
      <p className={s.error} role="alert">{error}</p>
      <button className={s.btn} type="button" onClick={() => setAttempt(value => value + 1)}>Повторить</button>
    </div>
  ) : <p className={s.empty} role="status">Загружаем настройки сервера…</p>;

  const captureReason = tracks.capture_unavailable_reason;
  const transcriptionReason = tracks.transcription_unavailable_reason;
  return (
    <>
    <section className={s.serverSetting} aria-labelledby="server-recording-title">
      <h3 id="server-recording-title" className={s.name}>Запись встреч</h3>
      <label className={`${controls.toggle} ${s.serverSettingSwitch}`}>
        <input type="checkbox" role="switch" checked={tracks.enabled}
          disabled={saving || (!!captureReason && !tracks.enabled)}
          aria-describedby="server-recording-scope server-recording-status"
          onChange={() => void change(!tracks.enabled)} />
        <span className={controls.toggleUi} aria-hidden="true" />
        <span className={controls.toggleLabel}>Отдельная аудиодорожка для каждого участника</span>
      </label>
      <p id="server-recording-scope" className={s.hint}>
        Настройка действует для всех новых записей в рабочих комнатах сервера. Уже начатые записи завершатся в своём режиме.
      </p>
      <p id="server-recording-status" className={s.meta} role="status">
        {saving ? "Сохраняем…" : captureReason ? `Запись дорожек недоступна. ${captureReason}` : tracks.enabled ? "Запись дорожек включена." : "Запись дорожек выключена."}
      </p>
      <p className={s.meta}>
        {transcriptionReason ? `Расшифровка по участникам недоступна. ${transcriptionReason}` : "Расшифровка сохранённых дорожек по участникам доступна."}
      </p>
      {error && <p className={s.error} role="alert">{error}</p>}
    </section>
    <PremiumPayment />
    {ai && <AiSettings initial={ai} />}
    {stargazer && <StargazerSettings initial={stargazer} />}
    </>
  );
}
