import { create } from "zustand";
import { chatsApi } from "../api/chats";
import { supportApi, type Ticket } from "../api/support";
import type { TicketKind } from "../support/ticket";
import { messagesApi, scheduledApi } from "../api/messages";
import { attachmentsApi } from "../api/attachments";
import {
  AttachmentError,
  decryptFile,
  detectImageMime,
  encodeAlbum,
  encodeImage,
  parseAlbum,
  encryptFile,
  MAX_ALBUM_IMAGES,
  MAX_IMAGE_BYTES,
  parseImage,
  type ImageRef,
} from "../attachments/image";
import { MAX_SOURCE_BYTES, prepareImage } from "../attachments/compress";
import { seedImageUrl, seedVideo, seedVoiceUrl } from "../attachments/cache";
import { detectVideoMime, looksLikeVideo, probeVideo, type VideoMeta } from "../attachments/video";
import { encodeVoice, parseVoice } from "../attachments/voice";
import { cleanFileName, encodeFile, fileTooLargeText, maxFileBytes, parseFile } from "../attachments/file";
import { encodeForward, unwrapForward } from "../chat/forward";
import { ttlLabel } from "../chat/ttl";
import type { Recording } from "../voice/recorder";
import { socket } from "../ws/socket";
import { loadSnapshot, pruneSnapshots, saveSnapshotSoon } from "../offline/vault";
import { isNetworkError, orOffline, useConnectionStore } from "../offline/status";
import { RECONNECT_EVENT } from "../offline/connection";
import { enqueue, loadOutbox, newClientId, removeOutboxItem, updateOutboxItem, useOutboxStore } from "../offline/outbox";
import { E2EError } from "../crypto/errors";
import {
  fetchUserPublicKey,
  invalidateKeyCache,
  loadDecryptionKeys,
  loadKeys,
  type DecryptionKey,
} from "../crypto/keys";
import { decryptMessage, encryptMessage, isEncrypted } from "../crypto/message";
import {
  acceptPeerKeyChange,
  dismissPeerKeyNotice,
  getTrustedKey,
  markPeerVerified,
  resolvePeerTrust,
  type TrustCheckResult,
  type TrustStatus,
} from "../crypto/trust";
import { notifyIncomingMessage, notifyReminder, notifyInfo } from "../notifications/notify";
import {acknowledgeMessage} from "../notifications/delivery";
import { chatLevel, useNotifyStore, wants } from "../notifications/levels";
import { mentionsName } from "../chat/mentions";
import {
  applyLocalStatus,
  pickAckIds,
  applyReadAck,
  sendMessageStatus,
  statusRank,
} from "../ws/receipts";
import { useAuthStore } from "./auth";
import { useE2EStore } from "./e2e";
import { useUnreadStore } from "./unread";
import { useUiStore } from "./ui";
import { messagePreview } from "./stickers";
import { applyReaction } from "../chat/reactions";
import type { Chat, Message, MessageReaction } from "../api/types";
import { displayName } from "../utils/profile";

function isTabVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

const MOBILE = "(max-width: 767px)";

/**
 * Чат сейчас перед глазами: он открыт в разделе чатов (на телефоне — не список, а сам чат),
 * вкладка видна и окно в фокусе. Только тогда новые сообщения в нём «прочитаны».
 */
function chatOnScreen(activeChatId: string | null, chatId: string): boolean {
  if (activeChatId !== chatId) return false;
  if (typeof document === "undefined") return true;
  if (!isTabVisible() || !document.hasFocus()) return false;
  const { tab, mobileChatOpen } = useUiStore.getState();
  if (tab !== "chats" && tab !== "contacts") return false;
  return mobileChatOpen || !window.matchMedia?.(MOBILE).matches;
}

function ackChatMessages(
  get: () => ChatState,
  set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => void,
  chatId: string,
  status: "delivered" | "read"
) {
  const myId = useAuthStore.getState().user?.id;
  if (!myId) return;
  const msgs = get().messages[chatId] ?? [];
  const ids = pickAckIds(msgs, myId, status, get().chats.some(chat => chat.id === chatId && chat.type === "group"));
  if (!ids.length) return;
  sendMessageStatus(ids, status);
  set((s) => ({ messages: applyLocalStatus(s.messages, ids, status) }));
}

interface ChatState {
  chats: Chat[];
  activeChatId: string | null;
  messages: Record<string, Message[]>;
  loadingMessages: boolean;
  e2eReady: boolean | null;
  e2eError: string | null;
  e2eTrust: TrustStatus | null;
  peerFingerprint: string | null;
  peerUserId: string | null;
  showE2ePanel: boolean;
  showMigrationNotice: boolean;

  loadChats: () => Promise<void>;
  /** Нет связи с сервером: показать список чатов, сохранённый на этом устройстве в прошлый раз. */
  loadCachedChats: () => Promise<void>;
  /** Отправить то, что ждёт в очереди исходящих (связь появилась). */
  /** force — связь только что вернулась: не ждать попытку, зависшую, пока её не было. */
  flushOutbox: (force?: boolean) => Promise<void>;
  retryOutbox: (clientId: string) => void;
  discardOutbox: (clientId: string) => void;
  selectChat: (chatId: string) => Promise<void>;
  sendMessage: (
    chatId: string,
    plaintext: string,
    /** Вложение сообщения; у альбома — все его картинки. */
    attachmentId?: string | string[],
    replyToId?: string
  /** Id сообщения на сервере; undefined — встало в очередь без связи (или чата нет). */
  ) => Promise<string | undefined>;
  /** Бросает AttachmentError (или E2EError) с текстом для пользователя. */
  sendImage: (chatId: string, file: File, replyToId?: string) => Promise<void>;
  /**
   * До MAX_ALBUM_IMAGES картинок и подпись одним сообщением. onProgress — сколько картинок уже загружено.
   * Бросает AttachmentError с текстом для пользователя (какая картинка не подошла).
   */
  sendImages: (chatId: string, files: File[], text: string, replyToId?: string, onProgress?: (done: number) => void) => Promise<void>;
  /** Записанное голосовое: зашифровать, загрузить и отправить. */
  sendVoice: (chatId: string, recording: Recording, replyToId?: string) => Promise<void>;
  /** Любой файл до 50 МБ (с Quazar Premium — до 500 МБ): шифруется на устройстве, как фото. onProgress — доля загрузки 0…1. */
  sendFile: (chatId: string, file: File, replyToId?: string, onProgress?: (share: number) => void) => Promise<void>;
  /** Исправить свой текст; в личных чатах — зашифровать заново. */
  editMessage: (chatId: string, messageId: string, plaintext: string) => Promise<void>;
  /** Удалить у всех. */
  deleteMessage: (chatId: string, messageId: string) => Promise<void>;
  /** Удалить у меня (на всех моих устройствах). */
  hideMessage: (chatId: string, messageId: string) => Promise<void>;
  /** Поставить, сменить (emoji) или снять (null) свою реакцию. */
  react: (chatId: string, messageId: string, emoji: string | null) => Promise<void>;
  /** Переслать в другой чат (в том числе в «Записную книжку»); фото и голосовые загружаются заново. */
  forwardMessage: (message: Message, targetChatId: string) => Promise<void>;
  /** «Записная книжка»: найти или создать, не открывая. */
  ensureSavedChat: () => Promise<Chat>;
  /** Открыть «Записная книжка» (создаётся при первом открытии). */
  openSavedChat: () => Promise<void>;
  /** Обратная связь: чат с Quazar_Admin_bot — найти или создать, не открывая. */
  ensureSupportChat: () => Promise<Chat>;
  /** Отправить обращение: картинки загружаются во вложения чата поддержки. */
  createTicket: (kind: TicketKind, text: string, files: File[]) => Promise<Ticket>;
  /** Исправить своё обращение: kept — прежние картинки, которые оставили, files — новые. */
  editTicket: (ticketId: string, kind: TicketKind, text: string, kept: ImageRef[], files: File[]) => Promise<Ticket>;
  /** Исчезающие сообщения: секунды или null — выключить. */
  setChatTtl: (chatId: string, ttlSeconds: number | null) => Promise<void>;
  /** Мои отложенные сообщения по чатам (текст уже расшифрован). */
  scheduled: Record<string, ScheduledView[]>;
  loadScheduled: (chatId: string) => Promise<void>;
  scheduleMessage: (chatId: string, plaintext: string, at: Date, replyToId?: string) => Promise<void>;
  cancelScheduled: (chatId: string, id: string) => Promise<void>;
  /** Открыть чат и прокрутить к сообщению (из напоминания). */
  revealRequest: { chatId: string; messageId: string } | null;
  /** Открыть чат и прокрутить к сообщению (догружает историю, если оно старое). */
  openMessage: (chatId: string, messageId: string) => Promise<void>;
  /** Есть ли в истории сообщения старше загруженных. */
  historyDone: Record<string, boolean>;
  /** Догрузить историю, пока не встретится messageId (или не кончится). true — нашли. */
  loadUntil: (chatId: string, messageId: string) => Promise<boolean>;
  /** Догрузить ещё страницу истории (для поиска). false — больше нечего. */
  loadOlder: (chatId: string) => Promise<boolean>;
  /** Закреплённые (свежие первыми); нет записи — ещё не загружали. */
  pins: Record<string, Message[]>;
  loadPins: (chatId: string) => Promise<void>;
  pinMessage: (chatId: string, messageId: string, pinned: boolean) => Promise<void>;
  clearRevealRequest: () => void;
  /** Общие фоны чатов, уже расшифрованные: chatId → картинка. Нет ключа — фона нет. */
  backgrounds: Record<string, ImageRef>;
  /** Сменить общий фон чата (null — убрать); собеседник увидит его сразу. */
  setChatBackground: (chatId: string, file: File | null) => Promise<void>;
  openDirectChat: (userId: string) => Promise<void>;
  dismissMigrationNotice: () => void;
  setShowE2ePanel: (show: boolean) => void;
  verifyActivePeer: () => Promise<void>;
  acceptActivePeerKey: () => Promise<void>;
  /** Закрыть пометку «у собеседника новый ключ». */
  dismissPeerKeyNotice: () => Promise<void>;
  refreshE2EStatus: () => Promise<void>;
}

