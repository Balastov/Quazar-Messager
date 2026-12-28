import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import PremiumBadge from "./premium/PremiumBadge";
import { isUnreadable, openRevisionPayloads, SAVED_CHAT_TITLE, useChatStore } from "../store/chat";
import { useAuthStore } from "../store/auth";
import { PEER_WIDE_QUERY, useUiStore } from "../store/ui";
import { useCallStore } from "../store/call";
import { E2EError } from "../crypto/errors";
import E2EStatusPanel from "./E2EStatusPanel";
import UserAvatar from "./UserAvatar";
import ProfileLink from "./profile/ProfileLink";
import {
  IconBack,
  IconFormat,
  IconImage,
  IconMore,
  IconPhone,
  IconMic,
  IconPlus,
  IconSearch,
  IconSend,
  IconSmile,
  IconVideo,
} from "./icons";
import s from "./MessageView.module.css";
import { useOutboxStore, type OutboxItem } from "../offline/outbox";
import { unwrapForward } from "../chat/forward";
import m from "./messages/Messages.module.css";
import { usePresence, usePresenceStore, usePresenceText } from "../store/presence";
import { presenceTone } from "../utils/presence";
import LinkifiedText from "./LinkifiedText";
import FormattedText from "./messages/FormattedText";
import EditHistory from "./messages/EditHistory";
import ReadByDialog from "./messages/ReadByDialog";
import { messagesApi } from "../api/messages";
import ComposerInput, { type ComposerHandle } from "./messages/ComposerInput";
import { TallComposerButton, useTallComposer } from "./messages/TallComposer";
import { useCompactComposer } from "../chat/useCompactComposer";
import { messageTime, messageTimeTitle } from "../chat/messageTime";
import { useScheduledSend } from "../chat/useScheduledSend";
import { useComposerDraft } from "../chat/useComposerDraft";
import DraftNotice from "./messages/DraftNotice";
import FormatBar, { useFormatBarOpen } from "./messages/FormatBar";
import Sticker from "./Sticker";
import Ticks from "./Ticks";
import StickerPicker from "./StickerPicker";
import { messagePreview, useStickersStore } from "../store/stickers";
import { stickerFileUrl, type StickerInfo } from "../api/stickers";
import { encodeSticker, parseSticker } from "../stickers/format";
import ChatBackgroundDialog from "./ChatBackgroundDialog";
import { AttachmentError, MAX_ALBUM_IMAGES, parseAlbum } from "../attachments/image";
import ChatAlbum from "./ChatAlbum";
import { KIND_LABEL, isClosed, parseTicket, type TicketCard as TicketData } from "../support/ticket";
import TicketCard from "./support/TicketCard";
import FeedbackDialog from "./support/FeedbackDialog";
import SupportAvatar from "./support/SupportAvatar";
import OfficialBadge from "./support/OfficialBadge";
import f from "./support/Support.module.css";
import { MIN_VOICE_SEC, parseVoice } from "../attachments/voice";
import { maxFileMb, parseFile } from "../attachments/file";
import ChatFile from "./chat/ChatFile";
import { mentionPeople, useMentionSuggest } from "./messages/MentionSuggest";
import { isAllWord } from "../chat/mentions";
import type { MentionKind } from "./LinkifiedText";
import w from "./constellation/Work.module.css";
import CustomStatusBadge from "./status/CustomStatusBadge";
import PinBar from "./messages/PinBar";
import ChatSearchPanel from "./messages/ChatSearchPanel";
import LinkPreviewCard from "./messages/LinkPreviewCard";
import { useComposerPreview } from "../chat/useComposerPreview";
import { encodeWithPreview } from "../chat/linkPreview";
import { canRecordVoice, RecorderError, VoiceRecorder } from "../voice/recorder";
import VoiceMessage from "./voice/VoiceMessage";
import VoiceRecorderBar from "./voice/VoiceRecorderBar";
import ChatActions from "./chat/ChatActions";
import ForwardDialog from "./chat/ForwardDialog";
import { TRAY_IMAGE, useShareStore } from "../platform/androidShare";
import ScheduledBar from "./chat/ScheduledBar";
import SavedAvatar from "./chat/SavedAvatar";
import WhenDialog from "./chat/WhenDialog";
import { ReminderDialog, reminderActions } from "./chat/MessageReminder";
import { reminderFor, useReminders } from "../store/reminders";
import c from "./chat/Chat.module.css";
import { formatAhead } from "../chat/when";
import { timeLeft, ttlLabel } from "../chat/ttl";
import { useIsBlocked } from "../store/blocks";
import { useProfileStore } from "../store/profile";
import { notifyInfo } from "../notifications/notify";
import { apiError } from "./constellation/rules";
import type { Message } from "../api/types";
import { groupReactions, myReaction, toggledReaction } from "../chat/reactions";
import { typingLabel } from "../chat/typing";
import { chatTypingKey, resetTypingThrottle, sendChatTyping, useTyping } from "../store/typing";
import MessageTimeDivider from "./messages/MessageTimeDivider";
import MessageMenu, { type MenuAction } from "./messages/MessageMenu";
import {
  ComposerContext,
  EditedMark,
  ReactionChips,
  ReplyQuote,
  revealMessage,
  useMessageMenuTrigger,
  altClickHint,
} from "./messages/parts";
import { displayName, mentionName } from "../utils/profile";
import { usePhoneLayout } from "../navigation/usePhoneLayout";
import { useMediaQuery } from "../navigation/useMediaQuery";
import { Clock, Copy, Eye, EyeOff, Forward, Image, PanelRightClose, PanelRightOpen, Paperclip, Pencil, Pin, PinOff, Reply, Search, Timer, Trash2, Type, Wallpaper } from "lucide-react";
import Mark from "./constellation/Mark";

const STICKER_SIZE = 160;
/** Сколько столбиков живой волны видно во время записи. */
const LIVE_BARS = 60;

interface Props {
  showBack?: boolean;
  /** Этот экземпляр сейчас на экране и забирает присланное «Поделиться» (на странице их два:
   *  панель для широкого окна и экран чата для телефона, видим один). */
  acceptShare?: boolean;
}

interface PendingImage {
  key: string;
  file: File;
  /** blob: для превью в лотке. */
  url: string;
}

/** Обычный текст (не картинка, не стикер, расшифровался) — его можно исправить и скопировать. */
function isPlainText(payload: string): boolean {
  return (
    !parseAlbum(payload) &&
    !parseSticker(payload) &&
    !parseVoice(payload) &&
    !parseFile(payload) &&
    !parseTicket(payload) &&
    !isUnreadable(payload)
  );
}

/** Версия для истории правок: у обращения — тип и текст, а не служебный JSON карточки. */
function revisionText(payload: string): string {
  const ticket = parseTicket(payload);
  if (!ticket) return payload;
  const images = ticket.images.length ? `\n🖼 ${ticket.images.length}` : "";
  return `${KIND_LABEL[ticket.kind]}: ${ticket.text}${images}`;
}

/** Реакции чата в виде, который понимает общая строка чипов. */
function reactionsOf(msg: Message) {
  return msg.reactions?.map((r) => ({ user_id: r.user_id, emoji: r.payload }));
}

