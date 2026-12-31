import { http } from "./client";
import type { Ticket } from "./support";
import type { TicketKind, TicketStatus } from "../support/ticket";

/** «Чёрная дыра» — только для владельцев ресурса. Остальным все адреса отвечают 404. */
export interface AdminStats {
  users: number;
  online: number;
  blocked: number;
  stars: number;
  chats: number;
  messages_today: number;
  open_reports: number;
  /** Обращения в поддержку, которые ещё никто не взял. */
  queued_tickets: number;
  /** Новости об обновлениях, которые ждут одобрения. */
  news_drafts?: number;
  /** Сообщения людей в обращениях, которые команда ещё не открывала. */
  unread_tickets?: number;
}

export interface RecordingTracksSettings {
  enabled: boolean;
  capture_unavailable_reason: string | null;
  transcription_unavailable_reason: string | null;
}

export interface AiModelOption { provider: string; model: string; label: string }
export interface AiChoice {
  provider: string;
  model: string;
  /** Ключ есть и модель из списка — можно пользоваться. */
  ready: boolean;
  options: AiModelOption[];
}
/** AI для расшифровки и итогов встреч (app/core/ai_providers.py). Ключ наружу — только «…a1b2». */
export interface AiSettings {
  /** server — настроено в панели; env — пока из переменных окружения сервера. */
  source: "server" | "env";
  cloudflare: { account_id: string; token_hint: string | null; token_unreadable: boolean };
  speech: AiChoice;
  chat: AiChoice;
}
export interface AiSettingsInput {
  /** api_token: пусто — не менять сохранённый ключ. */
  cloudflare: { account_id: string; api_token: string | null };
  speech: { provider: string; model: string };
  chat: { provider: string; model: string };
}

export interface AdminServerSettings {
  recording_tracks: RecordingTracksSettings;
  ai: AiSettings;
  stargazer?: StargazerSettings;
}

export type StargazerProviderId = "brovibe" | "openai" | "openrouter" | "deepseek";
export interface StargazerSettings {
  revision: number;
  primary: StargazerProviderId | null;
  backup: StargazerProviderId | null;
  providers: { id: StargazerProviderId; label: string; model: string; key_saved: boolean }[];
}
export interface StargazerSettingsInput {
  revision: number;
  primary: StargazerProviderId | null;
  backup: StargazerProviderId | null;
  providers: Partial<Record<StargazerProviderId, { model: string; api_key: string | null; remove_key: boolean }>>;
}

export type AdminPremiumKind = "trial" | "purchase" | "gift" | "superuser";
export type AdminNewsStatus = "draft" | "published" | "skipped" | "merged";
export interface AdminNews {
  version: string;
  status: AdminNewsStatus;
  title: string | null;
  changes: string[] | null;
  /** Версии, о которых рассказывает новость (несколько — объединённые черновики). */
  versions: string[];
  /** Текст сообщения так, как его получат люди. */
  payload: string;
  revision: number;
  created_at: string | null;
  updated_at: string | null;
  updated_by: string | null;
  published_at: string | null;
  published_by: string | null;
  merged_into: string | null;
  sent: number;
  total: number;
}
export interface NewsText { title: string; changes: string[] }

export interface AdminUser {
  id: string;
  username: string;
  first_name: string | null;
  last_name: string | null;
  /** У старых аккаунтов (времён входа по почте) номера может не быть. */
  phone: string | null;
  created_at: string | null;
  last_seen_at: string | null;
  is_superuser: boolean;
  /** Quazar Premium: trial / purchase / gift / superuser; null — нет. */
  premium_kind?: AdminPremiumKind | null;
  /** До какого момента; null при активном — бессрочный. */
  premium_until?: string | null;
  /** Подписка «Бизнес» — в том же виде, что и Premium. */
  business_kind?: AdminPremiumKind | null;
  business_until?: string | null;
  blocked_at: string | null;
  blocked_reason: string | null;
  online: boolean;
  /** Сейчас: в сети, отошёл (приложение открыто, но давно не трогали) или не в сети. */
  presence?: AdminPresence;
}

export type AdminPresence = "online" | "away" | "offline";

export interface AdminStar {
  id: string;
  name: string;
  kind: "gaming" | "work" | "guide";
  owner_id: string;
  owner_name: string | null;
  member_count: number;
  created_at: string;
  i_am_member: boolean;
}