export interface ScheduledView {
  id: string;
  text: string;
  sendAt: string;
  replyToId: string | null;
}

const sentPlaintextById = new Map<string, string>();

const NO_DEVICE_KEY_ERROR =
  "Личные сообщения на этом устройстве пока не читаются — откройте переписку.";

const LOCKED_NEEDS_RESTORE = "🔒 Откройте переписку на этом устройстве, чтобы прочитать сообщение";
const LOCKED_FOREIGN_KEY = "🔒 Сообщение пришло на ваше прежнее устройство — откроется здесь, когда вы зайдёте в Quazar на нём";

/** Сообщение не расшифровалось на этом устройстве — его не исправить и не скопировать. */
export function isUnreadable(payload: string): boolean {
  return payload === LOCKED_NEEDS_RESTORE || payload === LOCKED_FOREIGN_KEY;
}

/**
 * История с сервера плюс сообщения, пришедшие, пока она грузилась: без повторов (версия с сервера
 * главнее), по времени отправки.
 */
export function mergeHistory(fetched: Message[], ...extra: Message[][]): Message[] {
  const seen = new Set(fetched.map((m) => m.id));
  const added: Message[] = [];
  for (const list of extra) {
    for (const m of list) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      added.push(m);
    }
  }
  if (!added.length) return fetched;
  const at = (m: Message) => Date.parse(m.created_at) || 0;
  return [...fetched, ...added].sort((a, b) => at(a) - at(b));
}

async function openPayload(payload: string, keys: DecryptionKey[]): Promise<string | null> {
  if (!isEncrypted(payload)) return payload;
  for (const key of keys) {
    const plain = await decryptMessage(payload, key);
    if (plain !== null) return plain;
  }
  return null;
}

async function tryDecrypt(payload: string, keys: DecryptionKey[]): Promise<string> {
  const plain = await openPayload(payload, keys);
  if (plain !== null) return plain;
  return useE2EStore.getState().status === "needs_restore"
    ? LOCKED_NEEDS_RESTORE
    : LOCKED_FOREIGN_KEY;
}

/** Реакции, которые не расшифровались, не показываем вовсе. */
async function openReactions(
  reactions: MessageReaction[] | undefined,
  keys: DecryptionKey[]
): Promise<MessageReaction[]> {
  const opened = await Promise.all(
    (reactions ?? []).map(async (r) => {
      const payload = await openPayload(r.payload, keys);
      return payload === null ? null : { ...r, payload };
    })
  );
  return opened.filter((r): r is MessageReaction => r !== null);
}

/** Сообщение с сервера — расшифровать вместе с цитатой и реакциями, снять обёртку пересылки. */
async function openMessage(m: Message, keys: DecryptionKey[]): Promise<Message> {
  const { payload, forwardedFrom, preview } = unwrapForward(await tryDecrypt(m.payload, keys));
  return {
    ...m,
    payload,
    forwarded_from: forwardedFrom,
    link_preview: preview,
    reply_to: m.reply_to
      ? { ...m.reply_to, payload: unwrapForward(await tryDecrypt(m.reply_to.payload, keys)).payload }
      : null,
    reactions: await openReactions(m.reactions, keys),
  };
}

/** Ключ устройства, только если он совпадает с ключом аккаунта. */
async function loadAccountKeys() {
  if (useE2EStore.getState().status !== "ready") return null;
  return loadKeys();
}

/** Текст для отправки в чат: в личном — зашифрованный E2E для собеседника и для себя (ENC2). */
async function sealForChat(chat: Chat, myId: string, plaintext: string): Promise<string> {
  // Группы и чат поддержки — без E2E (поддержку читает команда Квазара).
  if (chat.type === "group" || chat.type === "support" || chat.type === "news") return plaintext;

  let myPublicKey: string;
  try {
    const keys = await loadAccountKeys();
    if (!keys) throw new E2EError("NO_OWN_KEY", NO_DEVICE_KEY_ERROR);
    myPublicKey = keys.publicKey;
  } catch (err) {
    if (err instanceof E2EError) throw err;
    throw new E2EError(
      "NO_OWN_KEY",
      "Не удалось загрузить ключи шифрования на этом устройстве"
    );
  }

  // «Записная книжка» — только себе.
  if (chat.type === "saved") return encryptMessage(plaintext, myPublicKey, myPublicKey);

  const otherUserId = getOtherUserId(chat, myId);
  if (!otherUserId) {
    throw new E2EError("NO_RECIPIENT_KEY", "Не удалось определить собеседника");
  }

  const trust = await resolvePeerTrust(otherUserId, myPublicKey);
  if (trust.status === "missing") {
    throw new E2EError(
      "NO_RECIPIENT_KEY",
      "Собеседник ещё не настроил шифрование. Отправка недоступна."
    );
  }
  if (trust.status === "changed") {
    throw new E2EError(
      "KEY_CHANGED",
      "Ключ собеседника изменился. Подтвердите новый ключ перед отправкой."
    );
  }

  return encryptMessage(plaintext, trust.publicKey!, myPublicKey);
}

/** Картинку — уменьшить, зашифровать и загрузить во вложения чата. */
async function uploadChatImage(chatId: string, file: File): Promise<ImageRef> {
  if (file.size > MAX_SOURCE_BYTES) {
    throw new AttachmentError("Файл больше 50 МБ — такую картинку не отправить");
  }
  const source = new Uint8Array(await file.arrayBuffer());
  const sourceMime = detectImageMime(source);
  if (!sourceMime) {
    throw new AttachmentError("Можно отправлять только картинки: JPEG, PNG, GIF или WebP");
  }
  // Уменьшаем до 2560 px и пережимаем в JPEG; на сервер уходит уже это.
  const { bytes, mime, w, h } = await prepareImage(source, sourceMime);

  const { blob, key } = encryptFile(bytes);
  const { id } = await attachmentsApi.upload(chatId, blob);
  seedImageUrl(id, bytes, mime);
  return { id, key, mime, w, h, size: bytes.length };
}

/** Общий фон чата: расшифровать и разобрать. null — фона нет или его не прочитать. */
async function openBackground(payload: string | null | undefined): Promise<ImageRef | null> {
  if (!payload) return null;
  return parseImage(await tryDecrypt(payload, await loadDecryptionKeys()));
}

function lastActivity(chat: Chat): number {
  return Date.parse(chat.last_activity_at ?? chat.created_at);
}

/** Свежие сверху. */
function sortByActivity(chats: Chat[]): Chat[] {
  return [...chats].sort((a, b) => lastActivity(b) - lastActivity(a));
}

/** Поднимает чат вверх списка после нового сообщения или звонка. */
function touchChat(chats: Chat[], chatId: string, at: string): Chat[] {
  const chat = chats.find((c) => c.id === chatId);
  if (!chat || lastActivity(chat) >= Date.parse(at)) return chats;
  return sortByActivity(
    chats.map((c) => (c.id === chatId ? { ...c, last_activity_at: at } : c))
  );
}

function withLastMessage(chats: Chat[], msg: Message): Chat[] {
  return chats.map((c) => {
    if (c.id !== msg.chat_id) return c;
    const prev = c.last_message;
    if (prev && Date.parse(prev.created_at) > Date.parse(msg.created_at)) return c;
    return { ...c, last_message: msg };
  });
}

