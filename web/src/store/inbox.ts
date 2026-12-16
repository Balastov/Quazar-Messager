import { create } from "zustand";
import { inboxApi, type InboxItem } from "../api/inbox";
import { notifyInbox } from "../notifications/notify";
import { socket } from "../ws/socket";
import { useStarsStore } from "./stars";
import { useUiStore } from "./ui";

const PAGE = 30;

interface InboxState {
  items: InboxItem[];
  unread: number;
  loaded: boolean;
  hasMore: boolean;
  onlyUnread: boolean;
  load: (onlyUnread?: boolean) => Promise<void>;
  loadMore: () => Promise<void>;
  /** Отметить прочитанным и открыть встречу или сообщение. */
  open: (item: InboxItem) => Promise<void>;
  /** Из push/системного уведомления или всплывашки: известны только id и куда вести. */
  openLink: (link: { notificationId?: string | null; starId?: string | null; channelId?: string | null }) => Promise<void>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  reset: () => void;
}

export const useInboxStore = create<InboxState>((set, get) => {
  let revision = 0;
  let liveRevision = 0;
  let cursor: InboxItem | undefined;
  const readLocally = (ids: string[] | null) => {
    const at = new Date().toISOString();
    set((s) => ({
      items: s.items
        .map((i) => (!i.read_at && (ids === null || ids.includes(i.id)) ? { ...i, read_at: at } : i))
        .filter((i) => !s.onlyUnread || !i.read_at),
    }));
  };

  socket.on((event) => {
    if (event.type === "inbox_new") {
      liveRevision++;
      const item = event.notification;
      set((s) => ({
        items: s.items.some((i) => i.id === item.id) || (s.onlyUnread && item.read_at) ? s.items : [item, ...s.items],
        unread: event.unread,
      }));
      // Напоминание о сообщении Спутника приходит только сюда (о личном — отдельным событием reminder).
      if (item.kind.startsWith("booking_") || (item.kind === "reminder" && item.data.star_id)) {
        void notifyInbox({ id: item.id, kind: item.kind, title: item.title, body: item.body, starId: item.data.star_id, channelId: item.data.channel_id });
      }
    } else if (event.type === "inbox_read") {
      liveRevision++;
      readLocally(event.ids);
      set({ unread: event.unread });
    } else if (event.type === "inbox_removed") {
      liveRevision++;
      const gone = new Set(event.ids);
      set((s) => ({ items: s.items.filter((i) => !gone.has(i.id)), unread: event.unread }));
    }
  });
  // После входа и после обрыва связи — свежий список (пока не было связи, могло прийти новое).
  socket.onStatus((open) => {
    if (open) void get().load().catch(() => {});
  });

  return {
    items: [],
    unread: 0,
    loaded: false,
    hasMore: false,
    onlyUnread: false,

    load: async (onlyUnread = get().onlyUnread) => {
      const mine = ++revision;
      const live = liveRevision;
      if (onlyUnread !== get().onlyUnread) {
        cursor = undefined;
        set({ onlyUnread, items: [], loaded: false, hasMore: false });
      }
      const page = await inboxApi.list(onlyUnread);
      if (mine !== revision) return;
      if (live !== liveRevision) return get().load(onlyUnread);
      cursor = page.items[page.items.length - 1];
      set({ items: page.items, unread: page.unread, loaded: true, hasMore: page.items.length >= PAGE });
    },

    loadMore: async () => {
      const last = cursor;
      if (!last || !get().hasMore) return;
      const mine = revision;
      const live = liveRevision;
      const page = await inboxApi.list(get().onlyUnread, last);
      if (mine !== revision || cursor !== last) return;
      if (live !== liveRevision) return get().loadMore();
      cursor = page.items[page.items.length - 1];
      set((s) => ({
        items: [...s.items, ...page.items.filter((i) => !s.items.some((x) => x.id === i.id))],
        unread: page.unread,
        hasMore: page.items.length >= PAGE,
      }));
    },

    markRead: async (id) => {
      const item = get().items.find((i) => i.id === id);
      const mine = revision;
      liveRevision++;
      if (item && !item.read_at) {
        readLocally([id]);
        set((s) => ({ unread: Math.max(0, s.unread - 1) }));
      }
      try {
        const { unread } = await inboxApi.read(id);
        if (mine === revision) set({ unread });
      } catch {
        if (mine === revision) void get().load().catch(() => {});
      }
    },

    markAllRead: async () => {
      const mine = revision;
      liveRevision++;
      readLocally(null);
      set({ unread: 0 });
      try {
        const { unread } = await inboxApi.readAll();
        if (mine === revision) set({ unread });
      } catch (error) {
        if (mine === revision) void get().load().catch(() => {});
        throw error;
      }
    },

    open: async (item) => {
      void get().markRead(item.id);
      const { star_id, channel_id, chat_id, message_id, thread_id, task_id, grant_id } = item.data;
      if (grant_id) {
        useUiStore.getState().openSettings("agents");
      } else if (star_id && task_id) {
        await useStarsStore.getState().openTasks(star_id, task_id);
      } else if (chat_id && message_id) {
        const { useChatStore } = await import("./chat");
        const ui = useUiStore.getState();
        ui.setTab("chats");
        ui.setMobileChatOpen(true);
        await useChatStore.getState().openMessage(chat_id, message_id);
      } else if (star_id && channel_id && message_id) {
        await useStarsStore.getState().jumpTo({ id: message_id, star_id, channel_id, thread_id });
      } else if (star_id && channel_id) {
        await useStarsStore.getState().openChannelLink(star_id, channel_id);
      }
    },

    openLink: async ({ notificationId, starId, channelId }) => {
      // Уведомление уже в списке — откроем то, на что оно указывает (сообщение, а не только канал).
      const item = notificationId ? get().items.find((i) => i.id === notificationId) : undefined;
      if (item?.data.message_id) return get().open(item);
      if (notificationId) void get().markRead(notificationId);
      if (starId && channelId) await useStarsStore.getState().openChannelLink(starId, channelId);
    },

    reset: () => {
      revision++;
      cursor = undefined;
      set({ items: [], unread: 0, loaded: false, hasMore: false, onlyUnread: false });
    },
  };
});
