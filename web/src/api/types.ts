import type { ThemeId, ThemeMode } from "../styles/themes";
import type { StarEvent, WorkSchedule } from "./stars";
import type { RoomActivityEvent } from "./roomActivities";
import type { Pinned } from "./pinned";
import type { InboxItem } from "./inbox";

export type CallMedia = {
  audio: boolean;
  video: boolean;
};

export type CallPhase =
  | "idle"
  | "outgoing"
  | "incoming"
  | "connecting"
  | "active"
  | "ended";

export interface CallHistoryItem {
  id: string;
  chat_id: string;
  caller_id: string | null;
  callee_id: string | null;
  media: "audio" | "video" | "audio_video";
  status: string;
  started_at: string;
  answered_at: string | null;
  ended_at: string | null;
  duration_sec: number | null;
}

export interface IceServer {
  urls: string[] | string;
  username?: string | null;
  credential?: string | null;
}

// WebSocket events
export type WsEvent =
  | { type: "connection_test"; test_id: string; receipt_secret: string; title: string; body: string; recipient_user_id: string }
  | RoomActivityEvent
  | StarEvent
  | {
      type: "new_message";
      message_id: string;
      chat_id: string;
      sender_id: string;
      payload: string;
      status: string;
      timestamp: string;
      reply_to?: MessageReply | null;
      expires_at?: string | null;
      notification_mentions?: string[];
    }
  /** edited_at null — не правка текста, а новый статус обращения на его карточке. */
  | { type: "message_edited"; chat_id: string; message_id: string; payload: string; edited_at: string | null }
  /** Только владельцам ресурса: новое обращение, сообщение в нём или смена статуса. */
  | { type: "support_ticket"; ticket_id: string; status: string }
  /** Удалили у всех — или я сам «удалил у меня» на другом устройстве. */
  | { type: "message_deleted"; chat_id: string; message_id: string }
  /** payload null — реакцию сняли. В личных чатах payload зашифрован. */
  | { type: "message_reaction"; chat_id: string; message_id: string; user_id: string; payload: string | null }
  | { type: "typing"; chat_id: string; user_id: string }
  | { type: "message_status"; message_id: string; status: string; updated_by: string }
  /** Только автору сообщения: обновить приватный список прочитавших. */
  | { type: "message_read"; chat_id: string; message_id: string }
  /** Только этому получателю (включая его другие устройства). */
  | { type: "message_read_ack"; message_ids: string[] }
  /** Я прочитал чат до этого момента (на любом своём устройстве). */
  | { type: "chat_read"; chat_id: string; read_up_to: string }
  | { type: "key_changed"; user_id: string; public_key: string; updated_at: string }
  | { type: "key_archive" }
  /** Моё другое устройство уже вошло, но просит ключ переписки. */
  | { type: "device_key_request"; id: string; receiver_public_key: string; device_name: string; expires_at: string;
      /** Хэш числа нового устройства (сверка числом); null — старая версия со сверкой кодом. */
      commitment?: string | null; created_at?: string }
  /** Запрос ключей занят другим экраном или отменён. */
  | { type: "device_key_request_closed"; id: string }
  /** Второе устройство ответило по запросу ключей — пора проверить его, не дожидаясь опроса. */
  | { type: "device_key_request_changed"; id: string }
  /** Собеседник (или я на другом устройстве) сменил имя или никнейм. */
  | { type: "user_updated"; user: User }
  | {
      type: "call_invite";
      call_id: string;
      chat_id: string;
      caller_id: string;
      callee_id: string;
      media: CallMedia;
    }
  | {
      type: "call_ringing";
      call_id: string;
      chat_id: string;
      callee_id: string;
      media: CallMedia;
    }
  | {
      type: "call_accept";
      call_id: string;
      chat_id: string;
      accepted_by: string;
    }
  | {
      type: "call_reject";
      call_id: string;
      chat_id: string;
      rejected_by: string;
      reason?: string;
    }
  | {
      type: "call_hangup";
      call_id: string;
      chat_id: string;
      ended_by: string;
      reason?: string;
    }
  | { type: "call_offer"; call_id: string; sdp: RTCSessionDescriptionInit; from_user_id: string }
  | { type: "call_answer"; call_id: string; sdp: RTCSessionDescriptionInit; from_user_id: string }
  | {
      type: "call_ice";
      call_id: string;
      candidate: RTCIceCandidateInit | null;
      from_user_id: string;
    }
  | {
      type: "call_unavailable";
      call_id: string;
      chat_id: string;
      callee_id: string;
      reason?: string;
    }
  | {
      type: "call_busy";
      call_id: string;
      chat_id: string;
      callee_id: string;
    }
  | { type: "call_error"; error: string; call_id?: string; detail?: string }
  /** Собеседник потерял связь с сервером / вернулся. */
  | { type: "call_reconnecting"; call_id: string; user_id: string }
  | { type: "call_reconnected"; call_id: string; user_id: string }
  /** Ответ на call_resume после переподключения. */
  | { type: "call_resumed"; call_id: string }
  | { type: "call_resume_failed"; call_id: string }
  /** Личный фон приложения сменили (в том числе на другом устройстве). */
  | { type: "user_background"; background_url: string | null }
  /** Общий фон чата сменил кто-то из участников. */
  | { type: "chat_background"; chat_id: string; background: string | null; changed_by: string }
  /** Исчезающие сообщения включили / выключили / поменяли срок. */
  | { type: "chat_ttl"; chat_id: string; ttl_seconds: number | null; changed_by: string }
  /** Я заблокировал или разблокировал кого-то (в том числе на другом устройстве). */
  | {
      type: "blocks_changed";
      user_id: string;
      blocked: boolean;
      full?: boolean;
      calls?: boolean;
      dm?: boolean;
      satellites?: boolean;
      rooms?: boolean;
    }
  /** Закреплённые чаты или контакты поменялись (в том числе на другом устройстве). */
  | { type: "pins_changed"; pins: Pinned }
  /** Новое уведомление в колокольчике и сколько теперь непрочитанных. */
  | { type: "inbox_new"; notification: InboxItem; unread: number }
  /** Прочитали (на этом или другом устройстве): ids — какие, null — все. */
  | { type: "inbox_read"; ids: string[] | null; unread: number }
  /** Сервер убрал уведомления старше 10 календарных дней. */
  | { type: "inbox_removed"; ids: string[]; unread: number }
  /** Мои отложенные сообщения в чате изменились (запланировал, отменил, отправилось). */
  | { type: "scheduled_changed"; chat_id: string }
  /** Пора напомнить о сообщении. */
  | { type: "reminder"; reminder_id: string; chat_id: string; message_id: string }
  /** Мои напоминания изменились (поставил, отменил, сработало) — на любом устройстве. */
  | { type: "reminders_changed" }
  /** Собеседник по звонку включил/выключил камеру или показ экрана. */
  | { type: "call_media"; call_id: string; video: boolean; screen: boolean; screen_audio?: boolean; from_user_id: string }
  /** Мой рабочий график сменили (в том числе на другом устройстве). */
  | { type: "my_work_schedule"; schedule: WorkSchedule | null }
  /** Закреплённые в чате изменились. */
  | { type: "chat_pins"; chat_id: string; message_ids: string[] }
  /** Мой уровень уведомлений сменили (в том числе на другом устройстве). */
  | {
      type: "notify_setting";
      scope: "chat" | "star" | "channel";
      target_id: string;
      level: "all" | "mentions" | "none" | null;
      muted_until: string | null;
    }
  | { type: "pong" };

