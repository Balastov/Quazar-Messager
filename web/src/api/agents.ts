import { http } from "./client";

/** ИИ-агенты: подключение по промпту с одноразовым кодом (backend/app/core/agents.py). */
export interface AgentScope { id: string; label: string; default: boolean; required: boolean }
export interface AgentStar { id: string; name: string }
export interface AgentGrant {
  id: string;
  name: string;
  scopes: string[];
  stars: AgentStar[];
  created_at: string;
  last_used_at: string | null;
  /** Подключён как коннектор (ChatGPT, Claude — по OAuth), а не по промпту с кодом. */
  connector?: boolean;
}

/** С чем приложение-коннектор открыло страницу «Разрешить» (/oauth/agent). */
export interface ConnectorRequest {
  client_id: string;
  redirect_uri: string;
  state: string | null;
  code_challenge: string;
  code_challenge_method: "S256";
}

export const agentsApi = {
  options: () => http.get<{ stars: AgentStar[]; scopes: AgentScope[] }>("/agents/options").then((r) => r.data),
  createCode: (starIds: string[], scopes: string[]) =>
    http.post<{ code: string; expires_at: string }>("/agents/codes", { star_ids: starIds, scopes }).then((r) => r.data),
  list: () => http.get<AgentGrant[]>("/agents").then((r) => r.data),
  revoke: (id: string) => http.delete(`/agents/${id}`),
  /** Известно ли приложение и его адрес возврата: { name, host } или 400. */
  connectorClient: (clientId: string, redirectUri: string) =>
    http.get<{ name: string; host: string }>("/mcp/oauth/client", { params: { client_id: clientId, redirect_uri: redirectUri } })
      .then((r) => r.data),
  /** «Разрешить» или «Отмена»: куда вернуть браузер (с кодом или с access_denied). */
  connectorAuthorize: (request: ConnectorRequest, choice: { allow: boolean; star_ids?: string[]; scopes?: string[] }) =>
    http.post<{ redirect_to: string }>("/mcp/oauth/authorize", { ...request, ...choice }).then((r) => r.data),
};