export interface AdminReport {
  id: string;
  reporter: AdminUser | null;
  target: AdminUser | null;
  reason: string;
  comment: string | null;
  evidence: { sender: "me" | "them"; at: string; text: string }[];
  created_at: string;
  resolved_at: string | null;
}

export interface AdminTicket extends Ticket {
  recovery_login?: string | null;
  password_reset_at?: string | null;
  password_reset_allowed?: boolean;
  author: AdminUser | null;
  /** Сообщения автора, которых команда ещё не видела. */
  unread: number;
}

export interface AdminTicketMessage {
  id: string;
  /** user — автор обращения, bot — ответ команды или служебное сообщение бота. */
  sender: "user" | "bot";
  admin: AdminUser | null;
  payload: string;
  created_at: string;
  edited_at?: string | null;
  /** Свой текстовый ответ — можно исправить. */
  editable?: boolean;
}

export interface AdminTicketDetail extends AdminTicket {
  messages: AdminTicketMessage[];
}

export type TicketFilter = "open" | "all" | TicketStatus;

/** Журнал входов: login / login_failed / rejected / logout / revoked. label — по-русски, что и почему. */
export type AuthEventKind = "login" | "login_failed" | "rejected" | "logout" | "revoked" | "storage" | "agent";
export interface AuthEvent {
  id: string;
  at: string;
  event: AuthEventKind;
  reason: string | null;
  label: string;
  detail: string | null;
  session_id: string | null;
  ip: string | null;
  user_agent: string | null;
  /** web, desktop/2.8.0, android, ios; null — сборка до появления журнала. */
  client: string | null;
  path: string | null;
}
export interface AuthCount { event: AuthEventKind; reason: string | null; label: string; events: number; users: number }
export interface AuthSummary {
  days: number;
  keep_days: number;
  counts: AuthCount[];
  /** Входы, когда прежний вход на похожем устройстве ещё действовал: устройство потеряло его само. */
  lost_on_device: number;
  lost_on_device_users: number;
}

/** Посещение комнаты (Планеты): когда вошёл, вышел и чем закончился визит. */
export interface AdminRoomVisit {
  id: string;
  star_id: string;
  star_name: string;
  star_kind: "gaming" | "work" | "guide";
  channel_id: string;
  channel_name: string;
  joined_at: string;
  /** null — человек всё ещё в комнате. */
  left_at: string | null;
  end_reason: string | null;
  end_label: string;
  /** Причина от голосового сервера как есть (CLIENT_INITIATED, SIGNAL_CLOSE…). */
  end_detail: string | null;
  visitor: boolean;
}

/** Сеанс — один вход от начала до конца. state: active — действует, ended — завершён, lost — вероятно, потерян браузером. */
export interface AdminSession {
  id: string;
  device: string;
  method: string | null;
  client: string | null;
  ip: string | null;
  user_agent: string | null;
  started_at: string | null;
  last_seen_at: string | null;
  state: "active" | "ended" | "lost";
  ended_at: string | null;
  end_kind: "logout" | "revoked" | "cutoff" | "expired" | "lost" | null;
  end_label: string;
  /** Пометки со временем: восстановление из копии, новый вход на таком же устройстве, отказы сервера. */
  notes: { at: string | null; text: string }[];
}

/** Фраза ожидания Телескопа: показывается, пока AI готовит ответ. */
export type TelescopeWaitPhrase = { id: number; text: string };

/** Звук панели созвона (барабаны, гонг…): общий для всех Звёзд. */
export type AdminBoardSound = {
  id: string;
  name: string;
  emoji: string;
  description: string;
  url: string;
  /** Файл заменён, а у звука есть стандартный — можно вернуть. */
  can_reset: boolean;
};
export type BoardSoundFields = { name: string; emoji: string; description: string };

/** Оплата Quazar Premium в окне «Купить»: картинка QR-кода и подсказка. */
export type PremiumPaymentSettings = { qr_url: string | null; note: string };

