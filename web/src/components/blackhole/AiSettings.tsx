import { useState } from "react";
import { adminApi, type AiChoice, type AiSettings as AiSettingsValue } from "../../api/admin";
import { apiError } from "../constellation/rules";
import s from "./BlackHole.module.css";

type Kind = "speech" | "chat";

const optionKey = (o: { provider: string; model: string }) => `${o.provider}|${o.model}`;

/** «1,2 с». */
const secondsText = (value: number) => `${value.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} с`;

/**
 * ИИ для расшифровки и итогов встреч: ключи провайдера и какая модель что делает.
 * Ключ после сохранения не показывается — только его хвост («…a1b2»).
 */
export default function AiSettings({ initial }: { initial: AiSettingsValue }) {
  const [saved, setSaved] = useState(initial);
  const [account, setAccount] = useState(initial.cloudflare.account_id);
  const [token, setToken] = useState("");
  const [speech, setSpeech] = useState(optionKey(initial.speech));
  const [chat, setChat] = useState(optionKey(initial.chat));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState<Kind | null>(null);
  const [checks, setChecks] = useState<Partial<Record<Kind, { ok: boolean; text: string }>>>({});

  const dirty = account.trim() !== saved.cloudflare.account_id || token.trim() !== ""
    || speech !== optionKey(saved.speech) || chat !== optionKey(saved.chat);
  // Пока ключи из окружения, сохранить можно и без изменений — чтобы дальше управлять ими здесь.
  const canSave = dirty || saved.source === "env";

  const save = async () => {
    setSaving(true);
    setError("");
    const [speechProvider, speechModel] = speech.split("|");
    const [chatProvider, chatModel] = chat.split("|");
    try {
      const next = await adminApi.setAi({
        cloudflare: { account_id: account.trim(), api_token: token.trim() || null },
        speech: { provider: speechProvider, model: speechModel },
        chat: { provider: chatProvider, model: chatModel },
      });
      setSaved(next);
      setAccount(next.cloudflare.account_id);
      setToken("");
      setChecks({});
    } catch (err) {
      setError(apiError(err, "Не удалось сохранить настройки ИИ"));
    } finally {
      setSaving(false);
    }
  };

  const check = async (kind: Kind) => {
    setChecking(kind);
    setChecks((prev) => ({ ...prev, [kind]: undefined }));
    try {
      const out = await adminApi.checkAi(kind);
      const text = kind === "speech"
        ? `Работает: ответ за ${secondsText(out.seconds)}`
        : `Работает: ответ за ${secondsText(out.seconds)}${out.reply ? ` — «${out.reply}»` : ""}`;
      setChecks((prev) => ({ ...prev, [kind]: { ok: true, text } }));
    } catch (err) {
      setChecks((prev) => ({ ...prev, [kind]: { ok: false, text: apiError(err, "Провайдер не ответил") } }));
    } finally {
      setChecking(null);
    }
  };

  const choice = (kind: Kind, title: string, hint: string, value: string, set: (v: string) => void, current: AiChoice) => (
    <div className={s.field}>
      <label className={s.fieldLabel} htmlFor={`ai-${kind}`}>{title}</label>
      <div className={s.toolbar}>
        <select id={`ai-${kind}`} className={s.select} value={value} onChange={(e) => set(e.target.value)} disabled={saving}>
          {current.options.map((o) => <option key={optionKey(o)} value={optionKey(o)}>{o.label}</option>)}
          {!current.options.some((o) => optionKey(o) === value) && <option value={value}>{current.model || "не выбрано"}</option>}
        </select>
        <button type="button" className={s.btn} disabled={dirty || saving || checking !== null || !current.ready}
          title={dirty ? "Сначала сохраните" : undefined} onClick={() => void check(kind)}>
          {checking === kind ? "Проверяем…" : "Проверить"}
        </button>
      </div>
      <p className={s.meta} role="status">
        {checks[kind]
          ? <span className={checks[kind]!.ok ? undefined : s.error}>{checks[kind]!.text}</span>
          : current.ready ? `Готово. ${hint}` : "Не настроено: нужен ключ провайдера."}
      </p>
    </div>
  );

  return (
    <section className={s.serverSetting} aria-labelledby="server-ai-title">
      <h3 id="server-ai-title" className={s.name}>ИИ: расшифровка и итоги встреч</h3>
      <p className={s.hint}>
        {saved.source === "env"
          ? "Сейчас ключи берутся из переменных окружения сервера. Сохраните здесь — и дальше они меняются только в этой панели."
          : "Настроено в этой панели. Ключи хранятся зашифрованными; после сохранения ключ целиком не показывается."}
      </p>

      <div className={`${s.field} ${s.aiKeys}`}>
        <span className={s.fieldLabel}>Cloudflare Workers AI</span>
        <label className={s.field}>
          <span className={s.meta}>Account ID</span>
          <input className={s.input} value={account} onChange={(e) => setAccount(e.target.value)} disabled={saving}
            spellCheck={false} autoComplete="off" maxLength={32} placeholder="32 символа: цифры и a–f" />
        </label>
        <label className={s.field}>
          <span className={s.meta}>API Token</span>
          <input className={s.input} type="password" value={token} onChange={(e) => setToken(e.target.value)} disabled={saving}
            spellCheck={false} autoComplete="new-password" maxLength={200}
            placeholder={saved.cloudflare.token_hint ? `Сохранён ${saved.cloudflare.token_hint} — пусто, чтобы не менять` : "Вставьте ключ"} />
        </label>
        {saved.cloudflare.token_unreadable && (
          <p className={s.error} role="alert">Сохранённый ключ не расшифровывается (сменился секрет сервера) — введите его заново.</p>
        )}
      </div>

      {choice("speech", "Распознавание речи", "Расшифровка записей встреч и голосовых сообщений.", speech, setSpeech, saved.speech)}
      {choice("chat", "Итоги встречи (языковая модель)", "Черновик итогов по расшифровке.", chat, setChat, saved.chat)}

      <div className={s.toolbar}>
        <button type="button" className={`${s.btn} ${s.btnPrimary}`} disabled={!canSave || saving} onClick={() => void save()}>
          {saving ? "Сохраняем…" : "Сохранить"}
        </button>
      </div>
      <p className={s.hint}>Звук встреч и голосовых уходит выбранному провайдеру распознавания, расшифровка — провайдеру итогов.</p>
      {error && <p className={s.error} role="alert">{error}</p>}
    </section>
  );
}
