import { http } from "./client";
import type { StarFile } from "./stars";

/** Кто я для сервера: гость без аккаунта показывает ключ из ответа на вход. */
export interface GuestKey {
  identity: string;
  secret: string;
}

export interface GuestMessage {
  id: string;
  author: string;
  mine: boolean;
  bot: boolean;
  text: string;
  file: StarFile | null;
  reply_to: { author: string; text: string } | null;
  created_at: string;
  edited_at: string | null;
}

/** Откуда чат берёт переписку: гость и ученик «Путеводной» ходят на сервер по-разному. */
export interface ChatSource {
  /** Последняя страница; before — то, что было раньше этого времени. */
  list: (before?: string) => Promise<{ messages: GuestMessage[]; more: boolean }>;
  send: (text: string, file?: { file: StarFile; key: string }) => Promise<GuestMessage>;
  upload: (file: File, onProgress: (share: number) => void) => Promise<{ file: StarFile; key: string }>;
  /** Короткая ссылка: файл открывается без входа; потерял доступ — новой уже не получит. */
  fileLink: (fileId: string) => Promise<string>;
  /** Где помнить, что уже прочитано (localStorage); нет — помним, пока открыта страница. */
  seenKey?: string;
}

function chatSource(base: string, me: GuestKey, room: { channel_id?: string }) {
  return {
    send: (text: string, file?: { file: StarFile; key: string }) =>
      http.post<GuestMessage>(`${base}/messages`, { ...me, ...room, text, file_id: file?.file.id ?? null, file_key: file?.key ?? "" })
        .then((r) => r.data),
    upload: (file: File, onProgress: (share: number) => void) =>
      http.post<{ file: StarFile; key: string }>(`${base}/files`, file, {
        params: { name: file.name, ...room },
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          "X-Guest-Identity": me.identity,
          "X-Guest-Secret": me.secret,
        },
        onUploadProgress: (e) => onProgress(e.total ? Math.min(1, e.loaded / e.total) : 0),
      }).then((r) => r.data),
    fileLink: (fileId: string) =>
      http.post<{ url: string }>(`${base}/files/${fileId}/link`, { ...me, ...room }).then((r) => `${http.defaults.baseURL ?? ""}${r.data.url}`),
  };
}

/** Чат Комнаты для гостя: сервер отдаёт только то, что написано от его входа до выхода. */
export function guestSource(code: string, me: GuestKey): ChatSource {
  const base = `/guest/${encodeURIComponent(code)}/chat`;
  return {
    ...chatSource(base, me, {}),
    list: () => http.post<GuestMessage[]>(base, me).then((r) => ({ messages: r.data, more: false })),
  };
}

/** Переписка ученика в его Комнате: вся, что ему открыта, — и между встречами тоже. */
export function personSource(code: string, me: GuestKey, channelId: string): ChatSource {
  const base = `/person/${encodeURIComponent(code)}/chat`;
  return {
    ...chatSource(base, me, { channel_id: channelId }),
    list: (before) => http.post<{ messages: GuestMessage[]; more: boolean }>(base, { ...me, channel_id: channelId, before: before ?? null })
      .then((r) => r.data),
    seenKey: `quazar-visit-seen:${channelId}`,
  };
}
