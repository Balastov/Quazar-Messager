import { http } from "./client";
import type { RegenerateMode } from "./telescope";
import { publicOrigin } from "../platform/desktop";
import type { LinkPreview } from "../chat/linkPreview";

/** guide — «Путеводная»: учитель и Комнаты учеников (см. api/guide.ts). */
export type StarKind = "gaming" | "work" | "guide";
export type StarRole = "owner" | "admin" | "moderator" | "member";
/**
 * Моя роль в Звезде. visitor — не участник: открыл гостевую ссылку в Комнату под своим аккаунтом
 * и видит только её, пока ссылка действует.
 */
export type MyStarRole = StarRole | "visitor";
export type ChannelKind = "satellite" | "planet";
export type RoomKind = "coworking" | "meeting" | "smoking" | "kitchen" | "custom" | "lobby";
/** Вход в Планету: свободный, по приглашениям (стучаться) или личный кабинет (Звёзды «Работа»). */
/** gathering — временная комната «Сбора группы» (её не выбирают в настройках комнаты). */
export type RoomAccess = "open" | "invite" | "personal" | "gathering";
export type StarPerm =
  | "invite"
  | "delete_messages"
  | "kick"
  | "manage_channels"
  | "voice_moderate"
  | "edit_map"
  | "admit";

export interface StarUser {
  id: string;
  username: string;
  display_name?: string;
  pseudonym?: string | null;
  account_display_name?: string;
  pseudonym_star_id?: string | null;
  pseudonym_version?: number;
  avatar_url: string | null;
  /** Quazar Premium — зелёная звезда-контур у имени. */
  is_premium?: boolean;
}

export interface StarMember {
  user: StarUser;
  role: StarRole;
  joined_at: string;
  /** Свои роли-подписи (StarTag.id). */
  tag_ids?: string[];
  /** В тайм-ауте до этого момента. */
  timeout_until?: string | null;
  /** Свой рабочий график (приходит, только если в Звезде включено рабочее время). */
  work_schedule?: WorkSchedule | null;
}

/** Рабочий график: дни 1..7 (пн = 1), время «ЧЧ:ММ», часовой пояс IANA. end < start — смена через полночь. */
export interface WorkSchedule {
  days: number[];
  start: string;
  end: string;
  tz: string;
}

export type DoorSignKind = "dnd" | "welcome" | "away" | "custom";

/** Повтор брони — как в календаре (backend/app/core/recurrence.py). */
export interface RepeatRule {
  freq: "daily" | "weekly" | "monthly";
  interval?: number;
  /** Для weekly: 0 — понедельник … 6 — воскресенье. */
  weekdays?: number[];
  /** Для monthly: того же числа, в тот же N-й день недели или в последний такой день недели. */
  monthly?: "day" | "weekday" | "last_weekday";
  /** Последний день серии «ГГГГ-ММ-ДД» (включительно). */
  until?: string | null;
  /** Сколько встреч всего. */
  count?: number | null;
}

/** Бронь переговорной. */
export interface StarBooking {
  id: string;
  channel_id: string;
  title: string;
  starts_at: string;
  ends_at: string;
  created_by: string | null;
  attendees: string[];
  /** Встреча повторяющейся серии. */
  series_id?: string | null;
  repeat?: RepeatRule | null;
  /** «Записывать встречу»: запись включится сама, когда встреча начнётся. */
  record?: boolean;
  /** Когда напоминать, минуты до начала; null — как обычно (constellation/remind.ts). */
  remind?: number[] | null;
  /** Повестка: текст с разметкой и чек-листами «- [ ]»; версия растёт с каждой правкой. */
  agenda?: string;
  agenda_version?: number;
  agenda_updated_by?: string | null;
  agenda_updated_at?: string | null;
}

export interface BookingRequest {
  title: string;
  starts_at: string;
  ends_at: string;
  attendees: string[];
  repeat?: RepeatRule | null;
  /** Часовой пояс, в котором повторяется встреча. */
  tz?: string;
  /** Комната занята в часть дней серии — забронировать остальные. */
  skip_busy?: boolean;
  /** «Записывать встречу» (по умолчанию на сервере — да). */
  record?: boolean;
  /** Когда напоминать, минуты до начала; null — как обычно. */
  remind?: number[] | null;
  /** Повестка; у серии — с неё начинается каждая встреча. */
  agenda?: string;
}

/** Ответ 409 на серию: в какие дни комната занята. */
export interface BookingBusy {
  message: string;
  busy: { starts_at: string; ends_at: string; title: string; who: string | null }[];
  free: number;
}

export type CancelScope = "one" | "following" | "all";

/** Видео в Спутнике: размеры, длительность (0 — неизвестна), есть ли обложка (fileThumb). */
export interface StarVideo {
  w: number;
  h: number;
  dur: number;
  thumb: boolean;
}

/** Файл в сообщении Спутника. */
export interface StarFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  video?: StarVideo | null;
}

/** Закладка Спутника: ссылка (url) или отправленный в Звезду файл (file). */
export interface StarBookmark {
  id: string;
  channel_id: string;
  title: string;
  url: string | null;
  file: StarFile | null;
  emoji: string | null;
  created_by: string | null;
  created_at: string;
}

/** Заметки Спутника — вики-страница в markdown; version 0 — ещё не писали. */
export interface StarNote {
  channel_id: string;
  text: string;
  version: number;
  updated_by: StarUser | null;
  updated_at: string | null;
  can_edit: boolean;
}

export interface StarNoteRevision {
  version: number;
  author: StarUser | null;
  created_at: string;
  length: number;
  text?: string;
}

export interface BookmarkBody {
  title: string;
  url?: string | null;
  file_id?: string | null;
  emoji?: string | null;
}

/** Файл в разделе «Файлы» Звезды. */
export interface StarFileItem extends StarFile {
  channel_id: string;
  message_id: string | null;
  uploader: StarUser | null;
  /** Загрузил гость Комнаты: как он подписан. */
  uploader_name?: string | null;
  created_at: string;
  /** Можно удалить: свой файл или есть право удалять чужие сообщения. */
  can_delete?: boolean;
}

export interface StarFilesPage {
  files: StarFileItem[];
  used_bytes: number;
  quota_bytes: number;
  /** Сколько всего файлов подходит под фильтр — для страниц. */
  total?: number;
}

export type StarFilesSort = "date" | "size" | "type";

/** Входящий вебхук (интеграция) Спутника. */
export interface StarWebhook {
  id: string;
  channel_id: string;
  name: string;
  kind: WebhookKind;
  token: string;
  created_at: string;
  last_used_at: string | null;
  last_error: string | null;
}

export type WebhookKind = "auto" | "github" | "gitlab" | "jira" | "grafana" | "alertmanager" | "generic";

/** Адрес, который вставляют в настройки внешнего сервиса. */
export function webhookUrl(hook: Pick<StarWebhook, "id" | "token">): string {
  return `${publicOrigin()}/api/hooks/${hook.id}/${hook.token}`;
}

/** Гостевая ссылка в комнату. */
export interface GuestLink {
  id: string;
  code: string;
  channel_id: string;
  created_by: string | null;
  created_at: string;
  expires_at: string;
  uses: number;
}

export function guestLinkUrl(code: string): string {
  return `${publicOrigin()}/guest/${code}`;
}

export interface StarAcks {
  acked: StarUser[];
  pending: StarUser[];
}

/** Кто прочитал сообщение ленты или ветки и кто ещё нет (без времени — отметка одна на канал). */
export interface StarReaders {
  read: StarUser[];
  unread: StarUser[];
}

/** Отметки «прочитано до» всех, кто видит канал: по ним считаем «прочитали N из M». */
export interface StarChannelReads {
  audience: string[];
  marks: Record<string, string>;
}

/** Своя роль с цветом: подпись и цвет имени, права не даёт. */
/** Создание и правка роли. handle не прислали — сервер его не трогает; "" — убрать. */
export interface TagBody {
  name: string;
  color: string;
  self_assign: boolean;
  handle?: string | null;
}

export interface StarTag {
  id: string;
  name: string;
  color: string;
  /** Участник может выбрать её себе сам. */
  self_assign: boolean;
  /** Имя для упоминания группы без «@»: «@backend» зовёт всех, у кого роль. */
  handle?: string | null;
  position: number;
}

export interface PollOption {
  text: string;
  votes: number;
  /** Кто голосовал — только в неанонимных опросах. */
  voters: string[];
}

export interface StarPoll {
  id: string;
  question: string;
  options: PollOption[];
  multiple: boolean;
  anonymous: boolean;
  closes_at: string | null;
  closed: boolean;
  total_voters: number;
  /** Мои варианты (в рассылке другим — пусто). */
  my_votes: number[];
  created_by: string | null;
}

