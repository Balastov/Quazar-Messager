import { http } from "./client";

export type InboxKind =
  | "booking_invite"
  | "booking_cancelled"
  | "booking_soon"
  | "booking_started"
  /** Бронь изменили: тема, время или участники. */
  | "booking_changed"
  /** День серии не забронирован: комната была занята. */
  | "booking_busy"
  | "lfg_soon"
  | "mention"
  | "thread_reply"
  | "reminder"
  | "task_assigned"
  | "task_due";

/** Уведомление зелёного колокольчика. */
export interface InboxItem {
  id: string;
  kind: InboxKind | string;
  title: string;
  body: string;
  data: {
    star_id?: string; channel_id?: string; booking_id?: string; title?: string; starts_at?: string; ends_at?: string;
    chat_id?: string; message_id?: string; thread_id?: string | null; task_id?: string;
    /** Подключён AI-агент — открыть Настройки → «AI-агенты». */
    grant_id?: string;
  };
  created_at: string;
  read_at: string | null;
}

export interface InboxPage {
  items: InboxItem[];
  unread: number;
}

export const inboxApi = {
  list: (unreadOnly: boolean, cursor?: Pick<InboxItem, "id" | "created_at">) =>
    http.get<InboxPage>("/inbox", {
      params: { unread_only: unreadOnly, before: cursor?.created_at, before_id: cursor?.id },
    }).then((r) => r.data),
  read: (id: string) => http.post<{ unread: number }>(`/inbox/${id}/read`).then((r) => r.data),
  readAll: () => http.post<{ unread: number }>("/inbox/read-all").then((r) => r.data),
};
