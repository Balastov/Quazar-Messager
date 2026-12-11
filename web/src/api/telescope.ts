import { http } from "./client";

export type TelescopeSession = { connected: boolean; model: string };
export type TelescopeSummary = { id: string; title: string; linked: boolean };
export type TelescopePage = { chats: TelescopeSummary[]; has_more: boolean };
export type TelescopeChat = {
  id: string;
  title: string;
  parent_id: string | null;
  can_send: boolean;
  messages: { id: string; role: "user" | "assistant"; text: string }[];
};

const root = (starId: string) => `/stars/${encodeURIComponent(starId)}/telescope`;
const chat = (starId: string, chatId: string) => `${root(starId)}/chats/${encodeURIComponent(chatId)}`;

export const telescopeApi = {
  session: (starId: string, signal?: AbortSignal) =>
    http.get<TelescopeSession>(`${root(starId)}/session`, { signal }).then(({ data }) => data),
  signIn: (starId: string, password: string) =>
    http.post(`${root(starId)}/session`, { password }),
  signOut: (starId: string) => http.delete(`${root(starId)}/session`),
  list: (starId: string, page: number, browse: boolean, signal?: AbortSignal) =>
    http.get<TelescopePage>(`${root(starId)}/chats`, { params: { page, browse }, signal }).then(({ data }) => data),
  open: (starId: string, chatId: string) =>
    http.get<TelescopeChat>(chat(starId, chatId)).then(({ data }) => data),
  link: (starId: string, chatId: string) =>
    http.put(`${chat(starId, chatId)}/link`),
  send: (starId: string, chatId: string, parentId: string, text: string) =>
    http.post<TelescopeChat>(`${chat(starId, chatId)}/messages`, { parent_id: parentId, text }).then(({ data }) => data),
};
