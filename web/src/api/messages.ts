import { http } from "./client";
import type { Message } from "./types";

export interface MessageReader {
  id: string; username: string; display_name: string; avatar_url: string | null; read_at: string;
}

/** Участник группы, который сообщение ещё не прочитал. */
export type MessageUnreader = Omit<MessageReader, "read_at">;

export interface MessageReaders {
  readers: MessageReader[];
  /** Нет у старого сервера. */
  unread?: MessageUnreader[];
}

const base = (chatId: string) => `/chats/${chatId}/messages`;

export const messagesApi = {
  readers: (chatId: string, messageId: string) =>
    http.get<MessageReaders>(`${base(chatId)}/${messageId}/readers`).then(r => r.data),
  pins: (chatId: string) => http.get<Message[]>(`/chats/${chatId}/pins`).then((r) => r.data),
  pin: (chatId: string, messageId: string) => http.put(`/chats/${chatId}/pins/${messageId}`),
  unpin: (chatId: string, messageId: string) => http.delete(`/chats/${chatId}/pins/${messageId}`),
  list: (chatId: string, beforeId?: string) =>
    http
      .get<Message[]>(base(chatId), {
        params: beforeId ? { before_id: beforeId } : undefined,
      })
      .then((r) => r.data),

  /** attachmentId — одно вложение или все картинки альбома. */
  /** clientId — метка отправки: повтор с той же меткой сервер не превращает во второе сообщение. */
  send: (chatId: string, payload: string, attachmentId?: string | string[], replyToId?: string, notificationMentions?: string[],
    clientId?: string, timeoutMs?: number) =>
    http
      .post<Message>(base(chatId), {
        payload,
        ...(Array.isArray(attachmentId) ? { attachment_ids: attachmentId } : { attachment_id: attachmentId }),
        reply_to_id: replyToId,
        notification_mentions: notificationMentions,
        ...(clientId ? { client_id: clientId } : {}),
      }, timeoutMs ? { timeout: timeoutMs } : undefined)
      .then((r) => r.data),

  /** Прежние версии исправленного сообщения, старые первыми (payload — как при отправке). */
  revisions: (chatId: string, messageId: string) =>
    http.get<{ payload: string; written_at: string }[]>(`${base(chatId)}/${messageId}/revisions`).then((r) => r.data),
  edit: (chatId: string, messageId: string, payload: string) =>
    http.patch<Message>(`${base(chatId)}/${messageId}`, { payload }).then((r) => r.data),

  /** Удалить у всех. */
  remove: (chatId: string, messageId: string) => http.delete(`${base(chatId)}/${messageId}`),

  /** Удалить у меня. */
  hide: (chatId: string, messageId: string) => http.post(`${base(chatId)}/${messageId}/hide`),

  react: (chatId: string, messageId: string, payload: string) =>
    http.put(`${base(chatId)}/${messageId}/reaction`, { payload }),

  unreact: (chatId: string, messageId: string) =>
    http.delete(`${base(chatId)}/${messageId}/reaction`),

  /** Сообщения с фото и голосовыми — для галереи, свежие первыми. */
  media: (chatId: string, beforeId?: string) =>
    http
      .get<Message[]>(`${base(chatId)}/media`, { params: beforeId ? { before_id: beforeId } : undefined })
      .then((r) => r.data),
};

export interface ScheduledMessage {
  id: string;
  chat_id: string;
  /** В личных чатах зашифрован (ENC2 — и для меня). */
  payload: string;
  reply_to_id: string | null;
  send_at: string;
  created_at: string;
}

export const scheduledApi = {
  list: (chatId: string) =>
    http.get<ScheduledMessage[]>(`/chats/${chatId}/scheduled`).then((r) => r.data),
  create: (chatId: string, payload: string, sendAt: Date, replyToId?: string, notificationMentions?: string[]) =>
    http
      .post<ScheduledMessage>(`/chats/${chatId}/scheduled`, {
        payload,
        send_at: sendAt.toISOString(),
        notification_mentions: notificationMentions,
        reply_to_id: replyToId,
      })
      .then((r) => r.data),
  cancel: (chatId: string, id: string) => http.delete(`/chats/${chatId}/scheduled/${id}`),
};

/** «Напомнить о сообщении»: в чате (kind chat) или в Спутнике / чате комнаты (kind star). */
export interface Reminder {
  id: string;
  kind: "chat" | "star";
  chat_id: string | null;
  star_id: string | null;
  channel_id: string | null;
  thread_id: string | null;
  message_id: string;
  remind_at: string;
  /** Только у Спутников (там нет сквозного шифрования): начало текста, «#канал», имя Звезды. */
  preview: string | null;
  place: string | null;
  star_name: string | null;
}

export type ReminderTarget =
  | { kind: "chat"; chatId: string; messageId: string }
  | { kind: "star"; starId: string; channelId: string; messageId: string };

export const remindersApi = {
  list: () => http.get<Reminder[]>("/reminders").then((r) => r.data),
  set: (target: ReminderTarget, at: Date) =>
    (target.kind === "chat"
      ? http.post<Reminder>("/reminders", {
        chat_id: target.chatId, message_id: target.messageId, remind_at: at.toISOString(),
      })
      : http.post<Reminder>("/reminders/star", {
        star_id: target.starId, channel_id: target.channelId, message_id: target.messageId, remind_at: at.toISOString(),
      })
    ).then((r) => r.data),
  cancel: (id: string) => http.delete(`/reminders/${id}`),
};
