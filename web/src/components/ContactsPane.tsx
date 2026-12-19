import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import InboxBell from "./InboxBell";
import PremiumBadge from "./premium/PremiumBadge";
import { usersApi } from "../api/users";
import type { User } from "../api/types";
import { useAuthStore } from "../store/auth";
import { SAVED_CHAT_TITLE, useChatStore } from "../store/chat";
import { useUiStore } from "../store/ui";
import { useUnreadStore } from "../store/unread";
import { chatLevel, useNotifyStore } from "../notifications/levels";
import CustomStatusBadge from "./status/CustomStatusBadge";
import GameBadge from "./status/GameBadge";
import {
  canSearchUsers,
  formatPhoneDisplay,
  formatPhoneInput,
  looksLikePhoneQuery,
  phoneSearchDigits,
  toE164,
} from "../utils/phone";
import {
  isContactPickerSupported,
  pickPhoneFromDeviceContacts,
} from "../utils/contactsPicker";
import UserAvatar from "./UserAvatar";
import { IconAddressBook, IconNewChat, IconSearch } from "./icons";
import { PanelLeftClose, PanelLeftOpen, Pin, Plus } from "lucide-react";
import s from "./ContactsPane.module.css";
import { messagePreview, useStickersStore } from "../store/stickers";
import { useContactsStore } from "../store/contacts";
import { chatTypingKey, useTyping } from "../store/typing";
import { typingLabel } from "../chat/typing";
import type { Chat } from "../api/types";
import m from "./messages/Messages.module.css";
import SavedAvatar from "./chat/SavedAvatar";
import SupportAvatar from "./support/SupportAvatar";
import OfficialBadge from "./support/OfficialBadge";
import { displayName } from "../utils/profile";
import { listTimestamp } from "../chat/listTimestamp";
import UnreadBadge from "./chat/UnreadBadge";
import { showOpenedChat } from "../chat/showOpenedChat";
import InviteFriendsButton from "../invite/InviteFriendsButton";
import { chatsByLastMessage, contactRows } from "../chat/lists";
import { usePinnedStore } from "../store/pinned";
import { usePhoneLayout } from "../navigation/usePhoneLayout";
import NewChatDialog from "./chat/NewChatDialog";
import MessageMenu from "./messages/MessageMenu";
import type { PinKind } from "../api/pinned";

const EMPTY: readonly string[] = [];

/** Строка под именем чата: последнее сообщение, а пока кто-то набирает — «печатает…». */
function PreviewLine({ chat, className, children }: { chat: Chat; className: string; children: string }) {
  const typing = useTyping(chatTypingKey(chat.id));
  if (!typing.length) return <span className={className}>{children}</span>;
  const label =
    chat.type === "group"
      ? typingLabel(typing.map((id) => displayName(chat.members.find((mb) => mb.user.id === id)?.user) ?? "Кто-то"))
      : "печатает…";
  return <span className={`${className} ${m.typing}`}>{label}</span>;
}

type Filter = "all" | "phonebook";

interface Props {
  /** Компьютер: список свёрнут в колонку аватаров (store/layout). */
  collapsed?: boolean;
  /** Свернуть или развернуть список — кнопка в шапке (только на компьютере). */
  onToggleCollapsed?: () => void;
}