export interface StarLfg {
  id: string;
  title: string;
  slots: number;
  starts_at: string | null;
  status: "open" | "started" | "cancelled";
  members: string[];
  /** Временная Планета, когда сбор начался. */
  planet_id: string | null;
  created_by: string | null;
  /** Назначенные организаторы; автор — организатор и без этого списка. */
  admins?: string[];
  /** Этаж рабочей Звезды, где появится комната сбора. */
  floor_id?: string | null;
  /** Когда напоминать, минуты до начала; null — как обычно. */
  remind?: number[] | null;
}

export type AssetKind = "sticker" | "emoji" | "sound";

export interface StarAsset {
  id: string;
  kind: AssetKind;
  name: string;
  emoji: string | null;
  url: string;
  mime: string;
}

/** Общий звук панели созвона (ведётся в «Чёрной дыре»): кнопка шлёт «builtin:<id>». */
export interface BoardSound {
  id: string;
  name: string;
  emoji: string;
  /** Подсказка при наведении: что это за звук. */
  description: string;
  url: string;
}

export interface AuditEntry {
  id: string;
  actor: StarUser | null;
  action: string;
  target: StarUser | null;
  target_id: string | null;
  details: Record<string, unknown>;
  created_at: string;
}

/** Посещение комнаты рабочей Звезды (видят владелец и админы; без телефонов). */
export interface StarRoomVisit {
  id: string;
  channel_id: string;
  channel_name: string;
  /** null — гость по ссылке без аккаунта (тогда guest_name). */
  user: StarUser | null;
  guest_name: string | null;
  visitor: boolean;
  joined_at: string;
  /** null — ещё в комнате. */
  left_at: string | null;
  end_reason: string | null;
  end_label: string;
}

export interface CommunitySettings {
  rules_text?: string | null;
  welcome_text?: string | null;
  welcome_channel_id?: string | null;
  banned_words?: string[];
  soundboard?: boolean;
}

/** Другая Звезда общего Спутника. */
export type WorkflowTrigger = "member_joined" | "schedule" | "form";

export interface WorkflowSchedule {
  /** 1 — понедельник … 7 — воскресенье. */
  days: number[];
  /** «ЧЧ:ММ». */
  time: string;
  tz: string;
}

export interface WorkflowField {
  id: string;
  label: string;
  kind: "text" | "textarea" | "select";
  required: boolean;
  options: string[];
}

export interface WorkflowBody {
  name: string;
  enabled: boolean;
  trigger: WorkflowTrigger;
  schedule: WorkflowSchedule | null;
  form: WorkflowField[] | null;
  channel_id: string;
  text: string;
}

export interface StarWorkflow extends WorkflowBody {
  id: string;
  next_run_at: string | null;
  last_run_at: string | null;
}

/** Форма для участников (меню «+» в Спутнике). */
export interface StarForm {
  id: string;
  name: string;
  channel_id: string;
  fields: WorkflowField[];
}

/** Кнопка под сообщением бота. */
export interface BotButton {
  id: string;
  label: string;
  style: "default" | "primary" | "danger";
}

/** Бот Звезды (без токена — он показывается один раз). */
export interface StarBot {
  id: string;
  name: string;
  events_url: string | null;
  message_events: boolean;
  created_at: string;
  last_used_at: string | null;
  last_error: string | null;
}

export interface StarBotSecrets {
  bot: StarBot;
  token: string;
  signing_secret: string;
}

export interface BotBody {
  name: string;
  events_url: string | null;
  message_events: boolean;
}

export interface SharedStar {
  id: string;
  name: string;
  avatar_url: string | null;
}

export interface StarChannel {
  id: string;
  star_id: string;
  /** Общий Спутник другой Звезды, подключённый к этой: чей он. */
  shared_from?: SharedStar | null;
  /** Свой Спутник, открытый другим Звёздам: каким. */
  shared_with?: SharedStar[];
  kind: ChannelKind;
  name: string;
  position: number;
  capacity: number | null;
  room_kind: RoomKind | null;
  access: RoomAccess;
  /** Хозяин личного кабинета (access === "personal"). */
  cabinet_owner_id?: string | null;
  /** «Только слушать»: микрофоны на Планете не открываются (показ экрана работает). */
  listen_only?: boolean;
  /** Рабочая комната со стуком: остальным не показывать, кто внутри (только сколько). */
  hide_people?: boolean;
  /** Медленный режим Спутника, секунды (0 — выключен). */
  slow_mode_sec?: number;
  /** Временная Планета: исчезнет, когда опустеет. */
  temporary?: boolean;
  /** Комната сбора (access === "gathering"): кто входит без стука и кто впускает. */
  gathering_members?: string[] | null;
  gathering_admins?: string[] | null;
  created_by?: string | null;
  /** Спутник-объявления: пишут владелец и админы, остальные — в ветках. */
  announcement?: boolean;
  /** Табличка на двери личного кабинета (истёкшая не приходит). */
  door_sign_kind?: DoorSignKind | null;
  door_sign_text?: string | null;
  door_sign_until?: string | null;
  /** Этаж карты офиса (Звёзды «Работа»). */
  floor_id: string | null;
  map_x: number | null;
  map_y: number | null;
  map_w: number | null;
  map_h: number | null;
}

export interface StarSummary {
  id: string;
  name: string;
  kind: StarKind;
  owner_id: string;
  /** /media/avatars/stars/<id>.<ext>?v=… или null — тогда инициалы. */
  avatar_url: string | null;
  /** Фон для всех участников (/media/backgrounds/…) или null — у каждого свой. */
  background_url: string | null;
  created_at: string;
  member_count: number;
  my_role: MyStarRole;
}

export interface RolePermissions {
  moderator: StarPerm[];
  member: StarPerm[];
}

/** Кому открыт этаж по умолчанию: всем участникам или никому (исключения — отдельно). */
export type FloorAccess = "all" | "none";

export interface StarFloor {
  id: string;
  name: string;
  position: number;
  /** Растёт при каждом сохранении плана. */
  version: number;
  access?: FloorAccess;
}

/** Кому открыт этаж: доступ по умолчанию и участники с доступом (кроме тех, кому открыто всё). */
export interface FloorAccessSettings {
  floor_id: string;
  access: FloorAccess;
  user_ids: string[];
}