// Re-export existing domain types from the previous types file content
export interface User {
  id: string;
  /** Никнейм латиницей — для @упоминаний и поиска. */
  username: string;
  /** null — скрыт: человек не разрешил находить себя по номеру. Свой виден всегда. */
  phone: string | null;
  first_name?: string | null;
  last_name?: string | null;
  /** «Имя Фамилия» или никнейм, если имя не указано. */
  display_name?: string;
  /** Только у себя (GET /users/me). */
  email?: string | null;
  /** Только у себя: можно ли найти по номеру; null — ещё не выбирал (спросим окном). */
  phone_discoverable?: boolean | null;
  /** Только у себя: последняя показанная тема (её же читают клиенты без веток тем). */
  theme?: ThemeId;
  /** Только у себя: светлая / тёмная / как в системе. */
  theme_mode?: ThemeMode;
  /** Только у себя: последняя тема в светлой и тёмной ветке; null — ещё не выбирали. */
  theme_light?: ThemeId | null;
  theme_dark?: ThemeId | null;
  phone_verified_at?: string | null;
  /** Нет пароля (аккаунт через Яндекс ID) — важные действия подтверждаются через Яндекс. */
  has_password?: boolean;
  avatar_url: string | null;
  created_at: string;
  /** Официальный аккаунт Квазара (Quazar_Admin_bot) — зелёный значок у имени. */
  is_official?: boolean;
  /** Quazar Premium — зелёная звезда-контур у имени, видна всем. */
  is_premium?: boolean;
  /** Только у себя: состояние Quazar Premium. */
  premium?: PremiumState | null;
  /** Подписка «Бизнес»: с ней создают «Путеводные». Отдельная от Premium. */
  business?: PremiumState | null;
}