export default function ContactsPane({ collapsed = false, onToggleCollapsed }: Props = {}) {
  const { chats, activeChatId, loadChats, loadCachedChats, selectChat, openDirectChat, openSavedChat, messages } =
    useChatStore();
  const pinned = usePinnedStore((st) => st.pinned);
  const togglePin = usePinnedStore((st) => st.toggle);
  const loadPinned = usePinnedStore((st) => st.load);
  const pinnedChats = pinned?.chats ?? EMPTY;
  const pinnedContacts = pinned?.contacts ?? EMPTY;
  const [newChatOpen, setNewChatOpen] = useState(false);
  // Меню строки (долгое нажатие на телефоне, правая кнопка мыши): закрепить / открепить.
  const [rowMenu, setRowMenu] = useState<{ kind: PinKind; id: string; x: number; y: number } | null>(null);
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number; fired: boolean } | null>(null);
  const currentUser = useAuthStore((st) => st.user);
  // Превью «Стикер 😂» обновится, когда загрузится каталог стикеров.
  useStickersStore((st) => st.loaded);
  const unreadCounts = useUnreadStore((st) => st.counts);
  const unreadMentions = useUnreadStore((st) => st.mentions);
  const notifySettings = useNotifyStore((st) => st.settings);
  // Найденные в телефонной книге (синхронизирует мобильное приложение).
  const phonebook = useContactsStore((st) => st.contacts);
  const phonebookNames = useContactsStore((st) => st.names);

  const [search, setSearch] = useState("");
  const [chosenFilter, setFilter] = useState<Filter>("all");
  // «Контакты» и «Чаты» — одна панель: люди по алфавиту или переписки по свежести.
  // «Контакты» есть только на телефоне; на компьютере людей ищут поиском и «Новым чатом».
  const phone = usePhoneLayout();
  const peopleTab = useUiStore((st) => st.tab) === "contacts" && phone;
  // «Из телефона» — подборка людей, она только в «Контактах».
  const filter: Filter = peopleTab ? chosenFilter : "all";
  const [results, setResults] = useState<User[]>([]);
  const [searching, setSearching] = useState(false);
  const [pickerHint, setPickerHint] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      const current = new Date(); setNow(current); clearTimeout(timer);
      const tomorrow = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1);
      timer = setTimeout(refresh, tomorrow.getTime() - current.getTime() + 25);
    };
    refresh(); window.addEventListener("focus", refresh);
    const visible = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => { clearTimeout(timer); window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", visible); };
  }, []);
  const contactPickerOk = isContactPickerSupported();

  useEffect(() => {
    // Сохранённый список — сразу; свежий с сервера заменит его, как только придёт.
    void loadCachedChats();
    void loadChats().catch(() => undefined);
  }, [loadChats, loadCachedChats]);

  useEffect(() => {
    void loadPinned().catch(() => undefined);
  }, [loadPinned, currentUser?.id]);

  const pin = async (kind: PinKind, id: string) => {
    const error = await togglePin(kind, id);
    setPickerHint(error);
  };

  useEffect(() => {
    if (!canSearchUsers(search)) {
      setResults([]);
      return;
    }
    const timer = setTimeout(() => {
      void (async () => {
        setSearching(true);
        try {
          setResults(await usersApi.search(search.trim()));
        } finally {
          setSearching(false);
        }
      })();
    }, 280);
    return () => clearTimeout(timer);
  }, [search]);

  const chatPeer = (chat: (typeof chats)[0]) => {
    if (chat.type === "group" || chat.type === "saved") {
      return {
        id: null as string | null,
        username: chat.type === "saved" ? SAVED_CHAT_TITLE : (chat.name ?? "Группа"),
        avatar_url: null as string | null,
        phone: null as string | null,
      };
    }
    const other = chat.members.find((m) => m.user.id !== currentUser?.id)?.user;
    return {
      id: other?.id ?? null,
      // Как человек записан в телефонной книге — так и показываем.
      username: (other && phonebookNames[other.id]) || displayName(other) || "Неизвестный",
      avatar_url: other?.avatar_url ?? null,
      phone: other?.phone ?? null,
      premium: !!other?.is_premium,
    };
  };

  // Последнее сообщение: из открытой ленты, а если чат ещё не открывали — из списка чатов.
  const lastMessage = (chat: Chat) => {
    const list = messages[chat.id];
    const cached = list?.length ? list[list.length - 1] : null;
    const server = chat.last_message;
    if (!cached) return server ?? null;
    return server && Date.parse(server.created_at) > Date.parse(cached.created_at) ? server : cached;
  };

  const lastPreview = (chat: Chat) => {
    const last = lastMessage(chat);
    if (!last) return "Нет сообщений";
    if (last.payload.startsWith("Сообщение недоступно")) return "🔒 зашифровано";
    return messagePreview(last.payload);
  };

  const lastTime = (chat: Chat) => {
    const ts = lastMessage(chat)?.created_at;
    return ts ? listTimestamp(ts, now) : "";
  };

  const savedChat = chats.find((c) => c.type === "saved");
  // «Записная книжка» — сверху и в «Чатах», и в «Контактах»; в лимит закреплённых не входит.
  const showSaved =
    filter === "all" &&
    (!search.trim() || SAVED_CHAT_TITLE.toLowerCase().includes(search.trim().toLowerCase()));

  const filtered = useMemo(() => {
    // «Записная книжка» — отдельной строкой сверху, под ней закреплённые; личные чаты без
    // сообщений — только в «Контактах».
    const list = chatsByLastMessage(chats, lastMessage, pinnedChats);
    const q = search.trim().toLowerCase();
    if (!q) return list;
    const digits = phoneSearchDigits(search);
    return list.filter((c) => {
      const peer = chatPeer(c);
      if (peer.username.toLowerCase().includes(q)) return true;
      if (digits.length >= 3 && peer.phone?.includes(digits)) return true;
      return false;
    });
    // chatPeer depends on currentUser; chats/messages identity is enough here
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chats, messages, pinnedChats, search, currentUser?.id, phonebookNames]);

  const contacts = useMemo(() => {
    const rows = contactRows(chats, phonebook, currentUser?.id, phonebookNames, pinnedContacts);
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    const digits = phoneSearchDigits(search);
    return rows.filter((row) => row.name.toLowerCase().includes(q) || row.user.username.toLowerCase().includes(q)
      || (digits.length >= 3 && !!row.user.phone?.includes(digits)));
  }, [chats, phonebook, currentUser?.id, phonebookNames, search, pinnedContacts]);

  const phonebookFiltered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return phonebook;
    return phonebook.filter(
      (c) => c.name.toLowerCase().includes(q) || c.user.username.toLowerCase().includes(q) || displayName(c.user).toLowerCase().includes(q)
    );
  }, [phonebook, search]);

  const openContact = async (userId: string) => {
    setSearch("");
    await showOpenedChat(() => openDirectChat(userId));
  };

  const openChat = (chatId: string) => showOpenedChat(() => selectChat(chatId));

  /** Кнопка «закрепить» в строке списка (кнопка внутри кнопки нельзя — поэтому span). */
  const pinButton = (kind: PinKind, id: string, on: boolean) => (
    <span
      className={on ? `${s.pinBtn} ${s.pinBtnOn}` : s.pinBtn}
      role="button"
      tabIndex={0}
      title={on ? "Открепить" : "Закрепить сверху"}
      aria-label={on ? "Открепить" : "Закрепить сверху"}
      aria-pressed={on}
      onClick={(e) => {
        e.stopPropagation();
        void pin(kind, id);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          void pin(kind, id);
        }
      }}
    >
      <Pin size={14} fill={on ? "currentColor" : "none"} />
    </span>
  );

  /** Строка с data-pin-kind/data-pin-id под пальцем или курсором. */
  const pinTarget = (target: EventTarget | null) => {
    const row = (target as HTMLElement | null)?.closest<HTMLElement>("[data-pin-id]");
    const kind = row?.dataset.pinKind as PinKind | undefined;
    return row && kind ? { kind, id: row.dataset.pinId! } : null;
  };
  const endPress = () => {
    if (press.current) clearTimeout(press.current.timer);
  };
  // Долгое нажатие на строку — меню «Закрепить сверху» (на телефоне значка в строке больше нет).
  const rowPress = {
    onContextMenu: (e: React.MouseEvent) => {
      const t = pinTarget(e.target);
      if (!t) return;
      e.preventDefault();
      endPress();
      setRowMenu({ ...t, x: e.clientX, y: e.clientY });
    },
    onTouchStart: (e: React.TouchEvent) => {
      endPress();
      const t = pinTarget(e.target);
      if (!t || e.touches.length !== 1) return (press.current = null);
      const { clientX: x, clientY: y } = e.touches[0];
      press.current = {
        x, y, fired: false,
        timer: setTimeout(() => {
          if (!press.current) return;
          press.current.fired = true;
          setRowMenu({ ...t, x, y });
        }, 450),
      };
    },
    onTouchMove: (e: React.TouchEvent) => {
      const p = press.current, t = e.touches[0];
      if (p && !p.fired && Math.hypot(t.clientX - p.x, t.clientY - p.y) > 10) endPress();
    },
    onTouchEnd: (e: React.TouchEvent) => {
      endPress();
      // Палец отпустили после открытия меню — это не нажатие на строку (не открываем чат).
      if (press.current?.fired && e.cancelable) e.preventDefault();
      press.current = null;
    },
    onTouchCancel: () => {
      endPress();
      press.current = null;
    },
  };
  const isPinnedRow = (kind: PinKind, id: string) =>
    kind === "chats" ? pinnedChats.includes(id) : pinnedContacts.includes(id);

  const savedRow = showSaved && (
    <button
      type="button"
      className={savedChat && savedChat.id === activeChatId ? s.itemActive : s.item}
      data-chat-id={savedChat?.id}
      title={collapsed ? SAVED_CHAT_TITLE : undefined}
      onClick={() => void showOpenedChat(openSavedChat)}
    >
      <SavedAvatar />
      <div className={s.meta}>
        <div className={s.nameRow}>
          <span className={s.name}>{SAVED_CHAT_TITLE}</span>
        </div>
        <span className={s.preview}>
          {savedChat && lastMessage(savedChat) ? lastPreview(savedChat) : "Заметки и пересланное"}
        </span>
      </div>
    </button>
  );

  const pickFromPhone = async () => {
    setPickerHint(null);
    if (!contactPickerOk) {
      setPickerHint(
        "Выбор из контактов телефона доступен в Chrome на Android. Введите номер вручную."
      );
      return;
    }
    const picked = await pickPhoneFromDeviceContacts();
    if (!picked?.tel) {
      setPickerHint(picked === null ? null : "У контакта нет номера телефона");
      return;
    }
    const digits = phoneSearchDigits(picked.tel);
    if (digits.length < 3) {
      setPickerHint("Не удалось распознать номер контакта");
      return;
    }
    setSearch(toE164(picked.tel) ? formatPhoneInput(picked.tel) : picked.tel);
  };

  const showSearchPanel = canSearchUsers(search);
  // Свернули список — поля поиска не видно, так что и фильтр по нему снимаем.
  useEffect(() => {
    if (collapsed) setSearch("");
  }, [collapsed]);

  return (
    <div className={collapsed ? `${s.root} ${s.collapsed}` : s.root}>
      <div className={s.header}>
        {onToggleCollapsed && collapsed && (
          <button
            type="button"
            className={s.collapseBtn}
            onClick={onToggleCollapsed}
            title={collapsed ? "Развернуть список (Ctrl+\\)" : "Свернуть список (Ctrl+\\)"}
            aria-label={collapsed ? "Развернуть список чатов" : "Свернуть список чатов"}
            aria-expanded={!collapsed}
          >
            {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
        )}
        <h2 className={s.title}>{peopleTab ? "Контакты" : "Чаты"}</h2>
        <div className={s.headerActions}>
          {!peopleTab && !phone && (
            <button
              type="button"
              className={s.newChatBtn}
              data-tour="new-chat"
              onClick={() => setNewChatOpen(true)}
              title="Новый чат"
              aria-label="Новый чат"
            >
              <IconNewChat size={20} />
            </button>
          )}
          {!collapsed && <InviteFriendsButton className={s.inviteBtn} onNotice={setPickerHint} tour="invite" />}
          {!collapsed && <InboxBell variant="floating" />}
        </div>
      </div>

      {!collapsed && <div className={s.searchRow}>
        <div className={s.searchWrap} data-tour="search">
          <IconSearch />
          <input
            className={s.search}
            placeholder="Ник, имя или телефон"
            value={search}
            onChange={(e) => {
              const raw = e.target.value;
              // Автомаска, если похоже на набор номера
              if (looksLikePhoneQuery(raw) || /^[+78(]/.test(raw.trim())) {
                setSearch(phoneSearchDigits(raw).length || raw.trim() === "+" ? formatPhoneInput(raw) : raw);
              } else {
                setSearch(raw);
              }
            }}
            inputMode="search"
          />
        </div>
        {/* Выбор из контактов телефона работает только в Chrome на Android — на компьютере кнопка лишь занимала место поиска. */}
        {(phone || contactPickerOk) && <button
          type="button"
          className={s.bookBtn}
          title={
            contactPickerOk
              ? "Выбрать из контактов телефона"
              : "Контакты телефона: Chrome на Android"
          }
          onClick={() => void pickFromPhone()}
        >
          <IconAddressBook />
        </button>}
        {onToggleCollapsed && (
          <button
            type="button"
            className={`${s.collapseBtn} ${s.collapseInline}`}
            onClick={onToggleCollapsed}
            title={collapsed ? "Развернуть список (Ctrl+\\)" : "Свернуть список (Ctrl+\\)"}
            aria-label={collapsed ? "Развернуть список чатов" : "Свернуть список чатов"}
            aria-expanded={!collapsed}
          >
            {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
        )}
      </div>}
      {pickerHint && <div className={s.pickerHint}>{pickerHint}</div>}

      {peopleTab && phonebook.length > 0 && (
        <div className={s.filters}>
          <button
            type="button"
            className={filter === "all" ? s.chipActive : s.chip}
            onClick={() => setFilter("all")}
          >
            Все {contacts.length}
          </button>
          <button
            type="button"
            className={filter === "phonebook" ? s.chipActive : s.chip}
            onClick={() => setFilter("phonebook")}
            title="Кто из контактов вашего телефона уже в Quazar"
          >
            Из телефона {phonebook.length}
          </button>
        </div>
      )}

      {showSearchPanel && !collapsed && (
        <div className={s.searchSection}>
          {searching && <div className={s.hint}>Поиск...</div>}
          {!searching && results.length === 0 && (
            <div className={s.hint}>
              {!looksLikePhoneQuery(search)
                ? "Никого не найдено"
                : !toE164(search)
                  ? "Введите номер целиком — по части номера не ищем"
                  : "По этому номеру никого не нашли. Человек мог скрыть номер — попробуйте никнейм или имя"}
            </div>
          )}
          {!searching && results.length === 0 && looksLikePhoneQuery(search) &&
            !!toE164(search) && (
            <InviteFriendsButton className={s.inviteInline} onNotice={setPickerHint} />
          )}
          {results.map((u) => (
            <button
              key={u.id}
              type="button"
              className={s.userResult}
              onClick={() => {
                setSearch("");
                void showOpenedChat(() => openDirectChat(u.id));
              }}
            >
              <UserAvatar username={displayName(u)} avatarUrl={u.avatar_url} size="sm" userId={u.id} />
              <span className={s.userMeta}>
                <span className={s.userName}>{displayName(u)}</span>
                <span className={s.userPhone}>@{u.username}
                  {u.phone && ` · ${formatPhoneDisplay(u.phone)}`}</span>
              </span>
            </button>
          ))}
        </div>
      )}

      {filter === "phonebook" ? (
        <div className={s.list}>
          {phonebookFiltered.length === 0 && <div className={s.hint}>Никого не найдено</div>}
          {phonebookFiltered.map((c) => (
            <button
              key={c.user.id}
              type="button"
              className={s.item}
              onClick={() => void openContact(c.user.id)}
            >
              <UserAvatar
                username={c.name || displayName(c.user)}
                avatarUrl={c.user.avatar_url}
                userId={c.user.id}
              />
              <div className={s.meta}>
                <div className={s.nameRow}>
                  <span className={s.name}>{c.name || displayName(c.user)}</span>
                </div>
                <span className={s.preview}>
                  @{c.user.username}
                  {c.user.phone && ` · ${formatPhoneDisplay(c.user.phone)}`}
                </span>
              </div>
            </button>
          ))}
        </div>
      ) : peopleTab ? (
        <div className={s.list} data-tour="contact-list" {...rowPress}>
          {savedRow}
          {contacts.length === 0 && !showSaved && (
            <div className={s.hint}>
              {search.trim() ? "Никого не найдено" : "Найдите человека по нику, имени или телефону — он появится здесь"}
            </div>
          )}
          {contacts.map((row) => {
            const active = !!row.chatId && row.chatId === activeChatId;
            const chatId = row.chatId;
            return (
              <button
                key={row.user.id}
                type="button"
                className={active ? s.itemActive : s.item}
                data-pin-kind="contacts"
                data-pin-id={row.user.id}
                // У бота свой чат (поддержка, новости) — его и открываем.
                onClick={() => void (row.bot && chatId ? openChat(chatId) : openContact(row.user.id))}
              >
                {row.bot ? (
                  <SupportAvatar kind={row.bot} />
                ) : (
                  <UserAvatar username={row.name} avatarUrl={row.user.avatar_url} userId={row.user.id} />
                )}
                <div className={s.meta}>
                  <div className={s.nameRow}>
                    <span className={s.name}>{row.name}</span>
                    {row.bot && <OfficialBadge />}
                    {!row.bot && row.user.is_premium && <PremiumBadge />}
                    {!row.bot && <CustomStatusBadge userId={row.user.id} compact />}
                    {!row.bot && <GameBadge userId={row.user.id} compact />}
                  </div>
                  <span className={s.preview}>@{row.user.username}</span>
                </div>
                <div className={s.aside}>{pinButton("contacts", row.user.id, pinnedContacts.includes(row.user.id))}</div>
              </button>
            );
          })}
        </div>
      ) : (
      <div className={s.list} data-tour="chat-list" {...rowPress}>
        {savedRow}
        {filtered.length === 0 && !showSaved && (
          <div className={s.hint}>
            Найдите пользователя по имени или телефону
          </div>
        )}
        {filtered.map((chat) => {
          const peer = chatPeer(chat);
          const isPinned = pinnedChats.includes(chat.id);
          const unread = unreadCounts[chat.id] ?? 0;
          const hasUnread = unread > 0;
          const quiet = chat.type !== "saved" && chatLevel(notifySettings, chat.id) === "none";
          return (
            <button
              key={chat.id}
              type="button"
              className={chat.id === activeChatId ? s.itemActive : s.item}
              data-chat-id={chat.id}
              data-pin-kind="chats"
              data-pin-id={chat.id}
              aria-current={chat.id === activeChatId || undefined}
              title={collapsed ? displayName(peer) : undefined}
              aria-label={collapsed ? displayName(peer) + (hasUnread ? `, непрочитанных: ${unread}` : "") : undefined}
              onClick={() => void openChat(chat.id)}
            >
              {chat.type === "support" || chat.type === "news" ? (
                <SupportAvatar kind={chat.type === "news" ? "news" : "support"} />
              ) : (
                <UserAvatar username={displayName(peer)} avatarUrl={peer.avatar_url} userId={peer.id} />
              )}
              <div className={s.meta}>
                <div className={s.nameRow}>
                  <span className={hasUnread ? s.nameUnread : s.name}>{displayName(peer)}</span>
                  {(chat.type === "support" || chat.type === "news") && <OfficialBadge />}
                  {chat.type === "direct" && "premium" in peer && peer.premium && <PremiumBadge />}
                  {chat.type === "direct" && <CustomStatusBadge userId={peer.id} compact />}
                  {chat.type === "direct" && <GameBadge userId={peer.id} compact />}
                  {quiet && (
                    <span title="Уведомления выключены" aria-label="Уведомления выключены">
                      🔕
                    </span>
                  )}
                </div>
                <PreviewLine chat={chat} className={hasUnread ? s.previewUnread : s.preview}>
                  {lastPreview(chat)}
                </PreviewLine>
              </div>
              <div className={s.aside}>
                <span className={hasUnread ? s.timeUnread : s.time}>
                  {lastTime(chat)}
                </span>
                <span className={s.asideRow}>
                  {pinButton("chats", chat.id, isPinned)}
                  {hasUnread && <UnreadBadge count={unread} mentions={unreadMentions[chat.id] ?? 0} quiet={quiet} />}
                </span>
              </div>
            </button>
          );
        })}
      </div>
      )}
      {/* В body: список прокручивается и сидит на стекле (backdrop-filter) — внутри него fixed уехал бы со строками. */}
      {phone && !peopleTab && createPortal(
        <button type="button" className={s.fab} data-tour="new-chat" onClick={() => setNewChatOpen(true)} aria-label="Новый чат" title="Новый чат">
          <Plus size={26} />
        </button>,
        document.body,
      )}
      {rowMenu && (
        <MessageMenu
          at={rowMenu}
          reaction={null}
          actions={[
            {
              label: isPinnedRow(rowMenu.kind, rowMenu.id) ? "📌 Открепить" : "📌 Закрепить сверху",
              onClick: () => void pin(rowMenu.kind, rowMenu.id),
            },
          ]}
          onClose={() => setRowMenu(null)}
        />
      )}
      {newChatOpen && (
        <NewChatDialog
          onClose={() => setNewChatOpen(false)}
          onOpen={(userId) => {
            setNewChatOpen(false);
            void openContact(userId);
          }}
        />
      )}
    </div>
  );
}