export interface LayoutRoom {
  channel_id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type KnockAnswer = "admit" | "wait" | "deny";
/** Ответ на стук от сервера: ещё и «комната освободилась — заходите». */
export type KnockOutcome = KnockAnswer | "free";

export interface Knock {
  id: string;
  star_id: string;
  channel_id: string;
  user_id: string;
  status: "pending" | "waiting";
  lobby_channel_id: string | null;
}

export interface KnockEvent {
  type: "planet_knock";
  star_id: string;
  knock: Knock;
  user_name: string;
  room_name: string;
  star_name: string;
  expires_in: number;
}

export interface RecordingParticipant {
  id: string;
  user_id: string | null;
  name: string;
}

export interface StarRecording {
  id: string;
  title?: string;
  participants?: RecordingParticipant[];
  metadata_version?: number;
  has_speaker_tracks?: boolean;
  /** recording — идёт; finished — готова; expired — файлы удалены (через 90 дней или вручную); empty — ничего не записалось. */
  status: "recording" | "finished" | "expired" | "empty";
  started_by: string | null;
  started_at: string;
  ended_at: string | null;
  video?: StarFile | null;
  audio?: StarFile | null;
  /** Файлы удалили кнопкой «Удалить»: кто и когда (нет — удалились сами через 90 дней). */
  files_deleted_by?: string | null;
  files_deleted_at?: string | null;
  /** Закрытая встреча: запись и итоги видят только участники, владелец Звезды и администратор Квазара. */
  hidden?: boolean;
  /** Мне отдали только заглушку закрытой встречи: без названия, участников и файлов. */
  locked?: boolean;
  /** Могу ли я закрыть или открыть встречу; null — общее событие, где это не считали. */
  can_hide?: boolean | null;
}

/** Итоги встречи, опубликованные сообщением: id записи (у итогов комнаты без записи — ещё room_id). */
export interface StarRecapRef {
  id: string;
  room_id: string | null;
  hidden: boolean;
}

/** Прежняя общая расшифровка встречи (одним текстом); новые делаются только по участникам. */
export interface RecordingTranscript {
  status: "idle" | "failed" | "ready";
  text: string;
}

export interface SpeakerTranscript {
  status: "unavailable" | "capturing" | "capture_failed" | "idle" | "queued" | "running" | "ready" | "failed";
  text: string;
  capture_warning: string | null;
  error: string | null;
  can_start: boolean;
  /** Включивший запись или модератор: может расшифровать заново с заменой диалога. */
  can_redo: boolean;
}

export interface VoicePresence {
  user_id: string;
  joined_at: string;
  /** Модератор выключил микрофон. */
  server_muted: boolean;
  /** Сам выключил микрофон. */
  mic_off?: boolean;
  /** Сам выключил звук собеседников: никого не слышит. */
  sound_off?: boolean;
  /** Поднял руку: просит слова. */
  hand?: boolean;
  /** Показывает экран (на Планете — не больше одного). */
  screen_sharing?: boolean;
  /** Включил камеру (в комнате — не больше 9). */
  camera?: boolean;
  /** Модератор выключил камеру и пока не разрешает включить. */
  camera_blocked?: boolean;
  /** Ведёт запись встречи — все в комнате видят «Идёт запись». */
  recording?: boolean;
  /** С какого момента идёт запись — все видят, сколько она уже длится. */
  recording_since?: string | null;
  /** Запись на паузе с этого момента (null — пишется). */
  recording_paused_at?: string | null;
  /** Сколько миллисекунд запись стояла на паузе раньше: время записи идёт без пауз. */
  recording_paused_ms?: number;
  /** Главный в комнате «По приглашениям». */
  is_host?: boolean;
  /** «Скрывать, кто в комнате»: здесь кто-то есть, но кто — мне не сообщают (user_id — hidden-N). */
  hidden?: boolean;
  /** Гость по ссылке (без аккаунта): его имя; user_id тогда — guest-…. */
  guest_name?: string | null;
  /** Имя в этой Звезде и фото — для тех, кого нет в моём списке участников. */
  name?: string | null;
  avatar_url?: string | null;
  /** Вошёл по гостевой ссылке под своим аккаунтом, не будучи участником Звезды. */
  visitor?: boolean;
}

export interface StarDetail extends StarSummary {
  stargazer_enabled?: boolean;
  telescope_enabled?: boolean;
  my_permissions: StarPerm[];
  role_permissions: RolePermissions;
  channels: StarChannel[];
  members: StarMember[];
  /** Кто сейчас на какой Планете: channel_id → участники. */
  voice: Record<string, VoicePresence[]>;
  /** С какого момента на Планете кто-то есть без перерыва: channel_id → время (ISO). */
  voice_since?: Record<string, string>;
  /** Этажи карты офиса (только у Звёзд «Работа»). */
  floors: StarFloor[];
  rules_text?: string | null;
  /** Правила приняты (или их нет, или я модератор и выше). */
  rules_accepted?: boolean;
  welcome_text?: string | null;
  welcome_channel_id?: string | null;
  soundboard?: boolean;
  /** Только владельцу и админам. */
  banned_words?: string[];
  tags?: StarTag[];
  /** Рабочее время: включено ли (настраивают владелец и админы) и общий график Звезды. */
  work_hours_enabled?: boolean;
  work_hours?: WorkSchedule | null;
  /** Комнаты, видные мне по гостевым ссылкам: channel_id → до какого времени (ISO). */
  room_passes?: Record<string, string>;
  /** Лимиты Звезды по Quazar Premium владельца: star_members, gaming_satellites, gaming_planets,
   * stickers, emoji, sounds, star_files_gb. null — без ограничения. */
  limits?: Partial<Record<StarLimitName, number | null>>;
  /** У владельца Звезды есть Quazar Premium. */
  owner_premium?: boolean;
}

export type StarLimitName =
  | "star_members"
  | "gaming_satellites"
  | "gaming_planets"
  | "stickers"
  | "emoji"
  | "sounds"
  | "star_files_gb";

export interface PlanetJoin {
  url: string;
  token: string;
  room: string;
}

export interface ScheduledStarMessage {
  id: string;
  star_id: string;
  channel_id: string;
  text: string;
  reply_to_id: string | null;
  ack_required: boolean;
  link_preview: LinkPreview | null;
  send_at: string;
  created_at: string;
}

export interface StarMessageReply {
  id: string;
  sender: StarUser | null;
  text: string;
  bot_name?: string | null;
}

export interface StarMessageReaction {
  user_id: string;
  emoji: string;
}

export interface StarMessage {
  id: string;
  star_id: string;
  channel_id: string;
  thread_author_id?: string | null;
  thread_followed?: boolean | null;
  sender: StarUser | null;
  text: string;
  created_at: string;
  edited_at?: string | null;
  reply_to?: StarMessageReply | null;
  reactions?: StarMessageReaction[];
  /** text | system (приветствие) | poll | lfg | file | bot (интеграция) | recording (запись встречи) */
  kind?: "text" | "system" | "poll" | "lfg" | "file" | "bot" | "recording" | "meeting_recap";
  /** Превью первой ссылки (собрал отправитель). */
  link_preview?: LinkPreview | null;
  /** Сообщение интеграции: имя вебхука и сервис (github, gitlab, jira, grafana, alertmanager, generic). */
  bot_name?: string | null;
  /** Написал AI-агент от имени отправителя — как он назвался. */
  agent_name?: string | null;
  bot_kind?: string | null;
  /** Сообщение бота Звезды (Bot API) — кто его написал, и кнопки под ним. */
  bot_id?: string | null;
  buttons?: BotButton[];
  /** У kind === "file"; text тогда — подпись (может быть пустой). */
  file?: StarFile | null;
  /** Упомянутые (@имя) участники и @все. */
  mentions?: string[];
  mention_all?: boolean;
  poll?: StarPoll | null;
  lfg?: StarLfg | null;
  /** kind == "recording": запись встречи в комнате — видео (звук + показ экрана) и отдельно звук. */
  recording?: StarRecording | null;
  /** kind === "meeting_recap": чьи это итоги — открыть их из сообщения. */
  recap?: StarRecapRef | null;
  /** Ответ в ветке — id корня. У корня — сводка ветки. */
  thread_id?: string | null;
  thread_count?: number;
  thread_last_at?: string | null;
  /** До трёх последних отвечавших, свежие первыми. */
  thread_participants?: string[];
  /** Сколько в ветке новых ответов не от меня (у корня). */
  thread_unread?: number;
  /** Объявление с «Ознакомлен(а)». */
  ack_required?: boolean;
  ack_count?: number;
  acked?: boolean;
}

export interface StarInvite {
  code: string;
  star_id: string;
  created_by: string | null;
  created_at: string;
  expires_at: string | null;
  max_uses: number | null;
  uses: number;
}

export interface InvitePreview {
  code: string;
  star_id: string;
  star_name: string;
  star_kind: StarKind;
  star_avatar_url: string | null;
  member_count: number;
  already_member: boolean;
}

export interface StarBan {
  user: StarUser;
  banned_by: string | null;
  created_at: string;
}

export interface StarLimits {
  /** Своё ограничение: 2 без Premium, 3 в пробном, 5 с Premium; null — без ограничения. */
  max_owned_stars: number | null;
  owned_stars: number;
  /** Звёзды «Работа» — только с Premium (пробный тоже). Нет поля — старый сервер, можно. */
  can_create_work?: boolean;
  /** «Путеводную» включают по одному аккаунту. */
  can_create_guide?: boolean;
  max_star_members: number;
  gaming_max_satellites: number;
  gaming_max_planets: number;
  planet_max_capacity: number;
  room_kinds: Record<RoomKind, number>;
}

/** Непрочитанное в канале Звезды по данным сервера (GET /stars/unread). */
export interface ChannelUnread {
  star_id: string;
  channel_id: string;
  count: number;
  mentions: number;
}

export type StarEvent =
  /** История Звездочёта изменилась на другом устройстве или в другой вкладке (id: null — очищена). */
  | { type: "stargazer_history"; star_id: string; id: string | null }
  /** Я прочитал канал на другом устройстве (или в другой вкладке). */
  | { type: "star_channel_read"; star_id: string; channel_id: string; read_at: string }
  /** Другие прочитали ленту канала: user_id → «прочитано до» (для «кто прочитал»; пачкой). */
  | { type: "star_channel_reads"; channel_id: string; marks: Record<string, string> }
  | {
      type: "star_updated";
      star_id: string;
      name: string;
      owner_id: string;
      avatar_url: string | null;
      background_url: string | null;
    }
  | { type: "star_removed"; star_id: string; reason: "kick" | "ban" | "leave" | "deleted" | "guest_link" | "to_guide" }
  | { type: "star_converted"; star_id: string }
  | { type: "star_member_upsert"; star_id: string; member: StarMember }
  | { type: "star_member_removed"; star_id: string; user_id: string; reason: string }
  | { type: "star_permissions"; star_id: string; role_permissions: RolePermissions }
  | { type: "star_channel_upsert"; star_id: string; channel: StarChannel }
  | { type: "star_channel_deleted"; star_id: string; channel_id: string }
  | { type: "star_channel_shared"; star_id: string; channel_id: string; shared_with: SharedStar[] }
  | { type: "star_channels_order"; star_id: string; channel_ids: string[] }
  | { type: "star_message"; star_id: string; message: StarMessage }
  | { type: "star_scheduled_changed"; star_id: string; channel_id: string; error?: string }
  | { type: "star_floors"; star_id: string; floors: StarFloor[] }
  /** Мой доступ к этажам изменился — Звезду нужно перечитать. */
  | { type: "star_floor_access"; star_id: string }
  | {
      type: "planet_invite";
      star_id: string;
      channel_id: string;
      from_user_id: string;
      from_name: string;
      room_name: string;
      star_name: string;
      expires_in: number;
    }
  | KnockEvent
  | { type: "planet_knock_closed"; star_id: string; knock_id: string }
  | {
      type: "planet_knock_answer";
      star_id: string;
      channel_id: string;
      knock_id: string;
      action: KnockOutcome;
      room_name: string;
      star_name: string;
      by_name: string;
      lobby_channel_id?: string;
    }
  | { type: "star_layout"; star_id: string; floor: StarFloor; rooms: LayoutRoom[] }
  | {
      type: "star_voice";
      star_id: string;
      channel_id: string;
      participants: VoicePresence[];
      /** Начало активности; null — внутри никого. */
      active_since?: string | null;
    }
  | {
      type: "star_message_deleted";
      star_id: string;
      channel_id: string;
      message_id: string;
    }
  | {
      type: "star_message_edited";
      star_id: string;
      channel_id: string;
      message_id: string;
      text: string;
      edited_at: string | null;
      mentions?: string[];
      mention_all?: boolean;
      /** Правка сообщения бота: новые кнопки ([] — убрать). Нет — кнопки прежние. */
      buttons?: BotButton[];
    }
  /** У записи встречи удалили видео, звук и расшифровки — карточка в чате комнаты меняется. */
  | { type: "star_recording"; star_id: string; channel_id: string; message_id: string; recording: StarRecording }
  /** Закреплённые в Спутнике изменились (свежие первыми). */
  | { type: "star_pins"; star_id: string; channel_id: string; message_ids: string[] }
  | { type: "star_bookmarks"; star_id: string; channel_id: string; bookmarks: StarBookmark[] }
  | { type: "star_notes"; star_id: string; channel_id: string; version: number; updated_by: string; updated_at: string }
  /** emoji null — реакцию сняли. */
  | {
      type: "star_message_reaction";
      star_id: string;
      channel_id: string;
      message_id: string;
      user_id: string;
      emoji: string | null;
    }
  | { type: "star_typing"; star_id: string; channel_id: string; user_id: string }
  | {
      type: "star_community";
      star_id: string;
      rules_text: string | null;
      welcome_text: string | null;
      welcome_channel_id: string | null;
      soundboard: boolean;
    }
  | { type: "star_tags"; star_id: string; tags: StarTag[] }
  | { type: "star_poll"; star_id: string; channel_id: string; message_id: string; poll: StarPoll }
  | { type: "star_lfg"; star_id: string; channel_id: string; message_id: string; lfg: StarLfg }
  /** Сбор, на который я записался, начался — зовут на временную Планету. */
  | {
      type: "star_lfg_start";
      star_id: string;
      lfg_id: string;
      channel_id: string;
      title: string;
      star_name: string;
    }
  | { type: "star_assets"; star_id: string }
  /** Изменился Quazar Premium владельца — у Звезды другие лимиты. */
  | { type: "star_limits"; star_id: string; limits: StarDetail["limits"]; owner_premium: boolean }
  | {
      type: "star_thread";
      star_id: string;
      channel_id: string;
      root_id: string;
      count: number;
      last_at: string | null;
      participants: string[];
    }
  | { type: "star_thread_followed"; star_id: string; root_id: string; followed: boolean }
  | { type: "star_ack"; star_id: string; channel_id: string; message_id: string; ack_count: number }
  | { type: "star_work_hours"; star_id: string; enabled: boolean; schedule: WorkSchedule | null }
  | { type: "star_bookings"; star_id: string; channel_id: string }
  /** «Путеводная»: Очередь, люди или встреча изменились. */
  | { type: "star_guide"; star_id: string }
  | { type: "star_tasks_changed"; star_id: string }
  /** Через 10 минут встреча, на которую меня позвали. */
  | {
      type: "star_booking_soon";
      star_id: string;
      channel_id: string;
      booking_id: string;
      title: string;
      room: string | null;
      starts_at: string;
    }
  /** Идёт бронь «Записывать встречу», я в комнате, а запись не идёт — сервер просит включить её. */
  | { type: "star_auto_record"; star_id: string; channel_id: string; booking_id: string; title: string }
  /** Кто-то на моей Планете нажал звук панели. */
  | { type: "star_sound"; star_id: string; channel_id: string; url: string; name: string; by: string };

const base = (starId: string) => `/stars/${starId}`;

export interface StargazerSource {
  number: number;
  kind: "message" | "transcript" | "recap";
  channel_id: string;
  title: string;
  source_id: string;
  message_id: string | null;
  thread_id: string | null;
  date?: string;
}

/** Период выборки: местные даты YYYY-MM-DD включительно; null — без границы. */
interface StargazerPeriod {
  since: string | null;
  until: string | null;
}

export interface StargazerVisitsCard extends StargazerPeriod {
  type: "visits";
  room: string;
  people: {
    name: string; guest: boolean; visits: number; minutes: number;
    first_at: string; last_at: string | null; now: boolean; rooms: string[];
  }[];
}

export interface StargazerRecordingItem {
  id: string; title: string; room: string; channel_id: string; message_id: string; started_at: string;
  minutes: number | null; participants: string[]; recap: boolean; transcript: boolean; files_deleted: boolean;
}

export interface StargazerRecordingsCard extends StargazerPeriod {
  type: "recordings";
  more: boolean;
  items: StargazerRecordingItem[];
}

export interface StargazerMeetingCard {
  type: "meeting";
  title: string;
  room: string;
  channel_id: string;
  message_id: string | null;
  recording_id: string | null;
  room_recap_id: string | null;
  started_at: string;
  minutes: number | null;
  participants: string[];
  participants_source?: "booking";
  recap: { title: string; decisions: string; actions: { title: string; assignee: string | null; due_on: string | null }[] } | null;
  transcript: boolean;
  others: string[];
}

export interface StargazerMembersCard extends StargazerPeriod {
  type: "members";
  count: number;
  total: number;
  items: { name: string; joined_at: string; role: string }[];
}

export interface StargazerTaskTimeCard extends StargazerPeriod {
  type: "task_time";
  /** Всего списано. */
  minutes: number;
  /** Задач со списанным временем; more — показаны не все. */
  count: number;
  more: boolean;
  items: { title: string; minutes: number; status: "open" | "in_progress" | "done"; estimate_hours: number | null }[];
  people: { name: string; minutes: number }[];
}

export type StargazerCard =
  | StargazerVisitsCard
  | StargazerRecordingsCard
  | StargazerMeetingCard
  | StargazerMembersCard
  | StargazerTaskTimeCard
  | { type: "notice"; text: string };

export interface StargazerResponse {
  answer: string;
  sources: StargazerSource[];
  cards?: StargazerCard[];
}

/** Вопрос и ответ из истории на сервере (своя у каждого человека в каждой Звезде). */
export interface StargazerHistoryItem {
  id: string;
  question: string;
  created_at: string;
  result: StargazerResponse;
}

/** Сервер отдаёт «Путеводные» только тем, кто умеет их показать. */
const WITH_GUIDE = { params: { guide: 1 } };

export const starsApi = {
  askStargazer: (starId: string, question: string, tz?: string) =>
    http.post<StargazerResponse & { id: string; created_at: string }>(`/stars/${starId}/stargazer`, { question, tz })
      .then(({ data }) => data),
  /** Заново ответить на вопрос из истории: ещё раз, подробнее или короче. Ответ заменяется на месте. */
  regenerateStargazer: (starId: string, exchangeId: string, mode: RegenerateMode, tz?: string) =>
    http.post<StargazerResponse & { id: string; created_at: string }>(
      `/stars/${starId}/stargazer/${exchangeId}/regenerate`, { mode, tz },
    ).then(({ data }) => data),
  stargazerHistory: (starId: string) =>
    http.get<StargazerHistoryItem[]>(`/stars/${starId}/stargazer/history`).then(({ data }) => data),
  clearStargazerHistory: (starId: string) => http.delete(`/stars/${starId}/stargazer/history`).then(() => undefined),
  limits: () => http.get<StarLimits>("/stars/limits").then((r) => r.data),
  list: () => http.get<StarSummary[]>("/stars", WITH_GUIDE).then((r) => r.data),
  /** Непрочитанное во всех моих Звёздах — только каналы, где оно есть. */
  unread: () => http.get<ChannelUnread[]>("/stars/unread", WITH_GUIDE).then((r) => r.data),
  /** Прочитал канал до at (нет — до «сейчас»): отметка общая для всех устройств. */
  markRead: (starId: string, channelId: string, at?: string) =>
    http.post<{ read_at: string }>(`/stars/${starId}/channels/${channelId}/read`, at ? { at } : {}).then((r) => r.data),
  get: (starId: string) => http.get<StarDetail>(base(starId)).then((r) => r.data),
  create: (name: string, kind: StarKind) =>
    http.post<StarDetail>("/stars", { name, kind }).then((r) => r.data),
  rename: (starId: string, name: string) =>
    http.patch<StarDetail>(base(starId), { name }).then((r) => r.data),
  remove: (starId: string) => http.delete(base(starId)),
  uploadAvatar: (starId: string, file: Blob) => {
    const form = new FormData();
    form.append("file", file, "avatar");
    return http.post<StarDetail>(`${base(starId)}/avatar`, form).then((r) => r.data);
  },
  removeAvatar: (starId: string) =>
    http.delete<StarDetail>(`${base(starId)}/avatar`).then((r) => r.data),
  uploadBackground: (starId: string, file: Blob) => {
    const form = new FormData();
    form.append("file", file, "background");
    return http.post<StarDetail>(`${base(starId)}/background`, form).then((r) => r.data);
  },
  removeBackground: (starId: string) =>
    http.delete<StarDetail>(`${base(starId)}/background`).then((r) => r.data),
  transfer: (starId: string, userId: string) =>
    http.post<StarDetail>(`${base(starId)}/transfer`, { user_id: userId }).then((r) => r.data),
  leave: (starId: string) => http.post(`${base(starId)}/leave`),

  setRole: (starId: string, userId: string, role: Exclude<StarRole, "owner">) =>
    http.patch<StarMember>(`${base(starId)}/members/${userId}`, { role }).then((r) => r.data),
  setPseudonym: (starId: string, userId: string, pseudonym: string | null) =>
    http.patch<StarMember>(`${base(starId)}/members/${userId}/pseudonym`, { pseudonym }).then(r => r.data),
  kick: (starId: string, userId: string) => http.post(`${base(starId)}/members/${userId}/kick`),
  ban: (starId: string, userId: string) => http.post(`${base(starId)}/members/${userId}/ban`),
  bans: (starId: string) => http.get<StarBan[]>(`${base(starId)}/bans`).then((r) => r.data),
  unban: (starId: string, userId: string) => http.delete(`${base(starId)}/bans/${userId}`),
  setPermissions: (starId: string, perms: RolePermissions) =>
    http.put<RolePermissions>(`${base(starId)}/permissions`, perms).then((r) => r.data),

  createInvite: (starId: string, opts: { expires_in_hours?: number; max_uses?: number }) =>
    http.post<StarInvite>(`${base(starId)}/invites`, opts).then((r) => r.data),
  invites: (starId: string) =>
    http.get<StarInvite[]>(`${base(starId)}/invites`).then((r) => r.data),
  revokeInvite: (starId: string, code: string) =>
    http.delete(`${base(starId)}/invites/${encodeURIComponent(code)}`),
  previewInvite: (code: string) =>
    http.get<InvitePreview>(`/star-invites/${encodeURIComponent(code)}`).then((r) => r.data),
  joinInvite: (code: string) =>
    http.post<StarDetail>(`/star-invites/${encodeURIComponent(code)}/join`).then((r) => r.data),
  /** Суперпользователь вступает в любую Звезду — без приглашения (остальным 404). */
  joinAsSuperuser: (starId: string) => http.post<StarDetail>(`${base(starId)}/join`).then((r) => r.data),

  createChannel: (
    starId: string,
    body: {
      kind: ChannelKind;
      name: string;
      capacity?: number;
      room_kind?: RoomKind;
      access?: RoomAccess;
      cabinet_owner_id?: string;
      listen_only?: boolean;
      hide_people?: boolean;
      announcement?: boolean;
      floor_id?: string;
    }
  ) => http.post<StarChannel>(`${base(starId)}/channels`, body).then((r) => r.data),
  updateChannel: (
    starId: string,
    channelId: string,
    body: {
      name?: string;
      capacity?: number;
      room_kind?: RoomKind;
      access?: RoomAccess;
      cabinet_owner_id?: string;
      listen_only?: boolean;
      hide_people?: boolean;
      slow_mode_sec?: number;
      announcement?: boolean;
      floor_id?: string;
    }
  ) => http.patch<StarChannel>(`${base(starId)}/channels/${channelId}`, body).then((r) => r.data),
  deleteChannel: (starId: string, channelId: string) =>
    http.delete(`${base(starId)}/channels/${channelId}`),

  /** «Обзор»: последние сообщения Спутников, по одному на Спутник, свежие первыми. */
  latest: (starId: string) => http.get<StarMessage[]>(`${base(starId)}/latest`).then((r) => r.data),
  messages: (starId: string, channelId: string, beforeId?: string) =>
    http
      .get<StarMessage[]>(`${base(starId)}/channels/${channelId}/messages`, {
        params: beforeId ? { before_id: beforeId } : {},
      })
      .then((r) => r.data),
  send: (
    starId: string,
    channelId: string,
    text: string,
    replyToId?: string,
    extra: { thread_id?: string; ack_required?: boolean; file_id?: string; link_preview?: LinkPreview } = {}
  ) =>
    http
      .post<StarMessage>(`${base(starId)}/channels/${channelId}/messages`, {
        text,
        reply_to_id: replyToId,
        ...extra,
      })
      .then((r) => r.data),
  scheduled: (starId: string, channelId: string) =>
    http.get<ScheduledStarMessage[]>(`${base(starId)}/channels/${channelId}/scheduled`).then((r) => r.data),
  schedule: (
    starId: string,
    channelId: string,
    text: string,
    at: Date,
    extra: { reply_to_id?: string; ack_required?: boolean; link_preview?: LinkPreview } = {}
  ) => http.post<ScheduledStarMessage>(`${base(starId)}/channels/${channelId}/scheduled`, {
    text, send_at: at.toISOString(), ...extra,
  }).then((r) => r.data),
  cancelScheduled: (starId: string, channelId: string, id: string) =>
    http.delete(`${base(starId)}/channels/${channelId}/scheduled/${id}`),
  /** Сам файл — телом запроса; потом он уходит в сообщении (send … { file_id }). */
  uploadFile: (starId: string, channelId: string, file: File, onProgress?: (share: number) => void) =>
    http
      .post<StarFile>(`${base(starId)}/channels/${channelId}/files`, file, {
        params: { name: file.name },
        headers: { "Content-Type": file.type || "application/octet-stream" },
        onUploadProgress: onProgress
          ? (e) => onProgress(e.total ? Math.min(1, e.loaded / e.total) : 0)
          : undefined,
      })
      .then((r) => r.data),
  files: (
    starId: string,
    params: {
      q?: string;
      channel_id?: string;
      kind?: "all" | "images" | "docs";
      before?: string;
      sort?: StarFilesSort;
      order?: "asc" | "desc";
      offset?: number;
      limit?: number;
    } = {}
  ) => http.get<StarFilesPage>(`${base(starId)}/files`, { params }).then((r) => r.data),
  /** Удалить файлы из раздела «Файлы» вместе с сообщениями, в которых их отправили. */
  deleteFiles: (starId: string, ids: string[]) =>
    http
      .post<{ deleted: string[]; used_bytes: number }>(`${base(starId)}/files/delete`, { ids })
      .then((r) => r.data),
  /** Ссылка на час — для <video>/<audio> с перемоткой и скачивания прямо на диск (без загрузки в память). */
  fileLink: (starId: string, fileId: string) =>
    http.get<{ url: string; expires_at: number }>(`${base(starId)}/files/${fileId}/link`)
      .then((r) => `${http.defaults.baseURL ?? ""}${r.data.url}`),
  startRecording: (starId: string, channelId: string,
    body: { label: string; video_mime: string; audio_mime: string; booking_id?: string }) =>
    http.post<{ id: string }>(`${base(starId)}/planets/${channelId}/recording`, body).then((r) => r.data),
  recordingChunk: (starId: string, recordingId: string, kind: "video" | "audio", seq: number, data: Blob) =>
    http.put(`${base(starId)}/recordings/${recordingId}/${kind}`, data, {
      params: { seq }, headers: { "Content-Type": "application/octet-stream" }, timeout: 120_000,
    }),
  /** leaving — останавливаю, потому что выхожу из комнаты (запись по брони продолжит другой участник). */
  stopRecording: (starId: string, recordingId: string, leaving = false) =>
    http.post(`${base(starId)}/recordings/${recordingId}/stop`, null, leaving ? { params: { leaving: true } } : undefined),
  updateRecordingMetadata: (starId: string, recordingId: string, body: {
    version: number; title: string; participants: { id?: string; user_id: string | null; name: string }[];
  }) => http.put<StarRecording>(`${base(starId)}/recordings/${recordingId}/metadata`, body).then((r) => r.data),
  recordingTranscript: (starId: string, recordingId: string) =>
    http.get<RecordingTranscript>(`${base(starId)}/recordings/${recordingId}/transcription`).then((r) => r.data),
  speakerTranscript: (starId: string, recordingId: string) =>
    http.get<SpeakerTranscript>(`${base(starId)}/recordings/${recordingId}/speaker-transcript`).then((r) => r.data),
  transcribeSpeakers: (starId: string, recordingId: string) =>
    http.post<SpeakerTranscript>(`${base(starId)}/recordings/${recordingId}/speaker-transcript`, null,
      { headers: { "X-Transcription-Consent": "cloudflare" } }).then((r) => r.data),
  /** Расшифровать по участникам заново: речь режется заново, прежний диалог заменяется. */
  retranscribeSpeakers: (starId: string, recordingId: string) =>
    http.post<SpeakerTranscript>(`${base(starId)}/recordings/${recordingId}/speaker-transcript/redo`, null,
      { headers: { "X-Transcription-Consent": "cloudflare" } }).then((r) => r.data),
  /** Остановить запись, которая идёт в комнате (модератор — чужую). */
  stopRoomRecording: (starId: string, channelId: string) =>
    http.post(`${base(starId)}/planets/${channelId}/recording/stop`),
  /** Поставить запись в комнате на паузу или продолжить (включивший или модератор). */
  /** Карточка записи для меня: закрытая встреча — целиком, если я её участник (иначе 404). */
  recording: (starId: string, recordingId: string) =>
    http.get<StarRecording>(`${base(starId)}/recordings/${recordingId}`).then((r) => r.data),
  /** Закрыть встречу (видят только участники, владелец Звезды и администратор Квазара) или открыть. */
  setRecordingHidden: (starId: string, recordingId: string, hidden: boolean) =>
    http.put<StarRecording>(`${base(starId)}/recordings/${recordingId}/hidden`, { hidden }).then((r) => r.data),
  /** Удалить видео, звук и расшифровки записи; сообщение «Запись встречи» и итоги остаются. */
  deleteRecordingFiles: (starId: string, recordingId: string) =>
    http.delete(`${base(starId)}/recordings/${recordingId}/files`),
  pauseRoomRecording: (starId: string, channelId: string, paused: boolean) =>
    http.post(`${base(starId)}/planets/${channelId}/recording/${paused ? "pause" : "resume"}`),
  /** Размеры, длительность и обложка (JPEG; null — без неё) своего видео — до отправки сообщения. */
  setFileVideo: (starId: string, fileId: string, meta: { w: number; h: number; dur: number }, thumb: Uint8Array | null) =>
    http
      .put<StarFile>(`${base(starId)}/files/${fileId}/video`, thumb ?? new Uint8Array(0), {
        params: meta,
        headers: { "Content-Type": "image/jpeg" },
      })
      .then((r) => r.data),
  fileThumb: (starId: string, fileId: string) =>
    http
      .get<ArrayBuffer>(`${base(starId)}/files/${fileId}/thumb`, { responseType: "arraybuffer" })
      .then((r) => new Uint8Array(r.data)),
  downloadFile: (starId: string, fileId: string) =>
    http
      .get<ArrayBuffer>(`${base(starId)}/files/${fileId}`, { responseType: "arraybuffer" })
      .then((r) => new Uint8Array(r.data)),
  pins: (starId: string, channelId: string) =>
    http.get<StarMessage[]>(`${base(starId)}/channels/${channelId}/pins`).then((r) => r.data),
  createShareInvite: (starId: string, channelId: string) =>
    http
      .post<{ code: string; expires_at: string }>(`${base(starId)}/channels/${channelId}/share-invites`)
      .then((r) => r.data),
  removeShare: (starId: string, channelId: string, guestStarId: string) =>
    http.delete(`${base(starId)}/channels/${channelId}/shares/${guestStarId}`),
  previewShareInvite: (code: string) =>
    http
      .get<{ channel_name: string; star: SharedStar; expires_at: string }>(`/star-share-invites/${encodeURIComponent(code)}`)
      .then((r) => r.data),
  acceptShareInvite: (code: string, starId: string) =>
    http
      .post<SharedStar>(`/star-share-invites/${encodeURIComponent(code)}/accept`, { star_id: starId })
      .then((r) => r.data),
  messageRevisions: (starId: string, channelId: string, messageId: string) =>
    http
      .get<{ text: string; written_at: string }[]>(`${base(starId)}/channels/${channelId}/messages/${messageId}/revisions`)
      .then((r) => r.data),
  notes: (starId: string, channelId: string) =>
    http.get<StarNote>(`${base(starId)}/channels/${channelId}/notes`).then((r) => r.data),
  saveNotes: (starId: string, channelId: string, text: string, baseVersion: number) =>
    http
      .put<StarNote>(`${base(starId)}/channels/${channelId}/notes`, { text, base_version: baseVersion })
      .then((r) => r.data),
  noteRevisions: (starId: string, channelId: string) =>
    http.get<StarNoteRevision[]>(`${base(starId)}/channels/${channelId}/notes/revisions`).then((r) => r.data),
  noteRevision: (starId: string, channelId: string, version: number) =>
    http
      .get<StarNoteRevision>(`${base(starId)}/channels/${channelId}/notes/revisions/${version}`)
      .then((r) => r.data),
  bookmarks: (starId: string, channelId: string) =>
    http.get<StarBookmark[]>(`${base(starId)}/channels/${channelId}/bookmarks`).then((r) => r.data),
  addBookmark: (starId: string, channelId: string, body: BookmarkBody) =>
    http.post<StarBookmark>(`${base(starId)}/channels/${channelId}/bookmarks`, body).then((r) => r.data),
  updateBookmark: (starId: string, channelId: string, id: string, body: BookmarkBody) =>
    http.patch<StarBookmark>(`${base(starId)}/channels/${channelId}/bookmarks/${id}`, body).then((r) => r.data),
  deleteBookmark: (starId: string, channelId: string, id: string) =>
    http.delete(`${base(starId)}/channels/${channelId}/bookmarks/${id}`),
  reorderBookmarks: (starId: string, channelId: string, ids: string[]) =>
    http.put<StarBookmark[]>(`${base(starId)}/channels/${channelId}/bookmarks`, { ids }).then((r) => r.data),
  pin: (starId: string, channelId: string, messageId: string) =>
    http.put(`${base(starId)}/channels/${channelId}/pins/${messageId}`),
  unpin: (starId: string, channelId: string, messageId: string) =>
    http.delete(`${base(starId)}/channels/${channelId}/pins/${messageId}`),
  search: (starId: string, q: string, params: { channel_id?: string; before?: string } = {}) =>
    http.get<StarMessage[]>(`${base(starId)}/search`, { params: { q, ...params } }).then((r) => r.data),
  webhooks: (starId: string) => http.get<StarWebhook[]>(`${base(starId)}/webhooks`).then((r) => r.data),
  bots: (starId: string) => http.get<StarBot[]>(`${base(starId)}/bots`).then((r) => r.data),
  workflows: (starId: string) => http.get<StarWorkflow[]>(`${base(starId)}/workflows`).then((r) => r.data),
  createWorkflow: (starId: string, body: WorkflowBody) =>
    http.post<StarWorkflow>(`${base(starId)}/workflows`, body).then((r) => r.data),
  updateWorkflow: (starId: string, id: string, body: WorkflowBody) =>
    http.put<StarWorkflow>(`${base(starId)}/workflows/${id}`, body).then((r) => r.data),
  deleteWorkflow: (starId: string, id: string) => http.delete(`${base(starId)}/workflows/${id}`),
  testWorkflow: (starId: string, id: string) => http.post(`${base(starId)}/workflows/${id}/test`),
  forms: (starId: string) => http.get<StarForm[]>(`${base(starId)}/forms`).then((r) => r.data),
  submitForm: (starId: string, id: string, values: Record<string, string>) =>
    http.post(`${base(starId)}/forms/${id}`, { values }),
  createBot: (starId: string, body: BotBody) =>
    http.post<StarBotSecrets>(`${base(starId)}/bots`, body).then((r) => r.data),
  updateBot: (starId: string, botId: string, body: BotBody) =>
    http.patch<StarBot>(`${base(starId)}/bots/${botId}`, body).then((r) => r.data),
  reissueBotSecrets: (starId: string, botId: string) =>
    http.post<StarBotSecrets>(`${base(starId)}/bots/${botId}/secrets`).then((r) => r.data),
  deleteBot: (starId: string, botId: string) => http.delete(`${base(starId)}/bots/${botId}`),
  pressButton: (starId: string, channelId: string, messageId: string, buttonId: string) =>
    http
      .post<{ notice: string | null }>(
        `${base(starId)}/channels/${channelId}/messages/${messageId}/buttons/${encodeURIComponent(buttonId)}`
      )
      .then((r) => r.data),
  createWebhook: (starId: string, channelId: string, body: { name: string; kind: WebhookKind }) =>
    http.post<StarWebhook>(`${base(starId)}/channels/${channelId}/webhooks`, body).then((r) => r.data),
  updateWebhook: (
    starId: string,
    webhookId: string,
    body: { name?: string; kind?: WebhookKind; channel_id?: string; new_token?: boolean }
  ) => http.patch<StarWebhook>(`${base(starId)}/webhooks/${webhookId}`, body).then((r) => r.data),
  deleteWebhook: (starId: string, webhookId: string) => http.delete(`${base(starId)}/webhooks/${webhookId}`),
  guestLinks: (starId: string, channelId: string) =>
    http.get<GuestLink[]>(`${base(starId)}/planets/${channelId}/guest-links`).then((r) => r.data),
  createGuestLink: (starId: string, channelId: string, hours: number) =>
    http.post<GuestLink>(`${base(starId)}/planets/${channelId}/guest-links`, { hours }).then((r) => r.data),
  revokeGuestLink: (starId: string, linkId: string) => http.delete(`${base(starId)}/guest-links/${linkId}`),
  /** Открыть гостевую ссылку под своим аккаунтом: Комната появится в приложении на срок ссылки. */
  claimGuestLink: (code: string) =>
    http.post<GuestClaim>(`/guest/${encodeURIComponent(code)}/claim`).then((r) => r.data),
  thread: (starId: string, channelId: string, rootId: string, focusId?: string) =>
    http
      .get<StarMessage[]>(`${base(starId)}/channels/${channelId}/threads/${rootId}`, { params: { focus_id: focusId } })
      .then((r) => r.data),
  /** Ответ пришёл в открытую ветку — он прочитан (сама ветка отмечается прочитанной при открытии). */
  readThread: (starId: string, channelId: string, rootId: string) =>
    http.post(`${base(starId)}/channels/${channelId}/threads/${rootId}/read`),
  followThread: (starId: string, channelId: string, rootId: string, followed: boolean) =>
    http.put<{ followed: boolean }>(
      `${base(starId)}/channels/${channelId}/threads/${rootId}/subscription`, { followed }
    ).then((r) => r.data),
  ack: (starId: string, messageId: string) =>
    http.post<{ ack_count: number }>(`${base(starId)}/messages/${messageId}/ack`).then((r) => r.data),
  channelReads: (starId: string, channelId: string) =>
    http.get<StarChannelReads>(`${base(starId)}/channels/${channelId}/reads`).then((r) => r.data),
  messageReaders: (starId: string, channelId: string, messageId: string) =>
    http.get<StarReaders>(`${base(starId)}/channels/${channelId}/messages/${messageId}/readers`).then((r) => r.data),
  acks: (starId: string, messageId: string) =>
    http.get<StarAcks>(`${base(starId)}/messages/${messageId}/acks`).then((r) => r.data),
  setWorkHours: (starId: string, enabled: boolean, schedule?: WorkSchedule) =>
    http.put(`${base(starId)}/work-hours`, { enabled, schedule }),
  bookings: (starId: string, from?: string, to?: string) =>
    http
      .get<StarBooking[]>(`${base(starId)}/bookings`, { params: { from, to } })
      .then((r) => r.data),
  book: (starId: string, channelId: string, body: BookingRequest) =>
    http
      .post<StarBooking>(`${base(starId)}/channels/${channelId}/bookings`, body)
      .then((r) => r.data),
  /** Изменить тему, время и участников; у встречи серии — эту, эту и следующие или все. */
  updateBooking: (
    starId: string,
    bookingId: string,
    body: { title: string; starts_at: string; ends_at: string; attendees: string[]; record?: boolean; remind?: number[] | null },
    scope: CancelScope = "one"
  ) =>
    http
      .put<StarBooking>(`${base(starId)}/bookings/${bookingId}`, body, { params: scope === "one" ? undefined : { scope } })
      .then((r) => r.data),
  /** Повестка целиком от версии, с которой начали править (409 — кто-то успел раньше). */
  saveAgenda: (starId: string, bookingId: string, text: string, baseVersion: number) =>
    http
      .put<StarBooking>(`${base(starId)}/bookings/${bookingId}/agenda`, { text, base_version: baseVersion })
      .then((r) => r.data),
  /** Отметить пункт чек-листа: строка и текст пункта (строки могли сдвинуться — сервер найдёт по тексту). */
  checkAgenda: (starId: string, bookingId: string, body: { line: number; item: string; checked: boolean }) =>
    http.post<StarBooking>(`${base(starId)}/bookings/${bookingId}/agenda/check`, body).then((r) => r.data),
  cancelBooking: (starId: string, bookingId: string, scope: CancelScope = "one") =>
    http.delete(`${base(starId)}/bookings/${bookingId}`, { params: scope === "one" ? undefined : { scope } }),
  doorSign: (
    starId: string,
    channelId: string,
    body: { kind: DoorSignKind | null; text?: string | null; until?: string | null }
  ) => http.put(`${base(starId)}/channels/${channelId}/door-sign`, body),
  editMessage: (starId: string, channelId: string, messageId: string, text: string) =>
    http
      .patch<StarMessage>(`${base(starId)}/channels/${channelId}/messages/${messageId}`, { text })
      .then((r) => r.data),
  deleteMessage: (starId: string, channelId: string, messageId: string) =>
    http.delete(`${base(starId)}/channels/${channelId}/messages/${messageId}`),
  community: (starId: string, body: CommunitySettings) => http.patch(`${base(starId)}/community`, body),
  acceptRules: (starId: string) => http.post(`${base(starId)}/rules/accept`),
  createTag: (starId: string, body: TagBody) =>
    http.post<StarTag>(`${base(starId)}/tags`, body).then((r) => r.data),
  updateTag: (starId: string, tagId: string, body: TagBody) =>
    http.patch<StarTag>(`${base(starId)}/tags/${tagId}`, body).then((r) => r.data),
  deleteTag: (starId: string, tagId: string) => http.delete(`${base(starId)}/tags/${tagId}`),
  giveTag: (starId: string, userId: string, tagId: string) =>
    http.put(`${base(starId)}/members/${userId}/tags/${tagId}`),
  takeTag: (starId: string, userId: string, tagId: string) =>
    http.delete(`${base(starId)}/members/${userId}/tags/${tagId}`),
  timeout: (starId: string, userId: string, minutes: number | null) =>
    http.post(`${base(starId)}/members/${userId}/timeout`, { minutes }),
  roomVisits: (starId: string, params: { channel_id?: string; user_id?: string; before?: string } = {}) =>
    http.get<StarRoomVisit[]>(`${base(starId)}/room-visits`, { params }).then((r) => r.data),
  audit: (starId: string, before?: string) =>
    http
      .get<AuditEntry[]>(`${base(starId)}/audit`, { params: before ? { before } : {} })
      .then((r) => r.data),
  createPoll: (
    starId: string,
    channelId: string,
    body: { question: string; options: string[]; multiple: boolean; anonymous: boolean; closes_in_minutes: number | null }
  ) => http.post(`${base(starId)}/channels/${channelId}/polls`, body),
  vote: (starId: string, pollId: string, options: number[]) =>
    http.put<StarPoll>(`${base(starId)}/polls/${pollId}/vote`, { options }).then((r) => r.data),
  closePoll: (starId: string, pollId: string) => http.post(`${base(starId)}/polls/${pollId}/close`),
  createLfg: (
    starId: string,
    channelId: string,
    body: { title: string; slots: number; starts_at: string | null; admin_ids?: string[]; floor_id?: string | null; remind?: number[] | null }
  ) => http.post(`${base(starId)}/channels/${channelId}/lfg`, body),
  /** Кто бывает на этаже — из них выбирают организаторов сбора. */
  floorPeople: (starId: string, floorId: string) =>
    http.get<string[]>(`${base(starId)}/floors/${floorId}/people`).then((r) => r.data),
  setLfgRemind: (starId: string, lfgId: string, remind: number[] | null) =>
    http.put<StarLfg>(`${base(starId)}/lfg/${lfgId}/remind`, { remind }).then((r) => r.data),
  lfgAction: (starId: string, lfgId: string, action: "join" | "leave" | "start" | "cancel") =>
    http.post<StarLfg>(`${base(starId)}/lfg/${lfgId}/${action}`).then((r) => r.data),
  temporaryPlanet: (starId: string, name?: string) =>
    http.post<StarChannel>(`${base(starId)}/planets/temporary`, { name: name ?? null }).then((r) => r.data),
  assets: (starId: string) => http.get<StarAsset[]>(`${base(starId)}/assets`).then((r) => r.data),
  boardSounds: (starId: string) => http.get<BoardSound[]>(`${base(starId)}/board-sounds`).then((r) => r.data),
  uploadAsset: (starId: string, kind: AssetKind, name: string, file: File, emoji?: string) => {
    const form = new FormData();
    form.append("kind", kind);
    form.append("name", name);
    if (emoji) form.append("emoji", emoji);
    form.append("file", file);
    return http.post<StarAsset>(`${base(starId)}/assets`, form).then((r) => r.data);
  },
  deleteAsset: (starId: string, assetId: string) => http.delete(`${base(starId)}/assets/${assetId}`),
  playSound: (starId: string, channelId: string, sound: string) =>
    http.post(`${base(starId)}/planets/${channelId}/sound`, { sound }),

  react: (starId: string, channelId: string, messageId: string, emoji: string) =>
    http.put(`${base(starId)}/channels/${channelId}/messages/${messageId}/reaction`, { emoji }),
  unreact: (starId: string, channelId: string, messageId: string) =>
    http.delete(`${base(starId)}/channels/${channelId}/messages/${messageId}/reaction`),

  createFloor: (starId: string, name: string, access: FloorAccess) =>
    http.post<StarFloor>(`${base(starId)}/floors`, { name, access }).then((r) => r.data),
  floorAccess: (starId: string, floorId: string) =>
    http.get<FloorAccessSettings>(`${base(starId)}/floors/${floorId}/access`).then((r) => r.data),
  setFloorAccess: (starId: string, floorId: string, access: FloorAccess, userIds: string[]) =>
    http
      .put<FloorAccessSettings>(`${base(starId)}/floors/${floorId}/access`, { access, user_ids: userIds })
      .then((r) => r.data),
  renameFloor: (starId: string, floorId: string, name: string) =>
    http.patch<StarFloor>(`${base(starId)}/floors/${floorId}`, { name }).then((r) => r.data),
  deleteFloor: (starId: string, floorId: string) => http.delete(`${base(starId)}/floors/${floorId}`),
  saveLayout: (starId: string, floorId: string, version: number, rooms: LayoutRoom[]) =>
    http
      .put<{ floor: StarFloor; rooms: LayoutRoom[] }>(`${base(starId)}/floors/${floorId}/layout`, {
        version,
        rooms,
      })
      .then((r) => r.data),

  invite: (starId: string, channelId: string, userId: string) =>
    http.post(`${base(starId)}/planets/${channelId}/invite`, { user_id: userId }),
  knock: (starId: string, channelId: string) =>
    http.post<Knock>(`${base(starId)}/planets/${channelId}/knock`).then((r) => r.data),
  cancelKnock: (starId: string, knockId: string) =>
    http.delete(`${base(starId)}/knocks/${knockId}`),
  answerKnock: (starId: string, knockId: string, action: KnockAnswer) =>
    http.post(`${base(starId)}/knocks/${knockId}/answer`, { action }),
  makeHost: (starId: string, channelId: string, userId: string) =>
    http.post(`${base(starId)}/planets/${channelId}/host`, { user_id: userId }),
  knocks: (starId: string) =>
    http.get<KnockEvent[]>(`${base(starId)}/knocks`).then((r) => r.data),

  joinPlanet: (starId: string, channelId: string) =>
    http.post<PlanetJoin>(`${base(starId)}/planets/${channelId}/join`).then((r) => r.data),
  voiceMute: (starId: string, channelId: string, userId: string, muted: boolean) =>
    http.post(`${base(starId)}/planets/${channelId}/voice/${userId}/mute`, { muted }),
  /** Мой микрофон и звук собеседников выключены или включены — видят все в списках участников. */
  shareQuiet: (starId: string, channelId: string, quiet: { mic_off: boolean; sound_off: boolean }) =>
    http.put(`${base(starId)}/planets/${channelId}/voice/quiet`, quiet),
  raiseHand: (starId: string, channelId: string, up: boolean) =>
    http.put(`${base(starId)}/planets/${channelId}/voice/hand`, { up }),
  voiceRemove: (starId: string, channelId: string, userId: string) =>
    http.post(`${base(starId)}/planets/${channelId}/voice/${userId}/remove`),
  startScreen: (starId: string, channelId: string) =>
    http.post(`${base(starId)}/planets/${channelId}/screen`),
  stopScreen: (starId: string, channelId: string) =>
    http.delete(`${base(starId)}/planets/${channelId}/screen`),
  stopScreenOf: (starId: string, channelId: string, userId: string) =>
    http.post(`${base(starId)}/planets/${channelId}/voice/${userId}/screen/stop`),
  startCamera: (starId: string, channelId: string) =>
    http.post(`${base(starId)}/planets/${channelId}/camera`),
  stopCamera: (starId: string, channelId: string) =>
    http.delete(`${base(starId)}/planets/${channelId}/camera`),
  blockCamera: (starId: string, channelId: string, userId: string, blocked: boolean) =>
    http.post(`${base(starId)}/planets/${channelId}/voice/${userId}/camera`, { blocked }),
};

/** Ссылка-приглашение, которую можно отправить человеку. */
export function inviteLink(code: string): string {
  return `${publicOrigin()}/invite/${code}`;
}

/** Код из ссылки или сам код, если вставили только его. */
export function parseInviteCode(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/\/invite\/([A-Za-z0-9_-]+)/);
  if (match) return match[1];
  return /^[A-Za-z0-9_-]{6,32}$/.test(trimmed) ? trimmed : null;
}

