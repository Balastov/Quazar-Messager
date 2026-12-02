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
}

export const agentsApi = {
  options: () => http.get<{ stars: AgentStar[]; scopes: AgentScope[] }>("/agents/options").then((r) => r.data),
  createCode: (starIds: string[], scopes: string[]) =>
    http.post<{ code: string; expires_at: string }>("/agents/codes", { star_ids: starIds, scopes }).then((r) => r.data),
  list: () => http.get<AgentGrant[]>("/agents").then((r) => r.data),
  revoke: (id: string) => http.delete(`/agents/${id}`),
};
