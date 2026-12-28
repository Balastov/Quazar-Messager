import { useCallback, useEffect, useState } from "react";
import { Bot } from "lucide-react";
import { agentsApi, type AgentGrant, type AgentScope, type AgentStar } from "../../api/agents";
import { publicOrigin } from "../../platform/desktop";
import { useStarsStore } from "../../store/stars";
import { formatWhen } from "../../chat/when";
import Mark from "../constellation/Mark";
import { apiError } from "../constellation/rules";
import { agentPrompt, mcpServerUrl, timeLeft } from "./agentPrompt";
import s from "../SettingsView.module.css";
import a from "./Agents.module.css";

/**
 * «AI-агенты»: подключить Claude, ChatGPT или своего агента к рабочим Звёздам по промпту с кодом
 * и отключить подключённых. Агент действует от вашего имени — только в выбранных Звёздах и с выбранными правами.
 */
export default function AgentsSection() {
  const [stars, setStars] = useState<AgentStar[] | null>(null);
  const [scopes, setScopes] = useState<AgentScope[]>([]);
  const [chosenStars, setChosenStars] = useState<Set<string>>(new Set());
  const [chosenScopes, setChosenScopes] = useState<Set<string>>(new Set());
  const [grants, setGrants] = useState<AgentGrant[]>([]);
  const [code, setCode] = useState<{ code: string; expires_at: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(false);
  const [serverCopied, setServerCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Кто был подключён, когда выдали код: новый в списке — значит, агент обменял код.
  const [knownIds, setKnownIds] = useState<Set<string> | null>(null);
  const [connected, setConnected] = useState<string | null>(null);

  const reload = useCallback(() => agentsApi.list().then(setGrants).catch(() => undefined), []);
  // Обучение «AI-агенты» предлагается, когда есть рабочая Звезда, — список Звёзд нужен уже здесь.
  useEffect(() => {
    if (!useStarsStore.getState().loaded) void useStarsStore.getState().load().catch(() => {});
  }, []);
  useEffect(() => {
    if (!code || !knownIds) return;
    const fresh = grants.find((g) => !knownIds.has(g.id));
    if (fresh) {
      setCode(null);
      setKnownIds(null);
      setConnected(fresh.name);
    }
  }, [grants, code, knownIds]);
  useEffect(() => {
    agentsApi.options().then((o) => {
      setStars(o.stars);
      setScopes(o.scopes);
      setChosenStars(new Set(o.stars.map((x) => x.id)));
      setChosenScopes(new Set(o.scopes.filter((x) => x.default || x.required).map((x) => x.id)));
    }).catch((err) => setError(apiError(err)));
    void reload();
  }, [reload]);

  // Таймер кода; пока окно с кодом открыто — заодно ловим, что агент подключился.
  useEffect(() => {
    if (!code) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => void reload(), 5000);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [code, reload]);

  const toggle = (set: Set<string>, id: string, update: (next: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    update(next);
  };

  const getCode = async () => {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      setKnownIds(new Set(grants.map((g) => g.id)));
      setConnected(null);
      setCode(await agentsApi.createCode([...chosenStars], [...chosenScopes]));
      setNow(Date.now());
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const expired = !!code && Date.parse(code.expires_at) <= now;
  const prompt = code ? agentPrompt(publicOrigin(), code.code) : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
    } catch {
      window.prompt("Промпт для агента", prompt);
    }
  };
  const revoke = async (grant: AgentGrant) => {
    if (!window.confirm(`Отключить агента «${grant.name}»? Его ключ перестанет работать сразу.`)) return;
    await agentsApi.revoke(grant.id).catch((err) => setError(apiError(err)));
    void reload();
  };
  const label = (id: string) => scopes.find((x) => x.id === id)?.label ?? id;
  const server = mcpServerUrl(publicOrigin());
  const copyServer = async () => {
    try {
      await navigator.clipboard.writeText(server);
      setServerCopied(true);
    } catch {
      window.prompt("Адрес сервера Quazar", server);
    }
  };

  return (
    <>
      <section className={s.card} data-tour="agents-connector">
        <h3 className={s.sectionTitle}>ChatGPT и Claude: коннектор</h3>
        <p className={s.hint}>
          В обычном чате ChatGPT и Claude сами запросы не отправляют — подключите Quazar к ним как коннектор
          (MCP-сервер). Вот его адрес:
        </p>
        <pre className={a.prompt}>{server}</pre>
        <div className={s.rowBtns}>
          <button type="button" className={s.secondary} onClick={() => void copyServer()}>
            {serverCopied ? "Адрес скопирован" : "Скопировать адрес"}
          </button>
        </div>
        <ul className={a.steps}>
          <li><b>ChatGPT:</b> Настройки → «Приложения и коннекторы» → «Дополнительно» — включите режим разработчика,
            затем «Создать»: название Quazar, этот адрес, вход OAuth. В каждом новом чате включайте его: «+» →
            «Ещё» → «Режим разработчика» → Quazar.</li>
          <li><b>Claude:</b> «Настроить» → «Коннекторы» → «Добавить свой коннектор»: название Quazar и этот адрес.</li>
        </ul>
        <p className={s.hint}>
          Приложение откроет страницу Quazar «Разрешить» — там вы выберете рабочие Звёзды и права. Подключённый
          коннектор появится в списке ниже. Claude — любой тариф (на бесплатном один свой коннектор). ChatGPT
          — Business, Enterprise или Edu; на Plus и Pro коннектор только читает, на бесплатном его нет.
        </p>
      </section>

      <section className={s.card} data-tour="agents-intro">
        <h3 className={s.sectionTitle}>Подключить агента по промпту</h3>
        <p className={s.hint}>
          Для агентов, которые сами отправляют запросы в интернет: Claude Code, Codex, режим агента ChatGPT, свой
          скрипт. Агент сможет от вашего имени бронировать переговорные, звать людей, вести задачи и подводить итоги
          встреч в рабочих Звёздах. Отправьте ему промпт — он подключится сам. Личные чаты, контакты и настройки
          аккаунта агенту недоступны. ChatGPT и Claude в обычном чате так не подключатся — им нужен коннектор выше.
        </p>
        {stars && stars.length === 0 && (
          <p className={s.hint}>Агента можно пустить только в рабочие Звёзды, а вы пока не состоите ни в одной.</p>
        )}
        {stars && stars.length > 0 && !code && (
          <>
            <fieldset className={a.group} data-tour="agents-stars">
              <legend className={a.legend}>Где агент может действовать</legend>
              {stars.map((star) => (
                <label key={star.id} className={a.check}>
                  <input type="checkbox" checked={chosenStars.has(star.id)}
                    onChange={() => toggle(chosenStars, star.id, setChosenStars)} />
                  {star.name}
                </label>
              ))}
            </fieldset>
            <fieldset className={a.group} data-tour="agents-scopes">
              <legend className={a.legend}>Что ему можно</legend>
              {scopes.map((scope) => (
                <label key={scope.id} className={a.check}>
                  <input type="checkbox" checked={chosenScopes.has(scope.id)} disabled={scope.required}
                    onChange={() => toggle(chosenScopes, scope.id, setChosenScopes)} />
                  {scope.label}
                </label>
              ))}
            </fieldset>
            <div className={s.rowBtns}>
              <button type="button" className={s.primary} data-tour="agents-get-prompt" disabled={busy || chosenStars.size === 0} onClick={() => void getCode()}>
                Получить промпт
              </button>
            </div>
          </>
        )}
        {code && (
          <div className={a.promptCard}>
            <div className={a.promptHead}>
              <span>Промпт для агента</span>
              <span className={expired ? a.expired : a.timer}>
                {expired ? "Код истёк" : `Код работает ещё ${timeLeft(code.expires_at, now)}`}
              </span>
            </div>
            <pre className={expired ? `${a.prompt} ${a.promptExpired}` : a.prompt}>{prompt}</pre>
            <div className={s.rowBtns}>
              {!expired && (
                <button type="button" className={s.primary} onClick={() => void copy()}>
                  {copied ? "Скопировано — отправьте агенту" : "Скопировать промпт"}
                </button>
              )}
              <button type="button" className={s.secondary} onClick={() => (expired ? void getCode() : setCode(null))}>
                {expired ? "Новый код" : "Отмена"}
              </button>
            </div>
            <p className={s.hint}>Код одноразовый. Не публикуйте промпт: кто первым обменяет код, тот и получит доступ.</p>
          </div>
        )}
        {connected && <div className={s.statusOk}>✓ Агент «{connected}» подключился — он появился в списке ниже.</div>}
        {error && <div className={s.statusErr}>{error}</div>}
      </section>

      <section className={s.card} data-tour="agents-list">
        <h3 className={s.sectionTitle}>Подключённые агенты</h3>
        {grants.length === 0 && <p className={s.hint}>Пока никого.</p>}
        {grants.map((grant) => (
          <div key={grant.id} className={a.grant}>
            <div className={a.grantMain}>
              <span className={a.grantName}><Mark icon={Bot} /> {grant.name}{grant.connector ? " · коннектор" : ""}</span>
              <span className={s.hint}>
                {grant.stars.map((x) => x.name).join(", ")} · подключён {formatWhen(grant.created_at)}
                {grant.last_used_at ? ` · последний раз действовал ${formatWhen(grant.last_used_at)}` : " · ещё ничего не делал"}
              </span>
              <span className={s.hint}>{grant.scopes.map(label).join(" · ")}</span>
            </div>
            <button type="button" className={s.secondary} onClick={() => void revoke(grant)}>Отключить</button>
          </div>
        ))}
        <p className={s.hint}>
          Что агент сделал, видно в журнале Звезды; его сообщения подписаны «через AI-агента». «Выйти на других
          устройствах» и смена пароля отключают и агентов.
        </p>
      </section>
    </>
  );
}
