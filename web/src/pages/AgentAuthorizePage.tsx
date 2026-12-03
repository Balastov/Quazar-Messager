/**
 * «Разрешить» для ИИ-коннектора: ChatGPT, Claude или другое приложение открывает
 * /oauth/agent?response_type=code&client_id=…&redirect_uri=…&state=…&code_challenge=…&code_challenge_method=S256
 * (backend/app/core/agent_oauth.py).
 *
 * 1. Проверяем приложение и адрес возврата у сервера. Ошибка — показываем её и никуда не ведём.
 * 2. Не вошёл — на /auth; после входа вернём сюда же (auth/returnAfterLogin.ts).
 * 3. Человек выбирает рабочие Звёзды и права — как при подключении по промпту — и нажимает «Разрешить».
 *    Код выдаётся только по нажатию; «Отмена» возвращает в приложение с access_denied.
 *
 * Внутри чужого сайта (iframe) страница кнопок не показывает: иначе нажатие можно подстроить.
 */
import { useEffect, useMemo, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { agentsApi, type AgentScope, type AgentStar, type ConnectorRequest } from "../api/agents";
import { clearReturn, rememberReturn } from "../auth/returnAfterLogin";
import { useAuthStore } from "../store/auth";
import { apiErrorText } from "../utils/profile";
import s from "./AuthPage.module.css";
import a from "../components/settings/Agents.module.css";

type Check = { state: "checking" } | { state: "bad"; message: string } | { state: "ok"; name: string; host: string };

const CHALLENGE = /^[A-Za-z0-9_-]{43,128}$/;

function framed(): boolean {
  try { return window.top !== window.self; } catch { return true; }
}

/** Параметры из адреса; null — запрос составлен неверно (тогда никуда не ведём). */
export function readConnectorRequest(search: string): ConnectorRequest | null {
  const params = new URLSearchParams(search);
  const challenge = params.get("code_challenge") ?? "";
  const request: ConnectorRequest = {
    client_id: params.get("client_id") ?? "",
    redirect_uri: params.get("redirect_uri") ?? "",
    state: params.get("state"),
    code_challenge: challenge,
    code_challenge_method: "S256",
  };
  if (params.get("response_type") !== "code" || !request.client_id || !request.redirect_uri
    || params.get("code_challenge_method") !== "S256" || !CHALLENGE.test(challenge)) return null;
  return request;
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className={s.root}><div className={s.card}><div className={s.formCard}>
    <h2 className={s.formTitle}>{title}</h2>
    {children}
  </div></div></div>;
}

export default function AgentAuthorizePage() {
  const location = useLocation();
  const navigate = useNavigate();
  const token = useAuthStore(st => st.token);
  const user = useAuthStore(st => st.user);
  const logout = useAuthStore(st => st.logout);
  const request = useMemo(() => readConnectorRequest(location.search), [location.search]);
  const [check, setCheck] = useState<Check>({ state: "checking" });
  const [stars, setStars] = useState<AgentStar[] | null>(null);
  const [scopes, setScopes] = useState<AgentScope[]>([]);
  const [chosenStars, setChosenStars] = useState<Set<string>>(new Set());
  const [chosenScopes, setChosenScopes] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFrame = framed();

  useEffect(() => {
    if (!request) { setCheck({ state: "bad", message: "Ссылка для подключения составлена неверно. Начните подключение в приложении заново." }); return; }
    let active = true;
    agentsApi.connectorClient(request.client_id, request.redirect_uri)
      .then(r => { if (active) setCheck({ state: "ok", name: r.name, host: r.host }); })
      .catch(err => { if (active) setCheck({ state: "bad", message: apiErrorText(err, "Не удалось проверить приложение") }); });
    return () => { active = false; };
  }, [request]);

  useEffect(() => {
    if (!token) return;
    clearReturn();
    let active = true;
    agentsApi.options().then(o => {
      if (!active) return;
      setStars(o.stars);
      setScopes(o.scopes);
      setChosenStars(new Set(o.stars.map(x => x.id)));
      setChosenScopes(new Set(o.scopes.filter(x => x.default || x.required).map(x => x.id)));
    }).catch(err => { if (active) setError(apiErrorText(err, "Не удалось загрузить Звёзды")); });
    return () => { active = false; };
  }, [token]);

  if (inFrame) return <Shell title="Подключение к Quazar">
    <p className={s.lead}>Эту страницу нельзя открыть внутри другого сайта. Откройте её в отдельной вкладке.</p>
  </Shell>;
  if (check.state === "checking") return <Shell title="Подключение к Quazar"><p className={s.lead}>Проверяем…</p></Shell>;
  if (check.state === "bad" || !request) return <Shell title="Не получилось подключить">
    <p className={s.lead}>{check.state === "bad" ? check.message : "Ссылка составлена неверно."}</p>
  </Shell>;

  const { name, host } = check;
  if (!token) {
    rememberReturn(location.pathname + location.search, name);
    return <Navigate to="/auth" replace />;
  }

  const toggle = (set: Set<string>, id: string, update: (next: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id); else next.add(id);
    update(next);
  };
  const answer = async (allow: boolean) => {
    setBusy(true); setError(null);
    try {
      const { redirect_to } = await agentsApi.connectorAuthorize(request, allow
        ? { allow, star_ids: [...chosenStars], scopes: [...chosenScopes] } : { allow });
      window.location.assign(redirect_to);
    } catch (err) {
      setError(apiErrorText(err, "Не удалось подключить"));
      setBusy(false);
    }
  };
  const another = () => {
    rememberReturn(location.pathname + location.search, name);
    logout("switch_account");
    navigate("/auth", { replace: true });
  };

  return <Shell title={`${name} просит доступ к Quazar`}>
    <p className={s.lead}>
      {name} будет действовать от имени <b>{user?.display_name || user?.username}</b> — только в выбранных рабочих
      Звёздах и только с выбранными правами. После ответа вы вернётесь на <b>{host}</b>.
    </p>
    <p className={s.hint}>Личные чаты, контакты, телефон и настройки аккаунта приложению недоступны. Его сообщения подписаны
      «через ИИ-агента», действия видны в журнале Звезды. Отключить — Настройки → ИИ-агенты.</p>
    {stars === null && !error && <p className={s.hint}>Загружаем Звёзды…</p>}
    {stars && stars.length === 0 && <p className={s.lead}>
      ИИ-агента можно пустить только в рабочие Звёзды, а вы пока не состоите ни в одной.
    </p>}
    {stars && stars.length > 0 && <>
      <fieldset className={a.group}>
        <legend className={a.legend}>Где {name} может действовать</legend>
        {stars.map(star => <label key={star.id} className={a.check}>
          <input type="checkbox" checked={chosenStars.has(star.id)} onChange={() => toggle(chosenStars, star.id, setChosenStars)} />
          {star.name}
        </label>)}
      </fieldset>
      <fieldset className={a.group}>
        <legend className={a.legend}>Что ему можно</legend>
        {scopes.map(scope => <label key={scope.id} className={a.check}>
          <input type="checkbox" checked={chosenScopes.has(scope.id)} disabled={scope.required}
            onChange={() => toggle(chosenScopes, scope.id, setChosenScopes)} />
          {scope.label}
        </label>)}
      </fieldset>
    </>}
    {error && <div className={s.error} role="alert">{error}</div>}
    {stars && stars.length > 0 && <button type="button" className={s.submit} disabled={busy || chosenStars.size === 0}
      onClick={() => void answer(true)}>{busy ? "Подключаем…" : "Разрешить"}</button>}
    <button type="button" className={s.ghost} disabled={busy} onClick={() => void answer(false)}>Отмена</button>
    <button type="button" className={s.ghost} disabled={busy} onClick={another}>Другой аккаунт</button>
  </Shell>;
}