/** Отметка «прочитано до» с другого моего устройства: входящие до неё — прочитаны. */
export function applyReadUpTo(
  messages: Record<string, Message[]>,
  chatId: string,
  myId: string,
  upTo: number
): Record<string, Message[]> {
  const list = messages[chatId];
  if (!list) return messages;
  let changed = false;
  const next = list.map((m) => {
    if (!m.sender_id || m.sender_id === myId || Date.parse(m.created_at) > upTo) return m;
    if (m.status === "read" && m.read_by_me !== false) return m;
    changed = true;
    return { ...m, status: "read" as const, read_by_me: true };
  });
  return changed ? { ...messages, [chatId]: next } : messages;
}

/**
 * Свежая страница истории поверх загруженной ленты. В её промежутке верим серверу
 * (удалённые за это время пропадут), старше — оставляем как было. Не сошлись — разрыв:
 * берём свежую страницу, а более старое догрузится прокруткой.
 */
export function mergeLatestPage(
  cached: Message[],
  fresh: Message[],
  wholeHistory: boolean
): { messages: Message[]; gap: boolean } {
  if (wholeHistory || !fresh.length) return { messages: wholeHistory ? fresh : cached, gap: false };
  const freshIds = new Set(fresh.map((m) => m.id));
  if (!cached.some((m) => freshIds.has(m.id))) return { messages: fresh, gap: true };
  const from = Date.parse(fresh[0].created_at);
  const older = cached.filter((m) => Date.parse(m.created_at) < from && !freshIds.has(m.id));
  return { messages: [...older, ...fresh], gap: false };
}

function getOtherUserId(chat: Chat, myId: string): string | null {
  if (chat.type !== "direct") return null;
  return chat.members.find((m) => m.user.id !== myId)?.user.id ?? null;
}

function trustToUi(trust: TrustCheckResult): {
  ready: boolean;
  error: string | null;
} {
  if (trust.status === "missing") {
    return {
      ready: false,
      error: "Собеседник ещё не настроил шифрование. Отправка недоступна.",
    };
  }
  if (trust.status === "changed") {
    return {
      ready: false,
      error:
        "Ключ собеседника изменился. Проверьте код безопасности и подтвердите новый ключ.",
    };
  }
  return { ready: true, error: null };
}

async function checkDirectE2E(
  chat: Chat,
  myId: string
): Promise<{ ready: boolean; error: string | null; trust: TrustCheckResult | null }> {
  let myPublicKey: string;
  try {
    const keys = await loadAccountKeys();
    if (!keys) return { ready: false, error: NO_DEVICE_KEY_ERROR, trust: null };
    myPublicKey = keys.publicKey;
  } catch {
    return {
      ready: false,
      error: "Не удалось загрузить ключи шифрования на этом устройстве",
      trust: null,
    };
  }

  const otherUserId = getOtherUserId(chat, myId);
  if (!otherUserId) {
    return { ready: false, error: "Не удалось определить собеседника", trust: null };
  }

  const trust = await resolvePeerTrust(otherUserId, myPublicKey);
  const ui = trustToUi(trust);
  return { ...ui, trust };
}

/** Сообщения с сервера (например, для галереи) — расшифровать, как в ленте. */
/** Столько сообщений отдаёт сервер за раз; меньше — история кончилась. */
const HISTORY_PAGE = 50;
/** Чат с самим собой (тип saved). */
export const SAVED_CHAT_TITLE = "Записная книжка";
/** Глубже 2000 сообщений за переходом к старому сообщению не ходим. */
const MAX_HISTORY_PAGES = 40;

/** Прежние версии исправленного сообщения (история правок) — расшифровать, как само сообщение. */
export async function openRevisionPayloads(payloads: string[]): Promise<string[]> {
  const keys = await loadDecryptionKeys();
  return Promise.all(payloads.map(async (p) => unwrapForward(await tryDecrypt(p, keys)).payload));
}

export async function openMessages(raw: Message[]): Promise<Message[]> {
  const keys = await loadDecryptionKeys();
  return Promise.all(raw.map((m) => openMessage(m, keys)));
}

/** Список чатов с сервера (или из сохранённого) — с расшифрованными превью, как в ленте. */
async function openChatList(raw: Chat[]): Promise<Chat[]> {
  const lasts = raw.flatMap((c) => (c.last_message ? [c.last_message] : []));
  const opened = new Map(
    (await openMessages(lasts).catch(() =>
      lasts.map((m) => ({ ...m, payload: "Сообщение недоступно" }))
    )).map((m) => [m.id, m])
  );
  return raw.map((c) =>
    c.last_message ? { ...c, last_message: opened.get(c.last_message.id) ?? null } : c
  );
}

/** Сколько последних сообщений чата хранить на устройстве для офлайн-режима. */
const HISTORY_CACHE_LIMIT = 200;
const historySnapshot = (chatId: string) => `messages:${chatId}`;
/** Без связи запрос отправки ждём не дольше — дальше сообщение остаётся в очереди. */
const OUTBOX_SEND_TIMEOUT_MS = 20_000;
/** Пока в очереди есть ждущие, пробуем отправить их так часто (вдруг сокет закрыт, а HTTP проходит). */
const OUTBOX_RETRY_MS = 20_000;

/** Без связи: статус шифрования личного чата — по ключу собеседника, проверенному здесь раньше. */
async function cachedDirectE2E(
  chat: Chat,
  myId: string
): Promise<{ ready: boolean; error: string | null; trust: TrustCheckResult | null }> {
  const keys = await loadAccountKeys().catch(() => null);
  if (!keys) return { ready: false, error: NO_DEVICE_KEY_ERROR, trust: null };
  const otherUserId = getOtherUserId(chat, myId);
  const known = otherUserId ? getTrustedKey(otherUserId) : null;
  if (!otherUserId || !known) return { ready: true, error: null, trust: null };
  const trust = await resolvePeerTrust(otherUserId, keys.publicKey, known.publicKey);
  return { ...trustToUi(trust), trust };
}

/** Что из ленты сохранить на устройстве: последние сообщения, без исчезающих. */
function historyToKeep(messages: Message[]): Message[] {
  return messages.filter((m) => !m.expires_at).slice(-HISTORY_CACHE_LIMIT);
}

/** Не дождались ответа — для очереди это «нет связи» (как обрыв), а не отказ сервера. */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error("Сервер не ответил"), { isAxiosError: true })), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Почему сервер не принял сообщение из очереди — для подписи «Не отправлено». */
function outboxError(err: unknown): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  if (typeof detail === "string" && detail) return detail;
  if (err instanceof Error && err.message && !(err as { isAxiosError?: boolean }).isAxiosError) return err.message;
  return "Сервер не принял сообщение";
}

/** Чат, открытый из сохранённого без связи: свежая история с сервера заменит его целиком. */
const historyFromCache = new Set<string>();

/** Чей список чатов уже пришёл с сервера на этой странице: сохранённый тогда не нужен. */
let chatsFromServerFor: string | null = null;

/** Название чата для подписей: имя собеседника, название группы или «Записная книжка». */
export function chatTitle(chat: Chat | undefined, myId = useAuthStore.getState().user?.id): string {
  if (!chat) return "чат";
  if (chat.type === "saved") return SAVED_CHAT_TITLE;
  if (chat.type === "group") return chat.name ?? "Группа";
  return displayName(chat.members.find((m) => m.user.id !== myId)?.user) ?? "Собеседник";
}

/** Исчезнувшие сообщения убираем сами, не дожидаясь события сервера (он чистит раз в 5 с). */
const EXPIRY_TICK_MS = 5000;

