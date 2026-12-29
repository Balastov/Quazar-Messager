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

const base = (code: string) => `/guest/${encodeURIComponent(code)}/chat`;

/** Чат Комнаты для гостя: сервер отдаёт только то, что написано от его входа до выхода. */
export const guestChatApi = {
  list: (code: string, me: GuestKey) => http.post<GuestMessage[]>(base(code), me).then((r) => r.data),
  send: (code: string, me: GuestKey, text: string, file?: { file: StarFile; key: string }) =>
    http.post<GuestMessage>(`${base(code)}/messages`, { ...me, text, file_id: file?.file.id ?? null, file_key: file?.key ?? "" })
      .then((r) => r.data),
  upload: (code: string, me: GuestKey, file: File, onProgress: (share: number) => void) =>
    http.post<{ file: StarFile; key: string }>(`${base(code)}/files`, file, {
      params: { name: file.name },
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "X-Guest-Identity": me.identity,
        "X-Guest-Secret": me.secret,
      },
      onUploadProgress: (e) => onProgress(e.total ? Math.min(1, e.loaded / e.total) : 0),
    }).then((r) => r.data),
  /** Короткая ссылка: файл открывается без входа, гость вышел — новой уже не получит. */
  fileLink: (code: string, me: GuestKey, fileId: string) =>
    http.post<{ url: string }>(`${base(code)}/files/${fileId}/link`, me).then((r) => `${http.defaults.baseURL ?? ""}${r.data.url}`),
};