export default function MessageView({ showBack = false, acceptShare = false }: Props) {
  const compactComposer = useCompactComposer();
  const {
    activeChatId,
    chats,
    messages,
    loadingMessages,
    sendMessage,
    sendImages,
    sendVoice,
    sendFile,
    editMessage,
    deleteMessage,
    hideMessage,
    react,
    scheduleMessage,
    revealRequest,
    clearRevealRequest,
    e2eReady,
    e2eError,
    e2eTrust,
    peerFingerprint,
    showE2ePanel,
    showMigrationNotice,
    dismissMigrationNotice,
    setShowE2ePanel,
    verifyActivePeer,
    acceptActivePeerKey,
  } = useChatStore();
  const currentUser = useAuthStore((st) => st.user);
  const setMobileChatOpen = useUiStore((st) => st.setMobileChatOpen);
  const phone = usePhoneLayout();
  const peerWide = useMediaQuery(PEER_WIDE_QUERY);
  const peerShown = useUiStore((st) => (peerWide ? st.peerPanelOpen : st.peerOverlayOpen));
  const startAudioCall = useCallStore((st) => st.startAudioCall);
  const startVideoCall = useCallStore((st) => st.startVideoCall);
  const callPhase = useCallStore((st) => st.phase);
  const [editing, setEditing] = useState<Message | null>(null);
  const draft = useComposerDraft(currentUser?.id, activeChatId ? ["chat", activeChatId] : null, editing?.id ?? null);
  const { text, setText } = draft;
  // Длинный текст: поле можно развернуть до 60% окна (компьютер).
  const tallComposer = useTallComposer(text, activeChatId, !phone);
  const [sendError, setSendError] = useState<string | null>(null);
  const [stickersOpen, setStickersOpen] = useState(false);
  /** Картинки, приготовленные к отправке: уйдут одним сообщением вместе с текстом, когда нажмут «Отправить». */
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const pendingRef = useRef(pendingImages);
  pendingRef.current = pendingImages;
  /** Загрузка альбома: сколько картинок уже на сервере. */
  const [albumProgress, setAlbumProgress] = useState<{ done: number; total: number } | null>(null);
  // Другой чат — лоток пустеет; ссылки на превью освобождаем.
  useEffect(() => () => {
    pendingRef.current.forEach((item) => URL.revokeObjectURL(item.url));
    pendingRef.current = [];
    setPendingImages([]);
  }, [activeChatId]);
  /** Загрузка файла: название и доля 0…1. */
  const [fileUpload, setFileUpload] = useState<{ name: string; share: number } | null>(null);
  const [attachMenu, setAttachMenu] = useState<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const pins = useChatStore((st) => (activeChatId ? st.pins[activeChatId] : undefined));
  const pinMessage = useChatStore((st) => st.pinMessage);
  const openMessage = useChatStore((st) => st.openMessage);
  const docInputRef = useRef<HTMLInputElement>(null);
  const [backgroundOpen, setBackgroundOpen] = useState(false);
  const [menu, setMenu] = useState<{ msg: Message; x: number; y: number } | null>(null);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const [recording, setRecording] = useState<{ elapsed: number; levels: number[] } | null>(null);
  const [sendingVoice, setSendingVoice] = useState(false);
  const [forwarding, setForwarding] = useState<Message | null>(null);
  /** Чью историю правок показать. */
  const [editsOf, setEditsOf] = useState<Message | null>(null);
  // Своё обращение, открытое на правку (карточка в чате с ботом).
  const [editingTicket, setEditingTicket] = useState<{ chatId: string; ticket: TicketData } | null>(null);
  const [readersFor, setReadersFor] = useState<string | null>(null);
  /** Окно «когда»: отложить отправку текста из поля или напомнить о сообщении. */
  const [whenFor, setWhenFor] = useState<{
    kind: "schedule"; chatId: string; text: string; draft: string; replyToId?: string;
  } | null>(null);
  /** «Напомнить…» на сообщении: о каком. */
  const [remindFor, setRemindFor] = useState<Message | null>(null);
  const reminders = useReminders();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composerHandle = useRef<ComposerHandle>(null);
  const [formatOpen, toggleFormat] = useFormatBarOpen();
  const listRef = useRef<HTMLDivElement>(null);
  const stickersByKey = useStickersStore((st) => st.byKey);
  const stickersLoaded = useStickersStore((st) => st.loaded);
  const bottomRef = useRef<HTMLDivElement>(null);
  const typingIds = useTyping(activeChatId ? chatTypingKey(activeChatId) : null);

  const chat = chats.find((c) => c.id === activeChatId);
  const msgs = activeChatId ? (messages[activeChatId] ?? []) : [];
  // Написанное без связи: ждёт в очереди с «часиками» и уйдёт само (offline/outbox.ts).
  const outbox = useOutboxStore((st) => st.items);
  const queued = useMemo(() => (activeChatId ? outbox.filter((item) => item.chatId === activeChatId) : []), [outbox, activeChatId]);
  const isDirect = chat?.type === "direct";
  const isSaved = chat?.type === "saved";
  // Чат с Quazar_Admin_bot: обращения и ответы команды, без E2E.
  const isSupport = chat?.type === "support";
  const isNews = chat?.type === "news";
  const inputDisabled = isNews || !draft.ready || ((isDirect || isSaved) && e2eReady === false);
  const lastId = msgs.length ? msgs[msgs.length - 1].id : null;

  useLayoutEffect(() => {
    setStickersOpen(false);
    setBackgroundOpen(false);
    setMenu(null);
    setReplyTo(null);
    setEditing(null);
    setWhenFor(null);
    // Ушли из чата посреди записи — запись пропадает, микрофон гаснет.
    return () => {
      recorderRef.current?.cancel();
      recorderRef.current = null;
      setRecording(null);
    };
  }, [activeChatId, currentUser?.id]);

  // Вниз — только когда пришло новое сообщение (а не при удалении или реакции).
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [lastId]);

  useEffect(() => {
    setSendError(null);
    setReadersFor(null);
  }, [activeChatId]);

  // Сообщение, на которое отвечаем или которое правим, удалили — убираем и полосу над вводом.
  useEffect(() => {
    if (replyTo && !msgs.some((x) => x.id === replyTo.id)) setReplyTo(null);
    if (editing && !msgs.some((x) => x.id === editing.id)) {
      setEditing(null);
      setText("");
    }
  }, [msgs, replyTo, editing]);

  const closeMenu = useCallback(() => setMenu(null), []);

  // Кто в сети: собеседник в личном чате, сколько участников — в группе.
  // Хуки — до раннего return ниже, иначе при открытии чата их число изменится.
  const presencePeerId =
    chat?.type === "direct"
      ? (chat.members.find((m) => m.user.id !== currentUser?.id)?.user.id ?? null)
      : null;
  const peerPresenceRaw = usePresence(presencePeerId);
  const peerBlocked = useIsBlocked(presencePeerId, "dm");
  const peerCallsBlocked = useIsBlocked(presencePeerId, "calls");

  const openSchedule = () => {
    const value = text.trim();
    if (!value || !activeChatId || inputDisabled || editing) return;
    const preview = composerPreview.preview;
    setWhenFor({
      kind: "schedule", chatId: activeChatId,
      text: preview ? encodeWithPreview(value, preview) : value,
      draft: text, replyToId: replyTo?.id,
    });
  };
  const sendTrigger = useScheduledSend(openSchedule, activeChatId);

  // Открыли чат из напоминания — прокручиваем к сообщению, когда оно в ленте.
  useEffect(() => {
    if (!revealRequest || revealRequest.chatId !== activeChatId || loadingMessages) return;
    if (!revealMessage(listRef.current, revealRequest.messageId)) {
      notifyInfo({ title: "Напоминание", body: "Сообщение уже удалено или слишком давнее" });
    }
    clearRevealRequest();
  }, [revealRequest, activeChatId, loadingMessages, clearRevealRequest]);
  const peerStatusText = usePresenceText(presencePeerId);
  const groupOnline = usePresenceStore((st) =>
    chat?.type === "group"
      ? chat.members.filter((m) => m.user.id !== currentUser?.id && st.byId[m.user.id]?.online).length
      : 0
  );
  // @упоминания — только в группах: подсказка при вводе и подсветка в сообщениях.
  const isGroup = chat?.type === "group";
  const groupNames = useMemo(
    () => (isGroup ? (chat?.members ?? []).filter((m) => m.user.id !== currentUser?.id).map((m) => m.user.username) : []),
    [isGroup, chat?.members, currentUser?.id]
  );
  const mentionKind = useMemo<MentionKind | undefined>(() => {
    if (!isGroup) return undefined;
    const users = new Map((chat?.members ?? []).map((m) => [m.user.username.toLowerCase(), m.user]));
    const kind: MentionKind = (name) => {
      if (isAllWord(name)) return "other";
      const id = users.get(name.toLowerCase())?.id;
      return id ? (id === currentUser?.id ? "me" : "other") : null;
    };
    // Вместо @никнейма — «Имя Фамилия», если указаны.
    kind.label = (name) => {
      const user = users.get(name.toLowerCase());
      return user ? mentionName(user) : undefined;
    };
    return kind;
  }, [isGroup, chat?.members, currentUser?.id]);
  const groupPeople = useMemo(
    () => (isGroup ? mentionPeople((chat?.members ?? []).filter((m) => m.user.id !== currentUser?.id).map((m) => m.user)) : []),
    [isGroup, chat?.members, currentUser?.id]
  );
  const mention = useMentionSuggest({ text, setText, inputRef, names: groupNames, allowAll: isGroup, options: groupPeople });
  const composerPreview = useComposerPreview(text, !editing);

  // Открыли чат — сразу печатаем, без клика по полю. Поле ждало ключей — фокус, когда дождалось.
  // На сенсорных экранах не трогаем: клавиатура закрыла бы переписку.
  useEffect(() => {
    if (!activeChatId || inputDisabled) return;
    if (!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) return;
    inputRef.current?.focus();
  }, [activeChatId, inputDisabled]);

  // Прислали из другого приложения и выбрали этот чат: текст — в поле, картинки — в лоток,
  // остальное — файлами. Ждём, пока поле готово (черновик восстановлен, ключи на месте).
  // Хуки — до «Выберите чат» ниже; handleDropped объявлен позже, берём свежий через ref.
  const dropRef = useRef<(files: File[]) => void>(() => {});
  const shareDelivery = useShareStore((st) => st.delivery);
  useEffect(() => {
    if (!acceptShare || !shareDelivery || !activeChatId || inputDisabled || editing) return;
    const share = useShareStore.getState().takeDelivery(activeChatId);
    if (!share) return;
    if (share.text) setText((current) => (current.trim() ? `${current.trimEnd()}\n${share.text}` : share.text));
    if (share.files.length) dropRef.current(share.files);
    else inputRef.current?.focus();
  }, [acceptShare, shareDelivery, activeChatId, inputDisabled, editing, setText]);

  if (!activeChatId) {
    return (
      <div className={s.empty}>
        {showBack && (
          <button
            type="button"
            className={s.emptyBack}
            onClick={() => setMobileChatOpen(false)}
          >
            <IconBack /> К списку чатов
          </button>
        )}
        <div className={s.emptyTitle}>Выберите чат</div>
        <p>Найдите пользователя в контактах или откройте диалог из списка</p>
      </div>
    );
  }

  const peer = (() => {
    if (!chat) return { id: null as string | null, username: "", avatar_url: null as string | null, premium: false };
    if (chat.type === "group" || chat.type === "saved") {
      return { id: null, username: chat.type === "saved" ? SAVED_CHAT_TITLE : (chat.name ?? "Группа"), avatar_url: null, premium: false };
    }
    const other = chat.members.find((m) => m.user.id !== currentUser?.id)?.user;
    return {
      id: other?.id ?? null,
      username: displayName(other) ?? "",
      avatar_url: other?.avatar_url ?? null,
      premium: !!other?.is_premium,
    };
  })();

  const nameOf = (userId: string | null | undefined) => {
    if (userId && userId === currentUser?.id) return "Вы";
    return displayName(chat?.members.find((mb) => mb.user.id === userId)?.user) ?? "Участник";
  };

  const myRole = chat?.members.find((mb) => mb.user.id === currentUser?.id)?.role;
  const canDeleteForAll = (msg: Message) =>
    msg.sender_id === currentUser?.id ||
    (chat?.type === "group" && (myRole === "owner" || myRole === "admin"));
  // Закрепляют оба в личном чате, владелец и админы — в группе.
  const canPin = chat?.type !== "group" || myRole === "owner" || myRole === "admin";
  const pinnedIds = new Set((pins ?? []).map((p) => p.id));

  const callBusy = callPhase !== "idle" && callPhase !== "ended";
  const canCall = isDirect && !!peer.id && !callBusy && !peerCallsBlocked;

  const handleAudioCall = () => {
    if (!activeChatId || !peer.id || !canCall) return;
    void startAudioCall(activeChatId, peer.id);
  };

  const handleVideoCall = () => {
    if (!activeChatId || !peer.id || !canCall) return;
    void startVideoCall(activeChatId, peer.id);
  };

  const reportError = (err: unknown, fallback: string) => {
    if (err instanceof E2EError || err instanceof AttachmentError) setSendError(err.message);
    else setSendError(fallback);
  };

  const startReply = (msg: Message) => {
    setEditing(null);
    setReplyTo(msg);
    inputRef.current?.focus();
  };

  const startEdit = (msg: Message) => {
    setReplyTo(null);
    setEditing(msg);
    draft.setEditText(msg.payload);
    setStickersOpen(false);
    inputRef.current?.focus();
  };

  const cancelContext = () => {
    if (editing) setText("");
    setEditing(null);
    setReplyTo(null);
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const payload = text.trim();
    if (!activeChatId || inputDisabled) return;
    if (!editing && pendingImages.length) {
      await sendAlbum(activeChatId, payload);
      return;
    }
    if (!payload) return;
    setSendError(null);

    if (editing) {
      const target = editing;
      if (payload === target.payload) { setEditing(null); draft.setEditText(""); return; }
      try {
        const saved = await draft.saveEdit(() => editMessage(activeChatId, target.id, payload));
        if (saved) { setEditing(null); draft.setEditText(""); }
      } catch (err) {
        if (useChatStore.getState().activeChatId !== activeChatId || useAuthStore.getState().user?.id !== currentUser?.id) return;
        reportError(err, "Не удалось исправить сообщение");
      }
      return;
    }

    const reply = replyTo;
    const preview = composerPreview.preview;
    resetTypingThrottle(chatTypingKey(activeChatId));
    try {
      const cleared = await draft.send(async () => { await sendMessage(activeChatId, preview ? encodeWithPreview(payload, preview) : payload, undefined, reply?.id); });
      if (cleared && useChatStore.getState().activeChatId === activeChatId && useAuthStore.getState().user?.id === currentUser?.id) {
        setReplyTo(current => current?.id === reply?.id ? null : current);
        composerPreview.reset();
      }
    } catch (err) {
      if (useChatStore.getState().activeChatId !== activeChatId || useAuthStore.getState().user?.id !== currentUser?.id) return;
      reportError(err, "Не удалось отправить сообщение");
    }
  };

  const handleSticker = async (packId: string, sticker: StickerInfo) => {
    if (!activeChatId || inputDisabled) return;
    setStickersOpen(false);
    setSendError(null);
    const reply = replyTo;
    setReplyTo(null);
    try {
      await sendMessage(activeChatId, encodeSticker(packId, sticker.id), undefined, reply?.id);
    } catch (err) {
      reportError(err, "Не удалось отправить стикер");
      setReplyTo(reply);
    }
  };

  /** Добавить картинки к будущему сообщению (вставка, перетаскивание, выбор). Сами они не отправляются. */
  const addImages = (files: File[]) => {
    if (!activeChatId || inputDisabled || editing || !files.length) return;
    setSendError(null);
    setStickersOpen(false);
    const room = MAX_ALBUM_IMAGES - pendingRef.current.length;
    const taken = files.slice(0, Math.max(0, room));
    if (taken.length < files.length) {
      setSendError(`В одном сообщении — не больше ${MAX_ALBUM_IMAGES} картинок${taken.length ? ", лишние не добавлены" : ""}`);
    }
    if (!taken.length) return;
    const added = taken.map((file) => ({ key: crypto.randomUUID(), file, url: URL.createObjectURL(file) }));
    pendingRef.current = [...pendingRef.current, ...added];
    setPendingImages(pendingRef.current);
    inputRef.current?.focus();
  };

  const removeImage = (key: string) => {
    const gone = pendingRef.current.find((item) => item.key === key);
    if (gone) URL.revokeObjectURL(gone.url);
    pendingRef.current = pendingRef.current.filter((item) => item.key !== key);
    setPendingImages(pendingRef.current);
  };

  /** Картинки из лотка и текст подписи — одним сообщением. При ошибке всё остаётся в лотке и поле. */
  const sendAlbum = async (chatId: string, caption: string) => {
    const items = pendingRef.current;
    const reply = replyTo;
    setSendError(null);
    setStickersOpen(false);
    resetTypingThrottle(chatTypingKey(chatId));
    let ran = false;
    try {
      await draft.send(async () => {
        ran = true;
        setAlbumProgress({ done: 0, total: items.length });
        await sendImages(chatId, items.map((item) => item.file), caption, reply?.id, (done) =>
          setAlbumProgress({ done, total: items.length }));
      });
      if (!ran || useChatStore.getState().activeChatId !== chatId) return;
      const sent = new Set(items.map((item) => item.key));
      items.forEach((item) => URL.revokeObjectURL(item.url));
      pendingRef.current = pendingRef.current.filter((item) => !sent.has(item.key));
      setPendingImages(pendingRef.current);
      setReplyTo((current) => (current?.id === reply?.id ? null : current));
      composerPreview.reset();
    } catch (err) {
      if (useChatStore.getState().activeChatId !== chatId || useAuthStore.getState().user?.id !== currentUser?.id) return;
      reportError(err, items.length > 1 ? "Не удалось отправить картинки" : "Не удалось отправить картинку");
    } finally {
      setAlbumProgress(null);
    }
  };


  const handleFiles = async (files: File[]) => {
    if (!activeChatId || inputDisabled || !files.length) return;
    setSendError(null);
    setStickersOpen(false);
    let reply = replyTo?.id;
    setReplyTo(null);
    for (const file of files) {
      setFileUpload({ name: file.name, share: 0 });
      try {
        await sendFile(activeChatId, file, reply, (share) => setFileUpload({ name: file.name, share }));
        reply = undefined;
      } catch (err) {
        reportError(err, `Не удалось отправить «${file.name}»`);
      } finally {
        setFileUpload(null);
      }
    }
  };

  /** Перетащили или вставили: картинки — в лоток к сообщению (уйдут по «Отправить»), остальное — файлами. */
  const handleDropped = (files: File[]) => {
    const images = files.filter((f) => TRAY_IMAGE.test(f.type));
    const others = files.filter((f) => !images.includes(f));
    if (images.length) addImages(images);
    if (others.length) void handleFiles(others);
  };

  dropRef.current = handleDropped;

  const startRecording = async () => {
    if (!activeChatId || inputDisabled || recorderRef.current) return;
    setSendError(null);
    setStickersOpen(false);
    const recorder = new VoiceRecorder();
    recorderRef.current = recorder;
    recorder.onTick = (level, elapsed) =>
      setRecording((r) => ({ elapsed, levels: [...(r?.levels ?? []), level].slice(-LIVE_BARS) }));
    recorder.onLimit = () => void finishRecording();
    try {
      await recorder.start();
      setRecording({ elapsed: 0, levels: [] });
    } catch (err) {
      recorderRef.current = null;
      recorder.cancel();
      setSendError(err instanceof RecorderError ? err.message : "Не удалось начать запись");
    }
  };

  const cancelRecording = () => {
    recorderRef.current?.cancel();
    recorderRef.current = null;
    setRecording(null);
  };

  const finishRecording = async () => {
    const recorder = recorderRef.current;
    if (!recorder || !activeChatId) return;
    recorderRef.current = null;
    setRecording(null);
    const chatId = activeChatId;
    const reply = replyTo;
    try {
      const rec = await recorder.stop();
      if (rec.dur < MIN_VOICE_SEC || !rec.bytes.length) {
        setSendError("Слишком короткое голосовое — не отправлено");
        return;
      }
      setReplyTo(null);
      setSendingVoice(true);
      await sendVoice(chatId, rec, reply?.id);
    } catch (err) {
      reportError(err, "Не удалось отправить голосовое");
      setReplyTo(reply);
    } finally {
      setSendingVoice(false);
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    if (editing) return;
    const files = Array.from(e.clipboardData.files);
    if (!files.length) return;
    e.preventDefault();
    handleDropped(files);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mention.onKeyDown(e)) return;
    if (e.key === "Escape" && (replyTo || editing)) {
      e.preventDefault();
      cancelContext();
      return;
    }
    // ↑ в пустом поле — исправить своё последнее сообщение, как в Telegram.
    if (e.key === "ArrowUp" && !text && !editing && !inputDisabled) {
      const last = [...msgs]
        .reverse()
        .find((x) => x.sender_id === currentUser?.id && !x.forwarded_from && isPlainText(x.payload));
      if (last) {
        e.preventDefault();
        startEdit(last);
      }
    }
  };

  const handleReact = async (msg: Message, emoji: string) => {
    if (!activeChatId) return;
    setSendError(null);
    try {
      await react(activeChatId, msg.id, toggledReaction(myReaction(reactionsOf(msg), currentUser?.id), emoji));
    } catch (err) {
      reportError(err, "Не удалось поставить реакцию");
    }
  };

  const handleDelete = async (msg: Message, forAll: boolean) => {
    if (!activeChatId) return;
    const question = forAll
      ? isDirect
        ? `Удалить сообщение у вас и у ${peer.username}?`
        : "Удалить сообщение у всех участников?"
      : "Удалить сообщение только у вас? У остальных оно останется.";
    if (!window.confirm(question)) return;
    setSendError(null);
    try {
      if (forAll) await deleteMessage(activeChatId, msg.id);
      else await hideMessage(activeChatId, msg.id);
    } catch {
      setSendError("Не удалось удалить сообщение");
    }
  };

  /** Своё открытое обращение в чате с ботом — его можно исправить. */
  const editableTicket = (msg: Message): TicketData | null => {
    if (!isSupport || msg.sender_id !== currentUser?.id) return null;
    const ticket = parseTicket(msg.payload);
    return ticket && !isClosed(ticket.status) ? ticket : null;
  };

  const menuActions = (msg: Message): MenuAction[] => {
    const own = msg.sender_id === currentUser?.id;
    const plain = isPlainText(msg.payload);
    const actions: MenuAction[] = [];
    const ownTicket = editableTicket(msg);
    if (chat?.type === "group" && msg.sender_id) actions.push({ icon: <Eye size={18} />, label: "Кто прочитал", onClick: () => setReadersFor(msg.id) });
    if (!inputDisabled) actions.push({ icon: <Reply size={18} />, label: "Ответить", hint: altClickHint(), onClick: () => startReply(msg) });
    if (own && plain && !msg.forwarded_from && !inputDisabled) actions.push({ icon: <Pencil size={18} />, label: "Изменить", onClick: () => startEdit(msg) });
    if (ownTicket) {
      actions.push({ icon: <Pencil size={18} />, label: "Изменить обращение", onClick: () => setEditingTicket({ chatId: msg.chat_id, ticket: ownTicket }) });
    }
    if (plain) {
      actions.push({
        icon: <Copy size={18} />, label: "Копировать текст",
        onClick: () => void navigator.clipboard?.writeText(msg.payload).catch(() => {}),
      });
    }
    if (!isUnreadable(msg.payload)) actions.push({ icon: <Forward size={18} />, label: "Переслать…", onClick: () => setForwarding(msg) });
    actions.push(...reminderActions(reminderFor(reminders, msg.id), () => setRemindFor(msg), setSendError));
    if (canPin && activeChatId) {
      const pinned = pinnedIds.has(msg.id);
      actions.push({
        icon: pinned ? <PinOff size={18} /> : <Pin size={18} />,
        label: pinned ? "Открепить" : "Закрепить",
        onClick: () => void pinMessage(activeChatId, msg.id, !pinned).catch((err) => reportError(err, "Не удалось закрепить")),
      });
    }
    if (canDeleteForAll(msg)) {
      actions.push({ icon: <Trash2 size={18} />, label: "Удалить у всех", danger: true, onClick: () => void handleDelete(msg, true) });
    }
    actions.push({ icon: <EyeOff size={18} />, label: "Удалить у меня", danger: true, onClick: () => void handleDelete(msg, false) });
    return actions;
  };

  const handleTextChange = (value: string) => {
    setText(value);
    mention.syncCaret();
    if (activeChatId && !editing && value.trim()) sendChatTyping(activeChatId);
  };

  const statusIcon = (status: string) => <Ticks status={status} />;

  const statusClass = (status: string) => {
    if (status === "read") return s.statusRead;
    if (status === "delivered") return s.statusDelivered;
    return s.statusSent;
  };

  const peerPresence = peerPresenceRaw;
  const peerStatus = peerStatusText;
  const onlineInGroup = groupOnline;

  const subtitle = (() => {
    // О шифровании в шапке — только когда нужно что-то сделать; в остальном оно просто работает.
    if (isSaved) return "Видите только вы";
    if (isSupport) return "Официальный аккаунт Квазара";
    if (isNews) return "Новости и обновления Quazar";
    if (!isDirect) {
      return onlineInGroup > 0 ? `Группа · ${onlineInGroup} в сети` : "Группа";
    }
    if (e2eTrust === "changed") return "Ключ изменился";
    if (e2eReady === false) return "Переписка не открыта";
    return "";
  })();

  const typingText = typingIds.length
    ? isDirect
      ? "печатает…"
      : typingLabel(typingIds.map((id) => nameOf(id)))
    : null;

  return (
    <div
      className={s.root}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files") || inputDisabled || peerBlocked) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        // Ушли за пределы чата (а не на вложенный элемент).
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        if (!inputDisabled && !peerBlocked && !editing) handleDropped(Array.from(e.dataTransfer.files));
      }}
    >
      {dragging && (
        <div className={c.dropZone}>
          Отпустите, чтобы прикрепить
        </div>
      )}
      <div className={s.header}>
        {showBack && (
          <button
            type="button"
            className={s.back}
            onClick={() => setMobileChatOpen(false)}
            aria-label="Назад"
          >
            <IconBack />
          </button>
        )}
        {isSaved ? (
          <SavedAvatar size="sm" />
        ) : isSupport || isNews ? (
          <SupportAvatar size="sm" kind={isNews ? "news" : "support"} />
        ) : (
          <ProfileLink userId={isDirect ? peer.id : null} hint={{ display_name: peer.username, avatar_url: peer.avatar_url }}>
            <UserAvatar username={peer.username || "?"} avatarUrl={peer.avatar_url} size="sm" userId={peer.id} />
          </ProfileLink>
        )}
        <div className={s.headerInfo}>
          <span className={s.name}>
            <ProfileLink userId={isDirect ? peer.id : null} hint={{ display_name: peer.username, avatar_url: peer.avatar_url }}>
              {peer.username}
            </ProfileLink>
            {isDirect && peer.premium && <PremiumBadge />} {isDirect && <CustomStatusBadge userId={presencePeerId} />}
            {(isSupport || isNews) && <OfficialBadge />}
          </span>
          <span className={s.sub}>
            {typingText ? (
              <span className={m.typing}>{typingText}</span>
            ) : (
              <>
                {isDirect && peerStatus && (
                  <span
                    className={
                      { online: s.presenceOnline, away: s.presenceAway, busy: s.presenceBusy, none: "" }[
                        presenceTone(peerPresence) ?? "none"
                      ]
                    }
                  >
                    {peerStatus}
                    {subtitle ? " · " : ""}
                  </span>
                )}
                {isDirect && e2eTrust === "changed" && <span className={s.e2eDotDanger} />}
                {subtitle}
                {chat?.ttl_seconds ? <> · <Mark icon={Timer} /> {ttlLabel(chat.ttl_seconds)}</> : ""}
              </>
            )}
          </span>
        </div>
        <div className={s.headerActions}>
          <button
            type="button"
            className={`${s.iconBtn} ${s.headerWide}`}
            title="Поиск в чате"
            aria-label="Поиск в чате"
            aria-pressed={searchOpen}
            onClick={() => setSearchOpen((o) => !o)}
          >
            <IconSearch size={18} />
          </button>
          {!isSaved && !isSupport && !isNews && (
            <>
              <button
                type="button"
                className={s.iconBtn}
                title={isDirect ? "Аудиозвонок" : "Звонки только в личных чатах"}
                disabled={!canCall}
                onClick={handleAudioCall}
              >
                <IconPhone size={18} />
              </button>
              <button
                type="button"
                className={s.iconBtn}
                title={isDirect ? "Видеозвонок" : "Звонки только в личных чатах"}
                disabled={!canCall}
                onClick={handleVideoCall}
              >
                <IconVideo size={18} />
              </button>
            </>
          )}
          <button
            type="button"
            className={`${s.iconBtn} ${s.headerWide}`}
            title={inputDisabled ? "Фон чата — после настройки шифрования" : "Фон чата"}
            aria-label="Фон чата"
            disabled={inputDisabled}
            onClick={() => setBackgroundOpen(true)}
          >
            <IconImage size={18} />
          </button>
          {!phone && !showBack && (
            <button
              type="button"
              className={s.iconBtn}
              title={peerShown ? "Скрыть панель справа" : "Профиль и вложения справа"}
              aria-label={peerShown ? "Скрыть панель собеседника" : "Показать панель собеседника"}
              aria-pressed={peerShown}
              onClick={() => useUiStore.getState().togglePeerPanel()}
            >
              {peerShown ? <PanelRightClose size={18} /> : <PanelRightOpen size={18} />}
            </button>
          )}
          {chat && (
            <ChatActions
              chat={chat}
              className={s.iconBtn}
              title="Ещё"
              extra={
                phone
                  ? [
                      { icon: <Search size={18} />, label: "Поиск в чате", onClick: () => setSearchOpen(true) },
                      ...(inputDisabled ? [] : [{ icon: <Wallpaper size={18} />, label: "Фон чата", onClick: () => setBackgroundOpen(true) }]),
                    ]
                  : []
              }
            >
              <IconMore size={18} />
            </ChatActions>
          )}
        </div>
      </div>

      {showMigrationNotice && (
        <div className={s.bannerInfo}>
          Ключи шифрования обновлены. Старые сообщения могут не расшифроваться.
          <button type="button" className={s.bannerDismiss} onClick={dismissMigrationNotice}>
            ✕
          </button>
        </div>
      )}

      {isDirect && e2eTrust === "changed" && (
        <div className={s.bannerDanger}>
          Изменился ключ, который вы проверяли, — отправка приостановлена, пока вы не сверите код.
          <button type="button" className={s.bannerAction} onClick={() => setShowE2ePanel(true)}>
            Что делать?
          </button>
        </div>
      )}

      {isSupport && (
        <div className={f.banner}>
          <span>Обращения и ответы команды Квазара. Переписку читает команда — сквозного шифрования здесь нет.</span>
          <button type="button" className={f.bannerAction} onClick={() => useUiStore.getState().setFeedbackOpen(true)}>
            Новое обращение
          </button>
        </div>
      )}

      {isDirect && e2eReady === false && e2eTrust !== "changed" && e2eError && (
        <div className={s.bannerWarning}>{e2eError}</div>
      )}
      {sendError && <div className={s.bannerWarning}>{sendError}</div>}
      {searchOpen && activeChatId && (
        <ChatSearchPanel chatId={activeChatId} nameOf={nameOf} onClose={() => setSearchOpen(false)} />
      )}
      {!!pins?.length && activeChatId && (
        <PinBar
          items={pins.map((p) => ({ id: p.id, author: nameOf(p.sender_id), text: messagePreview(p.payload) }))}
          onOpen={(id) => void openMessage(activeChatId, id)}
          onUnpin={canPin ? (id) => void pinMessage(activeChatId, id, false).catch(() => {}) : undefined}
        />
      )}

      <div className={s.messages} ref={listRef}>
        {loadingMessages && <div className={s.hint}>Загрузка...</div>}
        {msgs.map((msg, index) => (
          <Fragment key={msg.id}>
            <MessageTimeDivider timestamp={msg.created_at} previousTimestamp={msgs[index - 1]?.created_at} />
            <ChatMessage
              msg={msg}
              isOwn={msg.sender_id === currentUser?.id}
              showAuthor={!isDirect && !isSupport && !isNews}
              myId={currentUser?.id}
              nameOf={nameOf}
              authorPremium={!!chat?.members.find((mb) => mb.user.id === msg.sender_id)?.user.is_premium}
              stickersLoaded={stickersLoaded}
              stickerOf={(pack, id) => stickersByKey[`${pack}/${id}`]}
              statusIcon={statusIcon}
              statusClass={statusClass}
              onOpenMenu={(x, y) => setMenu({ msg, x, y })}
              onReply={inputDisabled ? undefined : () => startReply(msg)}
              onReact={inputDisabled ? undefined : (emoji) => void handleReact(msg, emoji)}
              onQuoteClick={(id) => revealMessage(listRef.current, id)}
              mention={mentionKind}
              onShowEdits={() => setEditsOf(msg)}
              onEditTicket={(() => {
                const ownTicket = editableTicket(msg);
                return ownTicket ? () => setEditingTicket({ chatId: msg.chat_id, ticket: ownTicket }) : undefined;
              })()}
              onShowReaders={chat?.type === "group" && msg.sender_id === currentUser?.id ? () => setReadersFor(msg.id) : undefined}
              withDate={isDirect}
            />
          </Fragment>
        ))}
        {queued.map((item) => (
          <ChatMessage
            key={item.clientId}
            msg={queuedMessage(item, currentUser?.id)}
            isOwn
            showAuthor={false}
            myId={currentUser?.id}
            nameOf={nameOf}
            stickersLoaded={stickersLoaded}
            stickerOf={(pack, id) => stickersByKey[`${pack}/${id}`]}
            statusIcon={statusIcon}
            statusClass={statusClass}
            onOpenMenu={() => {}}
            onQuoteClick={(id) => revealMessage(listRef.current, id)}
            mention={mentionKind}
            onShowEdits={() => {}}
            withDate={isDirect}
            queued={{
              item,
              onRetry: () => useChatStore.getState().retryOutbox(item.clientId),
              onDiscard: () => useChatStore.getState().discardOutbox(item.clientId),
            }}
          />
        ))}
        {albumProgress && (
          <div className={s.hint}>
            {albumProgress.total > 1
              ? `Отправка картинок: ${albumProgress.done} из ${albumProgress.total}…`
              : "Отправка картинки…"}
          </div>
        )}
        {sendingVoice && <div className={s.hint}>Отправка голосового…</div>}
        {fileUpload && (
          <div className={s.hint}>
            <Mark icon={Paperclip} /> «{fileUpload.name}»: {fileUpload.share < 1 ? `загружаем ${Math.round(fileUpload.share * 100)}%` : "отправляем…"}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {isNews ? (
        <div className={f.banner} role="status">Здесь Quazar_news_bot рассказывает об обновлениях. Чат доступен только для чтения.</div>
      ) : peerBlocked ? (
        <div className={c.blockedBar}>
          Вы заблокировали личные сообщения от {peer.username}
          <button
            type="button"
            className={s.bannerAction}
            onClick={() => useProfileStore.getState().open({ userId: peer.id!, hint: { username: peer.username }, block: true })}
          >
            Изменить
          </button>
        </div>
      ) : (
      <div className={s.composerWrap}>
      <DraftNotice error={draft.error && !editing} text={text} />
      <ScheduledBar chatId={activeChatId} />
      {stickersOpen && (
        <StickerPicker
          onPick={(packId, st) => void handleSticker(packId, st)}
          onEmoji={emoji => composerHandle.current?.insertText(emoji)}
          onClose={() => setStickersOpen(false)}
        />
      )}
      {replyTo && (
        <ComposerContext
          kind="reply"
          title={replyTo.sender_id === currentUser?.id ? "Ответ себе" : `Ответ ${nameOf(replyTo.sender_id)}`}
          text={messagePreview(replyTo.payload)}
          onCancel={cancelContext}
        />
      )}
      {editing && (
        <ComposerContext
          kind="edit"
          title="Редактирование"
          text={editing.payload}
          onCancel={cancelContext}
        />
      )}
      {composerPreview.preview && !editing && (
        <div className={s.composerPreview}>
          <LinkPreviewCard preview={composerPreview.preview} onRemove={composerPreview.dismiss} />
        </div>
      )}
      {recording ? (
        <div className={s.composer}>
          <VoiceRecorderBar
            elapsed={recording.elapsed}
            levels={recording.levels}
            onCancel={cancelRecording}
            onSend={() => void finishRecording()}
          />
        </div>
      ) : (
      <>
      {formatOpen && (
        <FormatBar onFormat={(kind) => composerHandle.current?.format(kind)} disabled={inputDisabled} />
      )}
      {pendingImages.length > 0 && !editing && (
        <div className={s.attachTray} role="group" aria-label="Картинки к отправке">
          {pendingImages.map((item, i) => (
            <div key={item.key} className={s.attachThumb}>
              <img src={item.url} alt={`Картинка ${i + 1}`} />
              <button
                type="button"
                className={s.attachRemove}
                aria-label={`Убрать картинку ${i + 1}`}
                title="Убрать"
                disabled={draft.sending}
                onClick={() => removeImage(item.key)}
              >
                ×
              </button>
            </div>
          ))}
          {pendingImages.length < MAX_ALBUM_IMAGES && (
            <button
              type="button"
              className={s.attachAdd}
              aria-label="Добавить картинку"
              title="Добавить картинку"
              disabled={draft.sending}
              onClick={() => fileInputRef.current?.click()}
            >
              <IconPlus size={18} />
            </button>
          )}
          <span className={s.attachCount}>
            {pendingImages.length} из {MAX_ALBUM_IMAGES}
          </span>
        </div>
      )}
      <form className={s.composer} onSubmit={(e) => void handleSend(e)} style={{ position: "relative" }}>
        {mention.popup}
        <button
          type="button"
          className={s.attachBtn}
          title={compactComposer ? "Действия с сообщением" : "Фото или файл"}
          aria-label={compactComposer ? "Действия с сообщением" : "Прикрепить"}
          aria-haspopup="menu"
          aria-expanded={!!attachMenu}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setAttachMenu({ x: r.left, y: r.top - 100 });
          }}
          disabled={inputDisabled || (!!editing && !compactComposer)}
        >
          <IconPlus size={20} />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/gif,image/webp"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            addImages(files);
          }}
        />
        <input
          ref={docInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            void handleFiles(files);
          }}
        />
        <div className={s.field}>
          <ComposerInput
            ref={inputRef}
            handleRef={composerHandle}
            className={s.textInput}
            placeholder={
              inputDisabled
                ? !draft.ready ? "Восстанавливаем черновик…" : "Ожидание ключей шифрования..."
                : pendingImages.length && !editing
                  ? "Добавить подпись..."
                  : isSupport
                  ? "Дописать к обращению или задать вопрос..."
                  : "Написать сообщение..."
            }
            value={text}
            onValueChange={handleTextChange}
            onKeyDown={handleKeyDown}
            onSelect={mention.syncCaret}
            onPaste={handlePaste}
            disabled={inputDisabled}
            aria-label="Сообщение"
            maxHeight={tallComposer.maxHeight}
            style={tallComposer.style}
          />
          {tallComposer.showToggle && (
            <TallComposerButton tall={tallComposer.tall} onToggle={tallComposer.toggle} className={tallComposer.tall ? s.stickerBtnActive : s.stickerBtn} />
          )}
          {!compactComposer && <button
            type="button"
            className={`${formatOpen ? s.stickerBtnActive : s.stickerBtn} ${s.formatToggle}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={toggleFormat}
            disabled={inputDisabled}
            aria-label="Форматирование"
            aria-pressed={formatOpen}
            title="Форматирование"
          >
            <IconFormat size={18} />
          </button>}
          <button
            type="button"
            className={stickersOpen ? s.stickerBtnActive : s.stickerBtn}
            onClick={() => setStickersOpen((open) => !open)}
            disabled={inputDisabled || !!editing}
            aria-label="Смайлы и стикеры"
            aria-haspopup="dialog"
            aria-expanded={stickersOpen}
            title="Смайлы и стикеры"
            data-sticker-toggle
          >
            <IconSmile size={20} />
          </button>
        </div>
        {text.trim() || (pendingImages.length > 0 && !editing) ? (
          <button
            className={s.sendBtn}
            type="submit"
            disabled={inputDisabled || draft.sending}
            aria-label={editing ? "Сохранить" : "Отправить"}
            {...(editing || pendingImages.length ? {} : sendTrigger)}
          >
            {editing ? "✓" : <IconSend size={18} />}
          </button>
        ) : (
          <button
            className={s.micBtn}
            type="button"
            title={canRecordVoice() ? "Записать голосовое" : "Этот браузер не умеет записывать звук"}
            aria-label="Записать голосовое"
            disabled={inputDisabled || !!editing || !canRecordVoice()}
            onClick={() => void startRecording()}
          >
            <IconMic size={18} />
          </button>
        )}
      </form>
      </>
      )}
      </div>
      )}

      {editsOf && activeChatId && (
        <EditHistory
          current={{ text: revisionText(editsOf.payload), at: editsOf.edited_at ?? editsOf.created_at }}
          load={async () => {
            const revs = await messagesApi.revisions(activeChatId, editsOf.id);
            const texts = await openRevisionPayloads(revs.map((r) => r.payload));
            return revs.map((r, i) => ({ text: revisionText(texts[i]), at: r.written_at }));
          }}
          onClose={() => setEditsOf(null)}
        />
      )}
      {editingTicket && <FeedbackDialog editing={editingTicket} onClose={() => setEditingTicket(null)} />}

      {readersFor && activeChatId && currentUser && chat?.type === "group" && (() => {
        const target = msgs.find(msg => msg.id === readersFor && msg.sender_id);
        return target ? <ReadByDialog key={`${activeChatId}:${readersFor}`} chatId={activeChatId} messageId={readersFor} authorId={target.sender_id!} onClose={() => setReadersFor(null)} /> : null;
      })()}
      {menu && (
        <MessageMenu
          at={menu}
          reaction={
            inputDisabled
              ? null
              : {
                  current: myReaction(reactionsOf(menu.msg), currentUser?.id),
                  onPick: (emoji) => void handleReact(menu.msg, emoji),
                }
          }
          actions={menuActions(menu.msg)}
          preview={isUnreadable(menu.msg.payload) ? undefined : messagePreview(menu.msg.payload)}
          onClose={closeMenu}
        />
      )}

      {attachMenu && (
        <MessageMenu
          at={attachMenu}
          reaction={null}
          actions={[
            ...(!editing ? [
              { icon: <Image size={18} />, label: "Фото", onClick: () => fileInputRef.current?.click() },
              { icon: <Paperclip size={18} />, label: `Файл (до ${maxFileMb(!!useAuthStore.getState().user?.premium?.active)} МБ)`, onClick: () => docInputRef.current?.click() },
            ] : []),
            ...(compactComposer ? [
              { icon: <Type size={18} />, label: formatOpen ? "Скрыть форматирование" : "Форматирование", onClick: toggleFormat },
            ] : []),
          ]}
          onClose={() => setAttachMenu(null)}
        />
      )}

      {whenFor && (
        <WhenDialog
          title="Отправить позже"
          hint="Сообщение зашифруется сейчас и уйдёт само в выбранное время — даже если вы будете не в сети."
          onPick={async (at) => {
            try {
              await scheduleMessage(whenFor.chatId, whenFor.text, at, whenFor.replyToId);
              if (useChatStore.getState().activeChatId === whenFor.chatId) {
                setText((current) => current === whenFor.draft ? "" : current);
                setReplyTo((current) => current?.id === whenFor.replyToId ? null : current);
                resetTypingThrottle(chatTypingKey(whenFor.chatId));
              }
              notifyInfo({ title: "Отложено", body: `Отправится ${formatAhead(at)}` });
            } catch (err) {
              if (err instanceof E2EError) throw err;
              throw new Error(apiError(err, "Не получилось — попробуйте ещё раз"));
            }
          }}
          onClose={() => setWhenFor(null)}
        />
      )}

      {remindFor && (
        <ReminderDialog
          target={{ kind: "chat", chatId: remindFor.chat_id, messageId: remindFor.id }}
          existing={reminderFor(reminders, remindFor.id)}
          onClose={() => setRemindFor(null)}
        />
      )}

      {forwarding && <ForwardDialog message={forwarding} onClose={() => setForwarding(null)} />}

      {backgroundOpen && (
        <ChatBackgroundDialog
          chatId={activeChatId}
          isDirect={isDirect}
          peerName={peer.username}
          onClose={() => setBackgroundOpen(false)}
        />
      )}

      {showE2ePanel && isDirect && (
        <E2EStatusPanel
          username={peer.username}
          fingerprint={peerFingerprint}
          trustStatus={e2eTrust}
          onVerify={() => void verifyActivePeer()}
          onAcceptKey={() => void acceptActivePeerKey()}
          onClose={() => setShowE2ePanel(false)}
        />
      )}
    </div>
  );
}

interface ChatMessageProps {
  msg: Message;
  /** Своё открытое обращение — кнопка «Изменить» на карточке. */
  onEditTicket?: () => void;
  isOwn: boolean;
  /** В группе над чужим сообщением — имя автора. */
  showAuthor: boolean;
  myId: string | undefined;
  nameOf: (userId: string | null | undefined) => string;
  /** У автора Quazar Premium — значок у имени. */
  authorPremium?: boolean;
  stickersLoaded: boolean;
  stickerOf: (pack: string, id: string) => StickerInfo | undefined;
  statusIcon: (status: string) => ReactNode;
  statusClass: (status: string) => string;
  onOpenMenu: (x: number, y: number) => void;
  /** Alt+клик по сообщению — ответить на него (нет — отвечать здесь нельзя). */
  onReply?: () => void;
  onReact?: (emoji: string) => void;
  onQuoteClick: (messageId: string) => void;
  /** Подсветка @имён (в группах). */
  mention?: MentionKind;
  /** Открыть историю правок (по «изменено»). */
  onShowEdits: () => void;
  onShowReaders?: () => void;
  /** В личных чатах рядом со временем — дата. */
  withDate?: boolean;
  /** Сообщение из очереди исходящих: ещё не на сервере — без меню, с «часиками» или «Не отправлено». */
  queued?: { item: OutboxItem; onRetry: () => void; onDiscard: () => void };
}

/** Сообщение из очереди — в виде обычного, чтобы показать его в ленте. */
function queuedMessage(item: OutboxItem, myId: string | undefined): Message {
  const opened = unwrapForward(item.text);
  return {
    id: `outbox:${item.clientId}`, chat_id: item.chatId, sender_id: myId ?? null, payload: opened.payload, status: "sent",
    created_at: item.createdAt, forwarded_from: opened.forwardedFrom, link_preview: opened.preview, reactions: [],
  };
}

function ChatMessage({
  msg,
  isOwn,
  showAuthor,
  myId,
  nameOf,
  authorPremium,
  stickersLoaded,
  stickerOf,
  statusIcon,
  statusClass,
  onOpenMenu,
  onReply,
  onReact,
  onQuoteClick,
  mention,
  onShowEdits,
  onShowReaders,
  onEditTicket,
  withDate = false,
  queued,
}: ChatMessageProps) {
  const trigger = useMessageMenuTrigger(onOpenMenu, onReply);
  const unavailable = msg.payload.startsWith("Сообщение недоступно");
  const ticket = unavailable ? null : parseTicket(msg.payload);
  const album = unavailable ? null : parseAlbum(msg.payload);
  const voice = unavailable ? null : parseVoice(msg.payload);
  const file = unavailable || album || voice ? null : parseFile(msg.payload);
  const stickerRef = unavailable ? null : parseSticker(msg.payload);
  const sticker = stickerRef ? stickerOf(stickerRef.pack, stickerRef.id) : undefined;
  // Стикер без пузыря; неизвестный (пак убрали с сервера) — обычной строкой.
  const asSticker = !!stickerRef && (!!sticker || !stickersLoaded);
  const groups = groupReactions(reactionsOf(msg), myId);

  const bubbleClass = asSticker
    ? isOwn ? s.ownSticker : s.otherSticker
    : `${isOwn ? s.ownBubble : s.otherBubble}${album ? ` ${s.imageBubble}` : ""}`;
  const richText = (text: string) => (
    <div className={s.text}>
      <FormattedText
        text={text}
        leaf={(chunk, key) => (
          <LinkifiedText
            key={key}
            text={chunk}
            linkClassName={s.link}
            mention={mention}
            mentionClassName={w.mention}
            mentionMeClassName={w.mentionMe}
          />
        )}
      />
    </div>
  );

  const plain = !(ticket || album || voice || file || stickerRef || unavailable);
  // Время в строке с текстом — только когда под текстом ничего нет.
  const inline = plain && !msg.link_preview && groups.length === 0;
  const meta = (
    <span className={s.meta}>
      {msg.expires_at && (
        <span className={c.expiry} title={`Исчезнет через ${timeLeft(msg.expires_at)}`} aria-label="Исчезающее">
          <Mark icon={Timer} size={12} />
        </span>
      )}
      <EditedMark at={msg.edited_at} onOpen={onShowEdits} />
      <time dateTime={msg.created_at} title={messageTimeTitle(msg.created_at)}>
        {messageTime(msg.created_at, withDate)}
      </time>
      {queued ? (
        queued.item.state === "failed"
          ? <span className={s.queuedFailed} aria-label="Не отправлено" title="Не отправлено">!</span>
          : <span className={s.statusSent} aria-label="Ждёт отправки" title="Отправится, когда появится связь"><Mark icon={Clock} size={12} /></span>
      ) : isOwn && (
        onShowReaders ? <button type="button" className={`${s.readStatusButton} ${statusClass(msg.status)}`} onClick={onShowReaders}
          aria-label="Кто прочитал сообщение" title="Кто прочитал">
          {statusIcon(msg.status)}
        </button> : <span className={statusClass(msg.status)} aria-label={msg.status}>
          {statusIcon(msg.status)}
        </span>
      )}
    </span>
  );

  return (
    <div data-mid={msg.id} className={`${bubbleClass} ${m.menuHost}`} {...trigger}>
      {showAuthor && !isOwn && (
        <span className={s.author}>
          <ProfileLink userId={msg.sender_id} hint={{ display_name: nameOf(msg.sender_id) }}>
            {nameOf(msg.sender_id)}
          </ProfileLink>
          {authorPremium && <PremiumBadge size={13} />}
        </span>
      )}
      {msg.forwarded_from && (
        <span className={c.forwarded}>
          Переслано от <b>{msg.forwarded_from}</b>
        </span>
      )}
      {msg.reply_to && (
        <ReplyQuote
          tone={isOwn && !asSticker ? "own" : "other"}
          author={nameOf(msg.reply_to.sender_id)}
          text={messagePreview(msg.reply_to.payload)}
          onClick={() => onQuoteClick(msg.reply_to!.id)}
        />
      )}
      {ticket ? (
        <TicketCard chatId={msg.chat_id} ticket={ticket} onEdit={onEditTicket} />
      ) : album ? (
        <>
          <ChatAlbum chatId={msg.chat_id} images={album.images} />
          {album.text && <div className={s.albumCaption}>{richText(album.text)}</div>}
        </>
      ) : voice ? (
        <VoiceMessage chatId={msg.chat_id} voice={voice} tone={isOwn ? "own" : "other"} />
      ) : file ? (
        <ChatFile chatId={msg.chat_id} file={file} tone={isOwn ? "own" : "other"} />
      ) : asSticker ? (
        sticker ? (
          <Sticker url={stickerFileUrl(sticker)} emoji={sticker.emoji} size={STICKER_SIZE} mode="loop" />
        ) : (
          <div style={{ width: STICKER_SIZE, height: STICKER_SIZE }} />
        )
      ) : stickerRef ? (
        <span className={s.textMuted}>Стикер недоступен</span>
      ) : (
        unavailable ? (
          <span className={s.textMuted}>{msg.payload}</span>
        ) : inline ? (
          <div className={s.line}>
            {richText(msg.payload)}
            {meta}
          </div>
        ) : (
          richText(msg.payload)
        )
      )}
      {msg.link_preview && !unavailable && <LinkPreviewCard preview={msg.link_preview} tone={isOwn ? "own" : "other"} />}
      <ReactionChips groups={groups} nameOf={nameOf} onToggle={onReact} />
      {!inline && meta}
      {queued && (queued.item.state === "failed" ? (
        <div className={s.queuedNote}>
          <span>Не отправлено{queued.item.error ? `: ${queued.item.error}` : ""}</span>
          <button type="button" className={s.queuedAction} onClick={queued.onRetry}>Повторить</button>
          <button type="button" className={s.queuedAction} onClick={queued.onDiscard}>Удалить</button>
        </div>
      ) : queued.item.state === "waiting" && (
        <div className={s.queuedNote}>
          <span>Ждёт связи</span>
          <button type="button" className={s.queuedAction} onClick={queued.onDiscard}>Отменить</button>
        </div>
      ))}
      {!queued && <button
        type="button"
        className={m.menuBtn}
        aria-label="Действия с сообщением"
        title="Действия"
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          onOpenMenu(r.left, r.bottom + 4);
        }}
      >
        ⌄
      </button>}
    </div>
  );
}