const PENDING_INVITE_KEY = "quazar_pending_star_invite";

/** Ссылка /invite/<код> открыта до входа в аккаунт — запоминаем код до входа. */
export function capturePendingInvite(): void {
  const match = window.location.pathname.match(/^\/invite\/([A-Za-z0-9_-]+)\/?$/);
  if (!match) return;
  try {
    localStorage.setItem(PENDING_INVITE_KEY, match[1]);
  } catch {
    // ignore
  }
  window.history.replaceState({}, "", "/");
}

/** Ссылку-приглашение открыли в приложении (десктоп, Android) — покажем её, как только откроется мессенджер. */
export function rememberInvite(code: string): void {
  try {
    localStorage.setItem(PENDING_INVITE_KEY, code);
  } catch {
    // ignore
  }
}

export interface GuestClaim {
  star_id: string;
  channel_id: string;
  floor_id: string | null;
  expires_at: string;
}

const PENDING_GUEST_KEY = "quazar_pending_guest_link";

/** Гостевую ссылку открыли до входа в аккаунт и решили войти — откроем её после входа. */
export function rememberGuestLink(code: string): void {
  try {
    localStorage.setItem(PENDING_GUEST_KEY, code);
  } catch {
    // ignore
  }
}

export function takePendingGuestLink(): string | null {
  try {
    const code = localStorage.getItem(PENDING_GUEST_KEY);
    if (code) localStorage.removeItem(PENDING_GUEST_KEY);
    return code;
  } catch {
    return null;
  }
}

export function takePendingInvite(): string | null {
  try {
    const code = localStorage.getItem(PENDING_INVITE_KEY);
    if (code) localStorage.removeItem(PENDING_INVITE_KEY);
    return code;
  } catch {
    return null;
  }
}
