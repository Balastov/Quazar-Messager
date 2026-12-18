import axios from "axios";
import { http } from "./client";

/** Меню «Перегенерировать», как в OWUI: ещё раз, больше деталей, меньше деталей. */
export type RegenerateMode = "retry" | "details" | "concise";
export type TelescopeSession = { connected: boolean; model: string };
export type TelescopeModel = { id: string; name: string; owned_by?: string };
/** linked — папку создали в Телескопе: её видно, даже пока в ней нет подключённых чатов. */
export type TelescopeFolder = { id: string; name: string; parent_id?: string | null; linked?: boolean };
export type TelescopeSummary = { id: string; title: string; linked: boolean; folder_id?: string | null };
export type TelescopePage = { chats: TelescopeSummary[]; has_more: boolean };
export type TelescopeFileStatus = "processing" | "ready" | "failed";
export type TelescopeQuestion = {
  id: string;
  header: string;
  question: string;
  options: { label: string; description: string }[];
  allow_other: boolean;
};
export type TelescopePrompt = {
  message_id: string;
  call_id: string;
  questions: TelescopeQuestion[];
};
export type TelescopeAnswer = { type: "option"; option_index: number } | { type: "other"; text: string };
export type TelescopeChat = {
  id: string;
  title: string;
  folder_id?: string | null;
  parent_id: string | null;
  can_send: boolean;
  question?: TelescopePrompt | null;
  generating?: boolean;
  generation_failed?: boolean;
  messages: {
    id: string;
    role: "user" | "assistant";
    model?: string | null;
    text: string;
    files?: string[];
    results?: { id: string; name: string }[];
  }[];
};

/** Штраф за неверные пароли OWUI: срок показываем отдельно, фирменным зелёным. */
export type TelescopePenalty = { text: string; penalty: string; retryAt: Date };

export function signInPenalty(error: unknown): TelescopePenalty | null {
  if (!axios.isAxiosError(error)) return null;
  const detail = error.response?.data?.detail;
  if (!detail || typeof detail !== "object" || typeof detail.penalty !== "string"
    || typeof detail.text !== "string" || typeof detail.retry_at !== "string") return null;
  const retryAt = new Date(detail.retry_at);
  return Number.isNaN(retryAt.getTime()) ? null : { text: detail.text, penalty: detail.penalty, retryAt };
}

const root = (starId: string) => `/stars/${encodeURIComponent(starId)}/telescope`;
const chat = (starId: string, chatId: string) => `${root(starId)}/chats/${encodeURIComponent(chatId)}`;

export const telescopeApi = {
  session: (starId: string, signal?: AbortSignal) =>
    http.get<TelescopeSession>(`${root(starId)}/session`, { signal }).then(({ data }) => data),
  signIn: (starId: string, password: string, remember: boolean = false) =>
    http.post(`${root(starId)}/session`, { password, remember }),
  signOut: (starId: string) => http.delete(`${root(starId)}/session`),
  list: (starId: string, page: number, browse: boolean, folderId: string | null, signal?: AbortSignal) =>
    http.get<TelescopePage>(`${root(starId)}/chats`, {
      params: { page, browse, folder_id: browse ? folderId : undefined }, signal,
    }).then(({ data }) => data),
  /** Фразы, которые сменяют друг друга, пока ИИ готовит ответ (справочник «Чёрной дыры»). */
  phrases: (starId: string, signal?: AbortSignal) =>
    http.get<string[]>(`${root(starId)}/phrases`, { signal }).then(({ data }) => data),
  folders: (starId: string, signal?: AbortSignal) =>
    http.get<TelescopeFolder[]>(`${root(starId)}/folders`, { signal }).then(({ data }) => data),
  models: (starId: string, signal?: AbortSignal) =>
    http.get<TelescopeModel[]>(`${root(starId)}/models`, { signal }).then(({ data }) => data),
  open: (starId: string, chatId: string, signal?: AbortSignal) =>
    http.get<TelescopeChat>(chat(starId, chatId), { signal }).then(({ data }) => data),
  link: (starId: string, chatId: string) =>
    http.put(`${chat(starId, chatId)}/link`),
  download: (starId: string, chatId: string, messageId: string, fileId: string) =>
    http.get<Blob>(
      `${chat(starId, chatId)}/messages/${encodeURIComponent(messageId)}/results/${encodeURIComponent(fileId)}/download`,
      { responseType: "blob" },
    ).then(({ data }) => data),
  upload: (starId: string, chatId: string, file: File, signal: AbortSignal) =>
    http.post<{ receipt: string; name: string }>(`${chat(starId, chatId)}/files`, file, {
      headers: { "Content-Type": "application/octet-stream", "X-Quazar-Filename": encodeURIComponent(file.name) },
      signal,
    }).then(({ data }) => data),
  fileStatus: (starId: string, chatId: string, receipt: string, signal: AbortSignal) =>
    http.post<{ status: TelescopeFileStatus }>(`${chat(starId, chatId)}/files/status`, { receipt }, { signal })
      .then(({ data }) => data.status),
  send: (starId: string, chatId: string, parentId: string, text: string, modelId: string | undefined,
    attachments: string[] = []) =>
    http.post<TelescopeChat>(`${chat(starId, chatId)}/messages`, {
      parent_id: parentId, text, model_id: modelId, attachments,
    })
      .then(({ data }) => data),
  /** Новый вариант последнего ответа (как меню «Перегенерировать» в OWUI). */
  regenerate: (starId: string, chatId: string, messageId: string, mode: RegenerateMode, modelId: string | undefined) =>
    http.post<TelescopeChat>(`${chat(starId, chatId)}/regenerate`, { message_id: messageId, mode, model_id: modelId })
      .then(({ data }) => data),
  /** Новый чат: OWUI создаёт переписку по первому сообщению и сам придумывает название. */
  create: (starId: string, text: string, modelId: string | undefined, folderId: string | null) =>
    http.post<TelescopeChat>(`${root(starId)}/chats`, { text, model_id: modelId, folder_id: folderId ?? undefined })
      .then(({ data }) => data),
  createFolder: (starId: string, name: string, parentId: string | null = null) =>
    http.post<TelescopeFolder>(`${root(starId)}/folders`, { name, parent_id: parentId ?? undefined })
      .then(({ data }) => data),
  answer: (starId: string, chatId: string, prompt: TelescopePrompt, answers: Record<string, TelescopeAnswer>) =>
    http.post<TelescopeChat>(`${chat(starId, chatId)}/questions/answer`, {
      message_id: prompt.message_id, call_id: prompt.call_id, answers,
    }).then(({ data }) => data),
};