export const useChatStore = create<ChatState>((set, get) => {
  let scheduledRevision = 0;
  let summaryTimer: ReturnType<typeof setTimeout> | null = null;
  const refreshSummaries = () => {
    if (summaryTimer) clearTimeout(summaryTimer);
    const userId = useAuthStore.getState().user?.id;
    summaryTimer = setTimeout(() => {
      summaryTimer = null;
      if (userId && useAuthStore.getState().user?.id === userId) void get().loadChats().catch(() => {});
    }, 150);
  };
  /**
   * Зашифровать и отправить текст. Ответ сервера сразу кладём в ленту: без сокета эха не будет,
   * а придёт — склеится по id.
   */
  const deliverText = async (
    chat: Chat, myId: string, plaintext: string, attachmentId?: string | string[], replyToId?: string,
    clientId?: string, timeoutMs?: number,
  ): Promise<string> => {
    const payload = await sealForChat(chat, myId, plaintext);
    const targets = chat.type === "direct" ? chat.members.filter(member => member.user.id !== myId && mentionsName(plaintext, member.user.username)).map(member => member.user.id) : [];
    const msg = await messagesApi.send(chat.id, payload, attachmentId, replyToId, targets, clientId, timeoutMs);
    // Мгновенный echo по WS; история читается через ENC2 self-box.
    if (payload !== plaintext) sentPlaintextById.set(msg.id, plaintext);
    if (!clientId) return msg.id;
    const [opened] = await openMessages([msg]).catch(() => [null]);
    if (!opened || useAuthStore.getState().user?.id !== myId) return msg.id;
    set((s) => {
      const list = s.messages[chat.id];
      if (!list || list.some((m) => m.id === opened.id)) return s;
      rememberIncoming(opened.id);
      return { messages: { ...s.messages, [chat.id]: [...list, opened] }, chats: touchChat(s.chats, chat.id, opened.created_at) };
    });
    return msg.id;
  };
  let flushing = false;
  let flushRun = 0;
  const scheduledRequests = new Map<string, number>();
  if (typeof window !== "undefined") {
    window.setInterval(() => {
      const now = Date.now();
      const { messages } = get();
      let changed = false;
      const next: Record<string, Message[]> = {};
      for (const [chatId, msgs] of Object.entries(messages)) {
        const kept = msgs.filter((m) => !m.expires_at || Date.parse(m.expires_at) > now);
        if (kept.length !== msgs.length) changed = true;
        next[chatId] = kept;
      }
      if (changed) set({ messages: next });
    }, EXPIRY_TICK_MS);
  }

  /** Запомнить фон чата: payload — как на сервере, ref — расшифрованный. */
  function applyBackground(chatId: string, payload: string | null, ref: ImageRef | null) {
    set((s) => {
      const backgrounds = { ...s.backgrounds };
      if (ref) backgrounds[chatId] = ref;
      else delete backgrounds[chatId];
      return {
        backgrounds,
        chats: s.chats.map((c) => (c.id === chatId ? { ...c, background: payload } : c)),
      };
    });
  }

  /** Расшифровать фоны всех чатов (после загрузки списка или смены ключей). */
  async function refreshBackgrounds(chats: Chat[]) {
    const entries = await Promise.all(
      chats.map(async (c) => [c.id, await openBackground(c.background)] as const)
    );
    const backgrounds: Record<string, ImageRef> = {};
    for (const [id, ref] of entries) if (ref) backgrounds[id] = ref;
    set({ backgrounds });
  }

  /**
   * Новые сообщения для чатов, чья история сейчас загружается: вольются в неё, когда она придёт.
   * Чат, который в этой сессии не открывали, в кеше не появляется вовсе — иначе selectChat решит,
   * что история уже загружена, и покажет только то, что пришло после запуска.
   */
  const pendingLoads = new Map<string, Message[]>();
  /** id недавних входящих: то же событие ещё раз (переподключение, две вкладки) — не второй бейдж. */
  const recentIncoming = new Set<string>();
  const RECENT_INCOMING_MAX = 1000;
  function rememberIncoming(id: string) {
    recentIncoming.add(id);
    if (recentIncoming.size > RECENT_INCOMING_MAX) recentIncoming.delete(recentIncoming.values().next().value!);
  }

  /** Изменить загруженные сообщения чата (если чат ещё не открывали — нечего менять). */
  function updateMessages(chatId: string, fn: (msgs: Message[]) => Message[]) {
    set((s) => {
      const msgs = s.messages[chatId];
      return msgs ? { messages: { ...s.messages, [chatId]: fn(msgs) } } : {};
    });
  }

  /** Убрать сообщение; ответы на него остаются, но без цитаты — как после перезагрузки. */
  function removeMessage(chatId: string, messageId: string) {
    updateMessages(chatId, (msgs) =>
      msgs
        .filter((m) => m.id !== messageId)
        .map((m) => (m.reply_to?.id === messageId ? { ...m, reply_to: null } : m))
    );
  }

  socket.on((event) => {
    void (async () => {
      if (event.type === "new_message") {
        const myId = useAuthStore.getState().user?.id;
        let decryptedPayload: string;

        if (myId && event.sender_id === myId && sentPlaintextById.has(event.message_id)) {
          decryptedPayload = sentPlaintextById.get(event.message_id)!;
          sentPlaintextById.delete(event.message_id);
        } else {
          decryptedPayload = await tryDecrypt(event.payload, await loadDecryptionKeys());
        }
        const unwrapped = unwrapForward(decryptedPayload);
        decryptedPayload = unwrapped.payload;

        const msg: Message = {
          id: event.message_id,
          chat_id: event.chat_id,
          sender_id: event.sender_id,
          payload: decryptedPayload,
          status: event.status as Message["status"],
          created_at: event.timestamp,
          expires_at: event.expires_at ?? null,
          forwarded_from: unwrapped.forwardedFrom,
          link_preview: unwrapped.preview,
          reply_to: event.reply_to
            ? {
                ...event.reply_to,
                payload: unwrapForward(
                  await tryDecrypt(event.reply_to.payload, await loadDecryptionKeys())
                ).payload,
              }
            : null,
          reactions: [],
        };
        if (myId !== useAuthStore.getState().user?.id) return;

        let inserted = false;
        set((s) => {
          const cached = s.messages[event.chat_id];
          const pending = pendingLoads.get(event.chat_id);
          if (
            recentIncoming.has(msg.id) ||
            cached?.some(item => item.id === msg.id) ||
            pending?.some(item => item.id === msg.id)
          ) return s;
          rememberIncoming(msg.id);
          inserted = true;
          if (!cached) {
            // История чата ещё не загружена: сообщение придёт вместе с ней.
            pending?.push(msg);
            // А в списке чатов превью — уже это сообщение (в том числе моё, отправленное с телефона).
            return { chats: withLastMessage(touchChat(s.chats, event.chat_id, event.timestamp), msg) };
          }
          return {
            messages: { ...s.messages, [event.chat_id]: [...cached, msg] },
            chats: touchChat(s.chats, event.chat_id, event.timestamp),
          };
        });
        if (!inserted) return;

        let refreshedUnread = false;
        if (!get().chats.find((c) => c.id === event.chat_id)) {
          try {
            await get().loadChats();
            // The server count already includes this first message in a new chat.
            refreshedUnread = get().chats.some(c => c.id === event.chat_id);
          } catch { /* Keep the received message and update the badge locally. */ }
        }

        if (myId && event.sender_id !== myId) {
          if (myId !== useAuthStore.getState().user?.id) return;
          const onScreen = chatOnScreen(get().activeChatId, event.chat_id) && !get().loadingMessages;
          const me = useAuthStore.getState().user;
          const mentionBody = /^(?:ENC1|ENC2|IMG1|FIL1|VOC1|STK1|TKT1):/.test(decryptedPayload) ? "" : decryptedPayload;
          const mentioned = !!event.notification_mentions?.includes(myId) || (!!me && mentionsName(mentionBody, me.username));
          if (!onScreen && !refreshedUnread) {
            useUnreadStore.getState().bump(event.chat_id, get().chats.find(chat => chat.id === event.chat_id)?.type === "group" && mentioned);
          }

          const ackStatus = onScreen ? ("read" as const) : ("delivered" as const);
          sendMessageStatus([msg.id], ackStatus);
          set((s) => ({
            messages: applyLocalStatus(s.messages, [msg.id], ackStatus),
          }));
          if (ackStatus === "read") {
            useUnreadStore.getState().clear(event.chat_id);
          }

          const chat = get().chats.find((c) => c.id === event.chat_id);
          const sender =
            displayName(chat?.members.find((m) => m.user.id === event.sender_id)?.user) ??
            "Новое сообщение";
          // Уровень уведомлений чата: в группе «только упоминания» — @имя, @все или ответ мне.
          if (onScreen) acknowledgeMessage(msg.id);
          if (!useNotifyStore.getState().loaded) {
            try {await useNotifyStore.getState().load();} catch {return;}
          }
          if (myId !== useAuthStore.getState().user?.id) return;
          const replied = msg.reply_to?.sender_id === myId;
          const notify = wants(chatLevel(useNotifyStore.getState().settings, event.chat_id), mentioned, replied);
          if (notify) void notifyIncomingMessage({
            title: sender,
            body: messagePreview(decryptedPayload),
            chatId: event.chat_id,
            isActiveChat: onScreen,
            messageId: msg.id,
            recipientId: myId,
          });
        }
      }

      if (event.type.startsWith("call_") && "chat_id" in event && event.chat_id) {
        const chatId = event.chat_id;
        set((s) => ({ chats: touchChat(s.chats, chatId, new Date().toISOString()) }));
      }

      if (event.type === "message_edited") {
        refreshSummaries();
        const opened = unwrapForward(await tryDecrypt(event.payload, await loadDecryptionKeys()));
        const payload = opened.payload;
        updateMessages(event.chat_id, (msgs) =>
          msgs.map((m) => {
            if (m.id === event.message_id) {
              return { ...m, payload, edited_at: event.edited_at, link_preview: opened.preview };
            }
            if (m.reply_to?.id === event.message_id) return { ...m, reply_to: { ...m.reply_to, payload } };
            return m;
          })
        );
      }

      if (event.type === "message_deleted") {
        refreshSummaries();
        removeMessage(event.chat_id, event.message_id);
        set((s) =>
          s.pins[event.chat_id]
            ? { pins: { ...s.pins, [event.chat_id]: s.pins[event.chat_id].filter((m) => m.id !== event.message_id) } }
            : {}
        );
      }

      if (event.type === "chat_pins" && (get().pins[event.chat_id] || get().activeChatId === event.chat_id)) {
        void get().loadPins(event.chat_id).catch(() => {});
      }

      if (event.type === "message_reaction") {
        const payload =
          event.payload === null
            ? null
            : await openPayload(event.payload, await loadDecryptionKeys());
        updateMessages(event.chat_id, (msgs) =>
          msgs.map((m) =>
            m.id === event.message_id
              ? {
                  ...m,
                  reactions: applyReaction(
                    m.reactions,
                    event.user_id,
                    payload === null ? null : { user_id: event.user_id, payload }
                  ),
                }
              : m
          )
        );
      }

      if (event.type === "chat_ttl") {
        set((s) => ({
          chats: s.chats.map((c) => (c.id === event.chat_id ? { ...c, ttl_seconds: event.ttl_seconds } : c)),
        }));
        const myId = useAuthStore.getState().user?.id;
        if (event.changed_by !== myId) {
          const chat = get().chats.find((c) => c.id === event.chat_id);
          const who = displayName(chat?.members.find((m) => m.user.id === event.changed_by)?.user) ?? "Собеседник";
          notifyInfo({
            title: who,
            body: event.ttl_seconds
              ? `Включил(а) исчезающие сообщения: ${ttlLabel(event.ttl_seconds)}`
              : "Выключил(а) исчезающие сообщения",
            chatId: event.chat_id,
          });
        }
      }

      if (event.type === "scheduled_changed" && get().scheduled[event.chat_id]) {
        await get().loadScheduled(event.chat_id);
      }

      if (event.type === "reminder") {
        const message = get().messages[event.chat_id]?.find((m) => m.id === event.message_id);
        const chat = get().chats.find((c) => c.id === event.chat_id);
        notifyReminder({
          reminderId: event.reminder_id,
          chatId: event.chat_id,
          messageId: event.message_id,
          body: message ? messagePreview(message.payload) : `Сообщение в чате «${chatTitle(chat)}»`,
        });
      }

      if (event.type === "chat_background") {
        applyBackground(event.chat_id, event.background, await openBackground(event.background));
      }

      if (event.type === "message_status") {
        const nextStatus = event.status as Message["status"];
        set((s) => {
          const updated: Record<string, Message[]> = {};
          for (const [chatId, msgs] of Object.entries(s.messages)) {
            updated[chatId] = msgs.map((m) => {
              if (m.id !== event.message_id) return m;
              if (statusRank(nextStatus) <= statusRank(m.status)) return m;
              return { ...m, status: nextStatus };
            });
          }
          return { messages: updated };
        });
      }

      if (event.type === "chat_read") {
        // Прочитал на другом своём устройстве: здесь сообщения до этой отметки тоже прочитаны.
        const myId = useAuthStore.getState().user?.id;
        const upTo = Date.parse(event.read_up_to);
        if (myId && Number.isFinite(upTo)) {
          set((s) => ({ messages: applyReadUpTo(s.messages, event.chat_id, myId, upTo) }));
        }
        // Счётчик — с сервера: после отметки могли прийти ещё сообщения.
        const unread = useUnreadStore.getState();
        if ((unread.counts[event.chat_id] ?? 0) > 0 || (unread.mentions[event.chat_id] ?? 0) > 0) refreshSummaries();
      }

      if (event.type === "message_read_ack") {
        set(state => ({ messages: applyReadAck(state.messages, event.message_ids) }));
        refreshSummaries();
      }

      if (event.type === "user_updated") {
        const auth = useAuthStore.getState();
        // У события нет почты — её сохраняем свою.
        if (auth.user?.id === event.user.id) auth.setUser({ ...auth.user, ...event.user });
        set((st) => ({
          chats: st.chats.map((c) =>
            c.members.some((m) => m.user.id === event.user.id)
              ? {
                  ...c,
                  members: c.members.map((m) => (m.user.id === event.user.id ? { ...m, user: event.user } : m)),
                }
              : c
          ),
        }));
        return;
      }

      if (event.type === "key_archive") void useE2EStore.getState().syncArchive(true);
      if (event.type === "key_changed") {
        invalidateKeyCache(event.user_id);
        const myId = useAuthStore.getState().user?.id;
        if (myId && event.user_id === myId) {
          // Ключ аккаунта сменили на другом устройстве.
          await useE2EStore.getState().sync(myId);
          return;
        }
        // Знакомый собеседник сменил ключ — принимаем сразу, не дожидаясь, пока откроют чат
        // (а сверенный ключ так и останется «changed»: отправка ждёт подтверждения).
        if (myId && getTrustedKey(event.user_id)) {
          const keys = await loadAccountKeys().catch(() => null);
          if (keys) await resolvePeerTrust(event.user_id, keys.publicKey, event.public_key).catch(() => {});
        }
        const chat = get().chats.find((c) => c.id === get().activeChatId);
        if (chat && myId && getOtherUserId(chat, myId) === event.user_id) {
          await get().refreshE2EStatus();
        }
      }
    })();
  });

  useE2EStore.subscribe((st, prev) => {
    // Сменилось состояние ключей или пришли прежние ключи — старые сообщения могли стать читаемыми.
    if (st.status === prev.status && st.keyring === prev.keyring) return;
    if (st.status === "ready" || st.status === "needs_restore") {
      // Ключи устройства изменились: перечитываем историю и статус E2E.
      const activeChatId = get().activeChatId;
      set({ messages: {} });
      if (activeChatId) void get().selectChat(activeChatId);
      // Превью в списке чатов тоже расшифровываем заново.
      void get().loadChats().catch(() => {});
    }
  });

  // Чат снова перед глазами (вернулись во вкладку или окно, в раздел чатов, из списка в чат) —
  // теперь его сообщения прочитаны.
  const ackIfOnScreen = () => {
    const chatId = get().activeChatId;
    if (!chatId || get().loadingMessages || !chatOnScreen(chatId, chatId)) return;
    ackChatMessages(get, set, chatId, "read");
    useUnreadStore.getState().clear(chatId);
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", ackIfOnScreen);
    window.addEventListener("focus", ackIfOnScreen);
  }
  /**
   * Пока сокета не было (сон ноутбука, телефон в фоне, перезапуск сервера), события пропали:
   * новые сообщения, свои отправки с других устройств, отметки «прочитано». Догоняем с сервера.
   */
  let connectedBefore = false;
  const resyncAfterReconnect = async () => {
    const userId = useAuthStore.getState().user?.id;
    if (!userId) return;
    refreshSummaries();
    const activeChatId = get().activeChatId;
    // Неоткрытые сейчас чаты просто перечитаем при открытии.
    set((s) => {
      const messages: Record<string, Message[]> = {};
      const historyDone: Record<string, boolean> = {};
      if (activeChatId && s.messages[activeChatId]) {
        messages[activeChatId] = s.messages[activeChatId];
        if (activeChatId in s.historyDone) historyDone[activeChatId] = s.historyDone[activeChatId];
      }
      return { messages, historyDone };
    });
    if (!activeChatId || pendingLoads.has(activeChatId) || !get().messages[activeChatId]) return;
    try {
      const raw = await messagesApi.list(activeChatId);
      const fresh = await openMessages(raw);
      if (useAuthStore.getState().user?.id !== userId) return;
      set((s) => {
        const cached = s.messages[activeChatId];
        if (!cached) return {};
        const merged = mergeLatestPage(cached, fresh, raw.length < HISTORY_PAGE);
        return {
          messages: { ...s.messages, [activeChatId]: merged.messages },
          historyDone: merged.gap ? { ...s.historyDone, [activeChatId]: false } : s.historyDone,
        };
      });
      for (const m of fresh) rememberIncoming(m.id);
      ackChatMessages(get, set, activeChatId, "delivered");
      ackIfOnScreen();
    } catch {
      /* Следующее переподключение или открытие чата догонит. */
    }
  };
  socket.onStatus(open => {
    if (!open) return;
    // Открылись без связи — на экране сохранённые список чатов и переписка: связь появилась, берём свежие.
    if (connectedBefore || chatsFromServerFor !== useAuthStore.getState().user?.id || historyFromCache.size) void resyncAfterReconnect();
    connectedBefore = true;
    void get().flushOutbox(true);
    ackIfOnScreen();
  });
  useUiStore.subscribe((st, prev) => {
    if (st.tab !== prev.tab || st.mobileChatOpen !== prev.mobileChatOpen) ackIfOnScreen();
  });

  return {
    chats: [],
    activeChatId: null,
    messages: {},
    backgrounds: {},
    loadingMessages: false,
    e2eReady: null,
    e2eError: null,
    e2eTrust: null,
    peerFingerprint: null,
    peerUserId: null,
    showE2ePanel: false,
    showMigrationNotice: false,
    scheduled: {},
    revealRequest: null,
    historyDone: {},
    pins: {},

    dismissMigrationNotice: () => set({ showMigrationNotice: false }),
    setShowE2ePanel: (show) => set({ showE2ePanel: show }),

    refreshE2EStatus: async () => {
      const { activeChatId, chats } = get();
      const myId = useAuthStore.getState().user?.id;
      const chat = chats.find((c) => c.id === activeChatId);
      if (!chat || chat.type !== "direct" || !myId) return;

      const status = await checkDirectE2E(chat, myId);
      const otherUserId = getOtherUserId(chat, myId);
      set({
        e2eReady: status.ready,
        e2eError: status.error,
        e2eTrust: status.trust?.status ?? null,
        peerFingerprint: status.trust?.fingerprint ?? null,
        peerUserId: otherUserId,
      });
    },

    verifyActivePeer: async () => {
      const { peerUserId } = get();
      const myId = useAuthStore.getState().user?.id;
      if (!peerUserId || !myId) return;

      const keys = await loadAccountKeys();
      if (!keys) return;
      await markPeerVerified(peerUserId, keys.publicKey);
      await get().refreshE2EStatus();
    },

    acceptActivePeerKey: async () => {
      const { peerUserId } = get();
      if (!peerUserId) return;

      const keys = await loadAccountKeys();
      if (!keys) return;
      const serverKey = await fetchUserPublicKey(peerUserId);
      if (!serverKey) return;

      await acceptPeerKeyChange(peerUserId, keys.publicKey, serverKey);
      await get().refreshE2EStatus();
    },

    dismissPeerKeyNotice: async () => {
      const { peerUserId } = get();
      if (!peerUserId) return;
      dismissPeerKeyNotice(peerUserId);
      await get().refreshE2EStatus();
    },

    loadChats: async () => {
      const raw = await chatsApi.list();
      const userId = useAuthStore.getState().user?.id;
      if (userId) {
        chatsFromServerFor = userId;
        // Как пришло с сервера: превью личных чатов так и остаются зашифрованными E2E.
        saveSnapshotSoon(userId, "chats", raw);
        // Чат удалён или из него вышли — его сохранённая переписка на устройстве больше не нужна.
        void pruneSnapshots(userId, "messages:", new Set(raw.map((c) => historySnapshot(c.id)))).catch(() => {});
      }
      const chats = await openChatList(raw);
      set({ chats: sortByActivity(chats) });
      // Непрочитанные — как на сервере; чат, который сейчас перед глазами, — прочитан.
      const activeChatId = get().activeChatId;
      const seen = (id: string) => !get().loadingMessages && chatOnScreen(activeChatId, id);
      useUnreadStore.getState().replace(
        Object.fromEntries(
          chats
            .filter((c) => (c.unread_count ?? 0) > 0 && !seen(c.id))
            .map((c) => [c.id, c.unread_count ?? 0])
        ),
        Object.fromEntries(chats.filter(c => c.type === "group" && (c.unread_mentions ?? 0) > 0 && !seen(c.id))
          .map(c => [c.id, c.unread_mentions ?? 0]))
      );
      await refreshBackgrounds(chats);
    },

    loadCachedChats: async () => {
      const userId = useAuthStore.getState().user?.id;
      const stillEmpty = () => chatsFromServerFor !== userId && !get().chats.length && useAuthStore.getState().user?.id === userId;
      if (userId) void loadOutbox(userId);
      if (!userId || !stillEmpty()) return;
      const saved = await loadSnapshot<Chat[]>(userId, "chats").catch(() => null);
      if (!saved || !Array.isArray(saved.value) || !stillEmpty()) return;
      const chats = await openChatList(saved.value);
      // Пока расшифровывали, мог прийти свежий список с сервера — он главнее.
      if (stillEmpty()) set({ chats: sortByActivity(chats) });
    },

    selectChat: async (chatId) => {
      const myId = useAuthStore.getState().user?.id;
      const chat = get().chats.find((c) => c.id === chatId);

      let e2eReady: boolean | null = null;
      let e2eError: string | null = null;
      let e2eTrust: TrustStatus | null = null;
      let peerFingerprint: string | null = null;
      let peerUserId: string | null = null;

      if (chat?.type === "direct" && myId) {
        // Без связи ключ собеседника не спросить — берём проверенный здесь раньше.
        const status = await orOffline(checkDirectE2E(chat, myId), () => cachedDirectE2E(chat, myId));
        e2eReady = status.ready;
        e2eError = status.error;
        e2eTrust = status.trust?.status ?? null;
        peerFingerprint = status.trust?.fingerprint ?? null;
        peerUserId = getOtherUserId(chat, myId);
      } else if (chat?.type === "saved") {
        // «Записная книжка» шифруется своим ключом — нужен только он.
        const keys = await loadAccountKeys().catch(() => null);
        e2eReady = !!keys;
        e2eError = keys ? null : NO_DEVICE_KEY_ERROR;
      }

      set({
        activeChatId: chatId,
        loadingMessages: true,
        e2eReady,
        e2eError,
        e2eTrust,
        peerFingerprint,
        peerUserId,
        showE2ePanel: false,
      });

      const catchUp = () => {
        // History catch-up: mark received messages delivered, and read if visible.
        ackChatMessages(get, set, chatId, "delivered");
        if (chatOnScreen(get().activeChatId, chatId)) {
          ackChatMessages(get, set, chatId, "read");
          useUnreadStore.getState().clear(chatId);
        }
      };

      let offline = false;
      if (!get().messages[chatId]) {
        // Пока история грузится, новые сообщения чата копятся здесь (см. pendingLoads).
        const late: Message[] = pendingLoads.get(chatId) ?? [];
        pendingLoads.set(chatId, late);
        const fromServer = (async () => {
          try {
            const rawMsgs = await messagesApi.list(chatId);
            const keys = await loadDecryptionKeys();
            const decrypted = await Promise.all(rawMsgs.map((m) => openMessage(m, keys)));
            const cachedBefore = historyFromCache.delete(chatId);
            set((s) => ({
              // Показанное из сохранённого заменяем целиком: там могут быть уже удалённые сообщения.
              messages: { ...s.messages, [chatId]: mergeHistory(decrypted, late, cachedBefore ? [] : s.messages[chatId] ?? []) },
              historyDone: { ...s.historyDone, [chatId]: rawMsgs.length < HISTORY_PAGE },
            }));
          } finally {
            if (pendingLoads.get(chatId) === late) pendingLoads.delete(chatId);
          }
        })();
        // Сервер не отвечает — показываем переписку, сохранённую на устройстве; придёт ответ — заменим.
        offline = await orOffline(fromServer.then(() => false), async () => {
          const userId = useAuthStore.getState().user?.id;
          const saved = userId ? await loadSnapshot<Message[]>(userId, historySnapshot(chatId)).catch(() => null) : null;
          if (useAuthStore.getState().user?.id !== userId) return true;
          historyFromCache.add(chatId);
          set((s) => (s.messages[chatId] ? s : {
            messages: { ...s.messages, [chatId]: Array.isArray(saved?.value) ? saved.value : [] },
            historyDone: { ...s.historyDone, [chatId]: true },
          }));
          return true;
        });
        if (offline) {
          void fromServer.then(() => { if (get().activeChatId === chatId) catchUp(); }).catch(() => {});
        }
      }

      set({ loadingMessages: false });
      if (!get().pins[chatId] && !offline) void get().loadPins(chatId).catch(() => {});
      if (!offline) catchUp();
    },

    sendMessage: async (chatId, plaintext, attachmentId, replyToId) => {
      const chat = get().chats.find((c) => c.id === chatId);
      const myId = useAuthStore.getState().user?.id;
      if (!chat || !myId) return;

      if (chat.type === "news") throw new Error("Новостной чат доступен только для чтения");
      if (attachmentId) {
        return deliverText(chat, myId, plaintext, attachmentId, replyToId);
      }
      // Текст без связи не теряем: он встаёт в очередь и уйдёт сам (offline/outbox.ts).
      const clientId = newClientId();
      const queue = () => enqueue(myId, { clientId, chatId, text: plaintext, replyToId: replyToId ?? null });
      if (useConnectionStore.getState().offline) {
        await queue();
        return undefined;
      }
      return orOffline<string | undefined>(deliverText(chat, myId, plaintext, undefined, replyToId, clientId),
        async () => { await queue(); return undefined; });
    },

    flushOutbox: async (force = false) => {
      const userId = useAuthStore.getState().user?.id;
      if (!userId || (flushing && !force)) return;
      const run = ++flushRun;
      flushing = true;
      const current = () => flushRun === run;
      try {
        await loadOutbox(userId);
        const due = useOutboxStore.getState().items.filter((i) => i.state === "waiting" || (force && i.state === "sending"));
        for (const item of due) {
          if (!current() || useAuthStore.getState().user?.id !== userId) break;
          const chat = get().chats.find((c) => c.id === item.chatId);
          if (!chat) {
            // Список чатов ещё сохранённый — подождём свежего; в свежем чата нет — отправить некуда.
            if (chatsFromServerFor === userId) updateOutboxItem(item.clientId, { state: "failed", error: "Чат недоступен" });
            continue;
          }
          updateOutboxItem(item.clientId, { state: "sending" });
          try {
            // Срок — на всё сразу: ключ собеседника тоже спрашивается у сервера и может зависнуть.
            await withTimeout(
              deliverText(chat, userId, item.text, undefined, item.replyToId ?? undefined, item.clientId, OUTBOX_SEND_TIMEOUT_MS),
              OUTBOX_SEND_TIMEOUT_MS + 5000,
            );
            removeOutboxItem(item.clientId);
          } catch (err) {
            // Попытку уже заменила новая (связь вернулась) — её результат решает судьбу сообщения.
            if (!current()) break;
            if (isNetworkError(err)) {
              updateOutboxItem(item.clientId, { state: "waiting" });
              break;
            }
            updateOutboxItem(item.clientId, { state: "failed", error: outboxError(err) });
          }
        }
      } finally {
        if (current()) flushing = false;
      }
    },

    retryOutbox: (clientId) => {
      updateOutboxItem(clientId, { state: "waiting", error: null });
      void get().flushOutbox();
    },

    discardOutbox: (clientId) => removeOutboxItem(clientId),

    sendImage: async (chatId, file, replyToId) => {
      const ref = await uploadChatImage(chatId, file);
      await get().sendMessage(chatId, encodeImage(ref), ref.id, replyToId);
    },

    sendImages: async (chatId, files, text, replyToId, onProgress) => {
      if (!files.length) return;
      if (files.length > MAX_ALBUM_IMAGES) throw new AttachmentError(`В одном сообщении — не больше ${MAX_ALBUM_IMAGES} картинок`);
      const refs: ImageRef[] = [];
      // По очереди: в альбоме — в том же порядке, а память не забивают шесть больших картинок сразу.
      for (const file of files) {
        try {
          refs.push(await uploadChatImage(chatId, file));
        } catch (err) {
          if (err instanceof AttachmentError && files.length > 1) {
            throw new AttachmentError(`«${file.name || "Картинка"}»: ${err.message}`);
          }
          throw err;
        }
        onProgress?.(refs.length);
      }
      await get().sendMessage(chatId, encodeAlbum(refs, text), refs.map((r) => r.id), replyToId);
    },

    sendVoice: async (chatId, recording, replyToId) => {
      if (recording.bytes.length > MAX_IMAGE_BYTES) {
        throw new AttachmentError("Голосовое больше 10 МБ — такое не отправить");
      }
      const { blob, key } = encryptFile(recording.bytes);
      const { id } = await attachmentsApi.upload(chatId, blob);
      seedVoiceUrl(id, recording.bytes, recording.mime);
      const payload = encodeVoice({
        id,
        key,
        mime: recording.mime,
        dur: recording.dur,
        size: recording.bytes.length,
        wave: recording.wave,
      });
      await get().sendMessage(chatId, payload, id, replyToId);
    },

    sendFile: async (chatId, file, replyToId, onProgress) => {
      const premium = !!useAuthStore.getState().user?.premium?.active;
      if (file.size > maxFileBytes(premium)) throw new AttachmentError(fileTooLargeText(premium));
      if (file.size === 0) throw new AttachmentError("Файл пустой");
      const name = cleanFileName(file.name);
      const mime = file.type.slice(0, 127);
      // Видео, которое открывается в этом браузере, — с размерами, длительностью и обложкой.
      const probe = looksLikeVideo({ name, mime }) ? await probeVideo(file) : null;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { blob, key } = encryptFile(bytes);
      const { id } = await attachmentsApi.upload(chatId, blob, onProgress);
      const ids = [id];
      let video: VideoMeta | undefined;
      if (probe) {
        video = { w: probe.w, h: probe.h, dur: Math.round(probe.dur * 10) / 10 };
        if (probe.thumb) {
          try {
            const sealed = encryptFile(probe.thumb.bytes);
            const thumb = await attachmentsApi.upload(chatId, sealed.blob);
            seedImageUrl(thumb.id, probe.thumb.bytes, "image/jpeg");
            video.thumb = {
              id: thumb.id,
              key: sealed.key,
              mime: "image/jpeg",
              w: probe.thumb.w,
              h: probe.thumb.h,
              size: probe.thumb.bytes.length,
            };
            ids.push(thumb.id);
          } catch {
            // Без обложки видео всё равно откроется — карточкой файла.
          }
        }
        const playable = detectVideoMime(bytes);
        if (playable) seedVideo(id, file, playable);
      }
      const payload = encodeFile({ id, key, name, mime, size: bytes.length, ...(video ? { video } : {}) });
      await get().sendMessage(chatId, payload, ids.length > 1 ? ids : id, replyToId);
    },

    editMessage: async (chatId, messageId, plaintext) => {
      const chat = get().chats.find((c) => c.id === chatId);
      const myId = useAuthStore.getState().user?.id;
      if (!chat || !myId) return;

      const payload = await sealForChat(chat, myId, plaintext);
      const out = await messagesApi.edit(chatId, messageId, payload);
      updateMessages(chatId, (msgs) =>
        msgs.map((m) => {
          if (m.id === messageId) return { ...m, payload: plaintext, edited_at: out.edited_at, link_preview: null };
          if (m.reply_to?.id === messageId) return { ...m, reply_to: { ...m.reply_to, payload: plaintext } };
          return m;
        })
      );
    },

    deleteMessage: async (chatId, messageId) => {
      await messagesApi.remove(chatId, messageId);
      removeMessage(chatId, messageId);
    },

    hideMessage: async (chatId, messageId) => {
      await messagesApi.hide(chatId, messageId);
      removeMessage(chatId, messageId);
    },

    react: async (chatId, messageId, emoji) => {
      const chat = get().chats.find((c) => c.id === chatId);
      const myId = useAuthStore.getState().user?.id;
      if (!chat || !myId) return;

      if (emoji === null) {
        await messagesApi.unreact(chatId, messageId);
      } else {
        // В личном чате эмодзи шифруется, как сообщение: сервер не видит, что поставили.
        await messagesApi.react(chatId, messageId, await sealForChat(chat, myId, emoji));
      }
      updateMessages(chatId, (msgs) =>
        msgs.map((m) =>
          m.id === messageId
            ? {
                ...m,
                reactions: applyReaction(
                  m.reactions,
                  myId,
                  emoji === null ? null : { user_id: myId, payload: emoji }
                ),
              }
            : m
        )
      );
    },

    setChatBackground: async (chatId, file) => {
      const chat = get().chats.find((c) => c.id === chatId);
      const myId = useAuthStore.getState().user?.id;
      if (!chat || !myId) return;
      if (!file) {
        await chatsApi.removeBackground(chatId);
        applyBackground(chatId, null, null);
        return;
      }
      const ref = await uploadChatImage(chatId, file);
      const payload = await sealForChat(chat, myId, encodeImage(ref));
      await chatsApi.setBackground(chatId, payload, ref.id);
      applyBackground(chatId, payload, ref);
    },

    forwardMessage: async (message, targetChatId) => {
      const source = get().chats.find((c) => c.id === message.chat_id);
      const from =
        message.forwarded_from ??
        displayName(source?.members.find((m) => m.user.id === message.sender_id)?.user) ??
        "Неизвестный";
      let body = message.payload;
      let attachmentId: string | string[] | undefined;

      // Альбом: каждую картинку — заново в целевой чат.
      const album = parseImage(body) ? null : parseAlbum(body);
      if (album) {
        const images: ImageRef[] = [];
        for (const ref of album.images) {
          const bytes = decryptFile(await attachmentsApi.download(message.chat_id, ref.id), ref.key);
          if (!bytes) throw new AttachmentError("Не удалось прочитать вложение — оно могло устареть");
          const { blob, key } = encryptFile(bytes);
          const { id } = await attachmentsApi.upload(targetChatId, blob);
          seedImageUrl(id, bytes, ref.mime);
          images.push({ ...ref, id, key });
        }
        await get().sendMessage(targetChatId, encodeForward(from, encodeAlbum(images, album.text)), images.map((i) => i.id));
        return;
      }

      // Картинку, голосовое и файл заново шифруем и загружаем в целевой чат: вложение привязано к чату.
      const image = parseImage(body);
      const voice = image ? null : parseVoice(body);
      const file = image || voice ? null : parseFile(body);
      if (image || voice || file) {
        // Не через blob: URL — fetch к нему запрещён CSP (connect-src).
        const ref = image ?? voice ?? file!;
        const bytes = decryptFile(await attachmentsApi.download(message.chat_id, ref.id), ref.key);
        if (!bytes) throw new AttachmentError("Не удалось прочитать вложение — оно могло устареть");
        const { blob, key } = encryptFile(bytes);
        const { id } = await attachmentsApi.upload(targetChatId, blob);
        attachmentId = id;
        // Обложка видео — тоже вложение исходного чата: переносим и её, а не вышло — пересылаем без неё.
        const thumb = file?.video?.thumb;
        let video = file?.video ? { ...file.video, thumb: undefined as ImageRef | undefined } : undefined;
        if (thumb && video) {
          try {
            const thumbBytes = decryptFile(await attachmentsApi.download(message.chat_id, thumb.id), thumb.key);
            if (thumbBytes) {
              const sealed = encryptFile(thumbBytes);
              const up = await attachmentsApi.upload(targetChatId, sealed.blob);
              seedImageUrl(up.id, thumbBytes, thumb.mime);
              video = { ...video, thumb: { ...thumb, id: up.id, key: sealed.key } };
              attachmentId = [id, up.id];
            }
          } catch {
            // без обложки
          }
          if (!video.thumb) delete video.thumb;
        }
        if (image) {
          seedImageUrl(id, bytes, image.mime);
          body = encodeImage({ ...image, id, key });
        } else if (file) {
          body = encodeFile({ ...file, id, key, ...(video ? { video } : {}) });
        } else {
          seedVoiceUrl(id, bytes, voice!.mime);
          body = encodeVoice({ ...voice!, id, key });
        }
      }
      await get().sendMessage(targetChatId, encodeForward(from, body), attachmentId);
    },

    ensureSavedChat: async () => {
      const known = get().chats.find((c) => c.type === "saved");
      if (known) return known;
      const chat = await chatsApi.openSaved();
      set((s) => ({
        chats: s.chats.find((c) => c.id === chat.id) ? s.chats : [chat, ...s.chats],
      }));
      return chat;
    },

    openSavedChat: async () => {
      const chat = await get().ensureSavedChat();
      await get().selectChat(chat.id);
    },

    ensureSupportChat: async () => {
      const known = get().chats.find((c) => c.type === "support");
      if (known) return known;
      const chat = await supportApi.openChat();
      set((s) => ({
        chats: s.chats.find((c) => c.id === chat.id) ? s.chats : [chat, ...s.chats],
      }));
      return chat;
    },

    createTicket: async (kind, text, files) => {
      const chat = await get().ensureSupportChat();
      const images: ImageRef[] = [];
      for (const file of files) images.push(await uploadChatImage(chat.id, file));
      return supportApi.createTicket({ kind, text, images });
    },

    editTicket: async (ticketId, kind, text, kept, files) => {
      const chat = await get().ensureSupportChat();
      const images: ImageRef[] = [...kept];
      for (const file of files) images.push(await uploadChatImage(chat.id, file));
      return supportApi.editTicket(ticketId, { kind, text, images });
    },

    setChatTtl: async (chatId, ttlSeconds) => {
      await chatsApi.setTtl(chatId, ttlSeconds);
      set((s) => ({
        chats: s.chats.map((c) => (c.id === chatId ? { ...c, ttl_seconds: ttlSeconds } : c)),
      }));
    },

    loadScheduled: async (chatId) => {
      const userId = useAuthStore.getState().user?.id;
      const request = ++scheduledRevision;
      scheduledRequests.set(chatId, request);
      const items = await scheduledApi.list(chatId);
      const keys = await loadDecryptionKeys();
      const views = await Promise.all(
        items.map(async (item) => ({
          id: item.id,
          text: messagePreview(unwrapForward(await tryDecrypt(item.payload, keys)).payload),
          sendAt: item.send_at,
          replyToId: item.reply_to_id,
        }))
      );
      if (userId !== useAuthStore.getState().user?.id || scheduledRequests.get(chatId) !== request) return;
      set((s) => ({ scheduled: { ...s.scheduled, [chatId]: views } }));
    },

    scheduleMessage: async (chatId, plaintext, at, replyToId) => {
      const chat = get().chats.find((c) => c.id === chatId);
      const myId = useAuthStore.getState().user?.id;
      if (!chat || !myId) throw new Error("Чат недоступен — откройте его заново");
      // Шифруем сейчас: сервер хранит и в срок отправит уже готовый шифротекст.
      const payload = await sealForChat(chat, myId, plaintext);
      const targets = chat.type === "direct" ? chat.members.filter(member => member.user.id !== myId && mentionsName(plaintext, member.user.username)).map(member => member.user.id) : [];
      const item = await scheduledApi.create(chatId, payload, at, replyToId, targets);
      if (myId !== useAuthStore.getState().user?.id) return;
      scheduledRequests.set(chatId, ++scheduledRevision);
      // Успешную запись в очередь не превращаем в ошибку из-за повторного GET:
      // иначе повторное подтверждение создаст дубликат.
      set((s) => ({
        scheduled: {
          ...s.scheduled,
          [chatId]: [
            ...(s.scheduled[chatId] ?? []).filter((x) => x.id !== item.id),
            { id: item.id, text: messagePreview(unwrapForward(plaintext).payload), sendAt: item.send_at, replyToId: item.reply_to_id },
          ].sort((a, b) => Date.parse(a.sendAt) - Date.parse(b.sendAt)),
        },
      }));
    },

    cancelScheduled: async (chatId, id) => {
      const userId = useAuthStore.getState().user?.id;
      await scheduledApi.cancel(chatId, id);
      if (userId !== useAuthStore.getState().user?.id) return;
      scheduledRequests.set(chatId, ++scheduledRevision);
      set((s) => ({
        scheduled: { ...s.scheduled, [chatId]: (s.scheduled[chatId] ?? []).filter((x) => x.id !== id) },
      }));
    },

    openMessage: async (chatId, messageId) => {
      if (get().activeChatId !== chatId) await get().selectChat(chatId);
      await get().loadUntil(chatId, messageId);
      set({ revealRequest: { chatId, messageId } });
    },

    loadOlder: async (chatId) => {
      if (get().historyDone[chatId]) return false;
      const loaded = get().messages[chatId] ?? [];
      const page = await messagesApi.list(chatId, loaded[0]?.id);
      const opened = await openMessages(page);
      set((s) => {
        const current = s.messages[chatId] ?? [];
        const known = new Set(current.map((m) => m.id));
        return {
          messages: { ...s.messages, [chatId]: [...opened.filter((m) => !known.has(m.id)), ...current] },
          historyDone: { ...s.historyDone, [chatId]: page.length < HISTORY_PAGE },
        };
      });
      return page.length >= HISTORY_PAGE;
    },

    loadUntil: async (chatId, messageId) => {
      for (let i = 0; i < MAX_HISTORY_PAGES; i++) {
        if ((get().messages[chatId] ?? []).some((m) => m.id === messageId)) return true;
        if (!(await get().loadOlder(chatId))) break;
      }
      return (get().messages[chatId] ?? []).some((m) => m.id === messageId);
    },

    loadPins: async (chatId) => {
      const opened = await openMessages(await messagesApi.pins(chatId));
      set((s) => ({ pins: { ...s.pins, [chatId]: opened } }));
    },

    pinMessage: async (chatId, messageId, pinned) => {
      if (pinned) await messagesApi.pin(chatId, messageId);
      else await messagesApi.unpin(chatId, messageId);
      await get().loadPins(chatId);
    },

    clearRevealRequest: () => set({ revealRequest: null }),

    openDirectChat: async (userId) => {
      const chat = await chatsApi.createDirect(userId);
      set((s) => ({
        chats: s.chats.find((c) => c.id === chat.id) ? s.chats : [chat, ...s.chats],
      }));
      await get().selectChat(chat.id);
    },
  };
});

if (typeof window !== "undefined") {
  // Переписку открытых чатов сохраняем на устройстве (зашифрованно, offline/vault.ts) — для офлайн-режима.
  useChatStore.subscribe((state, prev) => {
    if (state.messages === prev.messages) return;
    const userId = useAuthStore.getState().user?.id;
    if (!userId) return;
    for (const [chatId, list] of Object.entries(state.messages)) {
      if (list !== prev.messages[chatId] && !historyFromCache.has(chatId)) saveSnapshotSoon(userId, historySnapshot(chatId), historyToKeep(list));
    }
  });
  // Очередь исходящих: связь могла вернуться без сокета (его режут отдельно) — пробуем и сами.
  window.addEventListener("online", () => void useChatStore.getState().flushOutbox(true));
  window.addEventListener(RECONNECT_EVENT, () => void useChatStore.getState().flushOutbox(true));
  window.setInterval(() => {
    if (useOutboxStore.getState().items.some((item) => item.state === "waiting")) void useChatStore.getState().flushOutbox();
  }, OUTBOX_RETRY_MS);
}
