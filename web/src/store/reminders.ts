import { useEffect } from "react";
import { create } from "zustand";
import { remindersApi, type Reminder, type ReminderTarget } from "../api/messages";
import { socket } from "../ws/socket";

/** «Мои напоминания» о сообщениях — в чатах и Спутниках. Один список на все устройства:
 * сервер шлёт reminders_changed, когда напоминание поставили, отменили или оно сработало. */
interface RemindersState {
  items: Reminder[];
  loaded: boolean;
  load: () => Promise<void>;
  /** Поставить или переставить (одно на сообщение). */
  set: (target: ReminderTarget, at: Date) => Promise<Reminder>;
  cancel: (id: string) => Promise<void>;
  reset: () => void;
}

export const useRemindersStore = create<RemindersState>((set, get) => {
  let revision = 0;

  socket.on((event) => {
    if (event.type === "reminders_changed" && get().loaded) void get().load().catch(() => {});
  });
  // После входа и после обрыва связи — свежий список: пока связи не было, напоминание могло
  // сработать или смениться на другом устройстве.
  socket.onStatus((open) => {
    if (open) void get().load().catch(() => {});
  });

  return {
    items: [],
    loaded: false,

    load: async () => {
      const mine = ++revision;
      const items = await remindersApi.list();
      if (mine === revision) set({ items, loaded: true });
    },

    set: async (target, at) => {
      const item = await remindersApi.set(target, at);
      revision++;
      set((s) => ({
        items: [...s.items.filter((x) => x.id !== item.id && x.message_id !== item.message_id), item]
          .sort((a, b) => a.remind_at.localeCompare(b.remind_at)),
      }));
      return item;
    },

    cancel: async (id) => {
      await remindersApi.cancel(id);
      revision++;
      set((s) => ({ items: s.items.filter((x) => x.id !== id) }));
    },

    reset: () => {
      revision++;
      set({ items: [], loaded: false });
    },
  };
});

/** Моё напоминание об этом сообщении, если есть. */
export function reminderFor(items: Reminder[], messageId: string): Reminder | undefined {
  return items.find((r) => r.message_id === messageId);
}

let firstLoad: Promise<void> | null = null;

/** Список напоминаний для меню сообщения: при первом обращении — загрузить. */
export function useReminders(): Reminder[] {
  const items = useRemindersStore((s) => s.items);
  const loaded = useRemindersStore((s) => s.loaded);
  useEffect(() => {
    if (loaded || firstLoad) return;
    firstLoad = useRemindersStore.getState().load().catch(() => {}).finally(() => { firstLoad = null; });
  }, [loaded]);
  return items;
}