export interface PremiumState {
  active: boolean;
  /** trial — пробный, purchase — купленный, gift — выдан, superuser — у владельцев ресурса. */
  kind: "trial" | "purchase" | "gift" | "superuser" | null;
  /** Бессрочный. */
  forever: boolean;
  until: string | null;
}

export interface ChatMember {
  user: User;
  role: string;
  joined_at: string;
}

export interface Chat {
  id: string;
  /** saved — «Записная книжка», чат с самим собой; support — с Quazar_Admin_bot, без E2E. */
  type: "direct" | "group" | "saved" | "support" | "news";
  name: string | null;
  created_at: string;
  /** Последнее сообщение / звонок / создание чата. */
  last_activity_at?: string | null;
  /** Общий фон: «IMG1:{…}», в личных чатах — зашифрованный ENC2. null — фон приложения. */
  background?: string | null;
  /** Исчезающие сообщения: сколько секунд живёт новое (null — не исчезают). */
  ttl_seconds?: number | null;
  members: ChatMember[];
  /** Только в списке чатов: последнее сообщение (в сторе уже расшифровано). */
  last_message?: Message | null;
  /** Только в списке чатов: сколько сообщений собеседников я ещё не прочитал. */
  unread_count?: number;
  unread_mentions?: number;
}

/** Цитата в ответе. В сторе payload уже расшифрован. */
export interface MessageReply {
  id: string;
  sender_id: string | null;
  payload: string;
}

/** Реакция участника. В сторе payload — уже расшифрованный эмодзи. */
export interface MessageReaction {
  user_id: string;
  payload: string;
}

export interface Message {
  id: string;
  chat_id: string;
  sender_id: string | null;
  payload: string;
  status: "sent" | "delivered" | "read";
  read_by_me?: boolean;
  created_at: string;
  edited_at?: string | null;
  /** Исчезающее сообщение: когда пропадёт у всех. */
  expires_at?: string | null;
  reply_to?: MessageReply | null;
  reactions?: MessageReaction[];
  /** Только в сторе: сообщение переслано — от кого (из зашифрованной обёртки «FWD1:»). */
  forwarded_from?: string | null;
  /** Превью первой ссылки (собрал отправитель, пришло внутри сообщения). */
  link_preview?: import("../chat/linkPreview").LinkPreview | null;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
}