export const adminApi = {
  premiumPayment: () => http.get<PremiumPaymentSettings>("/admin/premium-payment").then(r => r.data),
  setPremiumPaymentNote: (note: string) =>
    http.put<PremiumPaymentSettings>("/admin/premium-payment", { note }).then(r => r.data),
  uploadPremiumQr: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return http.put<PremiumPaymentSettings>("/admin/premium-payment/qr", form).then(r => r.data);
  },
  deletePremiumQr: () => http.delete<PremiumPaymentSettings>("/admin/premium-payment/qr").then(r => r.data),
  boardSounds: () => http.get<AdminBoardSound[]>("/admin/board-sounds").then(r => r.data),
  addBoardSound: (fields: BoardSoundFields, file: File) => {
    const form = new FormData();
    form.append("name", fields.name);
    form.append("emoji", fields.emoji);
    form.append("description", fields.description);
    form.append("file", file);
    return http.post<AdminBoardSound>("/admin/board-sounds", form).then(r => r.data);
  },
  editBoardSound: (id: string, fields: BoardSoundFields) =>
    http.put<AdminBoardSound>(`/admin/board-sounds/${encodeURIComponent(id)}`, fields).then(r => r.data),
  replaceBoardSoundFile: (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return http.put<AdminBoardSound>(`/admin/board-sounds/${encodeURIComponent(id)}/file`, form).then(r => r.data);
  },
  resetBoardSoundFile: (id: string) =>
    http.delete<AdminBoardSound>(`/admin/board-sounds/${encodeURIComponent(id)}/file`).then(r => r.data),
  deleteBoardSound: (id: string) => http.delete(`/admin/board-sounds/${encodeURIComponent(id)}`),
  telescopePhrases: () => http.get<TelescopeWaitPhrase[]>("/admin/telescope-phrases").then(r => r.data),
  addTelescopePhrase: (text: string) =>
    http.post<TelescopeWaitPhrase>("/admin/telescope-phrases", { text }).then(r => r.data),
  editTelescopePhrase: (id: number, text: string) =>
    http.put<TelescopeWaitPhrase>(`/admin/telescope-phrases/${id}`, { text }).then(r => r.data),
  deleteTelescopePhrase: (id: number) => http.delete(`/admin/telescope-phrases/${id}`),
  settings: () => http.get<AdminServerSettings>("/admin/settings").then(r => r.data),
  setRecordingTracks: (enabled: boolean) =>
    http.put<RecordingTracksSettings>("/admin/settings/recording-tracks", { enabled }).then(r => r.data),
  setAi: (value: AiSettingsInput) => http.put<AiSettings>("/admin/settings/ai", value).then(r => r.data),
  checkAi: (kind: "speech" | "chat") =>
    http.post<{ seconds: number; reply: string | null }>("/admin/settings/ai/check", { kind }).then(r => r.data),
  setStargazer: (value: StargazerSettingsInput) =>
    http.put<StargazerSettings>("/admin/settings/stargazer", value).then(r => r.data),
  checkStargazer: (provider: StargazerProviderId) =>
    http.post<{ ok: boolean }>(`/admin/settings/stargazer/${provider}/check`).then(r => r.data),
  sessions: (userId: string) => http.get<AdminSession[]>(`/admin/users/${userId}/sessions`).then((r) => r.data),
  roomVisits: (userId: string) => http.get<AdminRoomVisit[]>(`/admin/users/${userId}/room-visits`).then((r) => r.data),
  authEvents: (userId: string) => http.get<AuthEvent[]>(`/admin/users/${userId}/auth-events`).then((r) => r.data),
  authSummary: (days: number) => http.get<AuthSummary>("/admin/auth-summary", { params: { days } }).then((r) => r.data),
  news: () => http.get<{ items: AdminNews[]; recipients: number }>("/admin/news").then((r) => r.data),
  editNews: (version: string, text: NewsText, revision: number) =>
    http.put<AdminNews>(`/admin/news/${version}`, { ...text, revision }).then((r) => r.data),
  publishNews: (version: string, revision: number) =>
    http.post<AdminNews>(`/admin/news/${version}/publish`, { revision }).then((r) => r.data),
  skipNews: (version: string, revision: number) =>
    http.post<AdminNews>(`/admin/news/${version}/skip`, { revision }).then((r) => r.data),
  /** Пробная отправка себе — текст из редактора, даже несохранённый. */
  testNews: (version: string, text: NewsText) => http.post(`/admin/news/${version}/test`, { ...text, revision: 0 }),
  /** Сводка; 404 — не владелец ресурса. */
  me: () => http.get<AdminStats>("/admin/me").then((r) => r.data),
  /** Страница списка: новые сверху. */
  users: (params: { q?: string; filter?: "all" | "blocked" | "superusers"; offset?: number; limit?: number }) =>
    http.get<AdminUser[]>("/admin/users", { params }).then((r) => r.data),
  /** Весь список — страница за страницей, пока не придёт неполная. */
  allUsers: async (params: { q?: string; filter?: "all" | "blocked" | "superusers" }) => {
    const limit = 200;
    const all: AdminUser[] = [];
    for (;;) {
      const page = await adminApi.users({ ...params, offset: all.length, limit });
      all.push(...page);
      if (page.length < limit) return all;
    }
  },
  block: (userId: string, reason: string) =>
    http.post<AdminUser>(`/admin/users/${userId}/block`, { reason }).then((r) => r.data),
  unblock: (userId: string) => http.delete<AdminUser>(`/admin/users/${userId}/block`).then((r) => r.data),
  grant: (userId: string) => http.put<AdminUser>(`/admin/users/${userId}/superuser`).then((r) => r.data),
  revoke: (userId: string) => http.delete<AdminUser>(`/admin/users/${userId}/superuser`).then((r) => r.data),
  /** months: null — бессрочный. */
  grantPremium: (userId: string, months: number | null) =>
    http.put<AdminUser>(`/admin/users/${userId}/premium`, { months }).then((r) => r.data),
  grantBusiness: (userId: string, months: number | null) =>
    http.put<AdminUser>(`/admin/users/${userId}/business`, { months }).then((r) => r.data),
  revokeBusiness: (userId: string) => http.delete<AdminUser>(`/admin/users/${userId}/business`).then((r) => r.data),
  revokePremium: (userId: string) => http.delete<AdminUser>(`/admin/users/${userId}/premium`).then((r) => r.data),
  stars: (q: string) => http.get<AdminStar[]>("/admin/stars", { params: { q } }).then((r) => r.data),
  reports: (status: "open" | "all") =>
    http.get<AdminReport[]>("/admin/reports", { params: { status } }).then((r) => r.data),
  resolve: (reportId: string) => http.post(`/admin/reports/${reportId}/resolve`),
  /** days — созданные за последние N дней; без него — за всё время. */
  tickets: (status: TicketFilter, kind?: TicketKind, days?: number) =>
    http.get<AdminTicket[]>("/admin/tickets", { params: { status, kind, days } }).then((r) => r.data),
  /** Те же обращения, но все и с перепиской — файлом Excel. */
  exportTickets: (status: TicketFilter, kind?: TicketKind, days?: number) =>
    http
      .get<ArrayBuffer>("/admin/tickets/export", {
        params: { status, kind, days, tz: Intl.DateTimeFormat().resolvedOptions().timeZone },
        responseType: "arraybuffer",
      })
      .then((r) => new Uint8Array(r.data)),
  /** Открыть обращение: сообщения автора становятся прочитанными. */
  ticket: (ticketId: string) => http.get<AdminTicketDetail>(`/admin/tickets/${ticketId}`).then((r) => r.data),
  /** text — ответ или вложение «IMG2:/FILE1:» (attachmentIds — загруженные uploadTicketAttachment). */
  replyTicket: (ticketId: string, text: string, attachmentIds: string[] = []) =>
    http
      .post<AdminTicketDetail>(`/admin/tickets/${ticketId}/reply`, { text, attachment_ids: attachmentIds })
      .then((r) => r.data),
  editTicketReply: (ticketId: string, messageId: string, text: string) =>
    http.put<AdminTicketDetail>(`/admin/tickets/${ticketId}/messages/${messageId}`, { text }).then((r) => r.data),
  /** Зашифрованный файл к ответу — во вложения чата поддержки от имени бота. */
  uploadTicketAttachment: (ticketId: string, blob: Uint8Array) =>
    http
      .post<{ id: string; size: number }>(`/admin/tickets/${ticketId}/attachments`, blob, {
        headers: { "Content-Type": "application/octet-stream" },
      })
      .then((r) => r.data),
  setTicketStatus: (ticketId: string, status: TicketStatus) =>
    http.put<AdminTicketDetail>(`/admin/tickets/${ticketId}/status`, { status }).then((r) => r.data),
  assignPassword: (ticketId: string, password: string, confirmation: string) =>
    http.post<{ ticket: AdminTicketDetail; access_token: string | null }>(`/admin/tickets/${ticketId}/password`, {
      new_password: password, confirm_password: confirmation,
    }).then((r) => r.data),
  /** Зашифрованная картинка обращения (ключ — в самом обращении). */
  ticketAttachment: (ticketId: string, attachmentId: string) =>
    http
      .get<ArrayBuffer>(`/admin/tickets/${ticketId}/attachments/${attachmentId}`, { responseType: "arraybuffer" })
      .then((r) => new Uint8Array(r.data)),
};
