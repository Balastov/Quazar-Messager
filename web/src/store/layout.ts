import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * Раскладка на компьютере: ширина и свёрнутость боковых панелей, компактное меню, ширина ленты.
 * Своя на каждом устройстве (на ноутбуке и большом мониторе удобно разное) — только localStorage.
 */

/** Список чатов: тянут за правый край. */
export const CHAT_LIST_MIN = 240;
export const CHAT_LIST_MAX = 480;
export const CHAT_LIST_DEFAULT = 320;
/** Свёрнутый список чатов — колонка аватаров. */
export const CHAT_LIST_COLLAPSED = 76;

/** Список каналов Звезды. */
export const CHANNELS_MIN = 200;
export const CHANNELS_MAX = 440;
export const CHANNELS_DEFAULT = 260;

/** Сколько оставить самому чату или каналу справа от списка. */
export const CONTENT_MIN = 360;

/** Ширина ленты сообщений, если не выбрана «широкая». */
export const FEED_MAX = 860;

export const PANE_KEY_STEP = 24;

/** Ширина панели в допустимых пределах: не уже min, не шире max и не съедая содержимое справа. */
export function clampPane(width: number, min: number, max: number, room = Number.POSITIVE_INFINITY): number {
  const upper = Math.max(min, Math.min(max, room - CONTENT_MIN));
  return Math.round(Math.min(upper, Math.max(min, width)));
}

interface LayoutState {
  /** null — ширина по умолчанию. */
  chatListWidth: number | null;
  chatListCollapsed: boolean;
  channelsWidth: number | null;
  channelsCollapsed: boolean;
  /** Левое меню без подписей — одни значки. */
  navCompact: boolean;
  /** Лента сообщений во всю ширину окна (иначе — не шире FEED_MAX, по центру). */
  wideFeed: boolean;
  /** Окно быстрого перехода (Ctrl+K). Не персистим. */
  quickSwitchOpen: boolean;
  setChatListWidth: (width: number | null) => void;
  setChatListCollapsed: (collapsed: boolean) => void;
  setChannelsWidth: (width: number | null) => void;
  setChannelsCollapsed: (collapsed: boolean) => void;
  setNavCompact: (compact: boolean) => void;
  setWideFeed: (wide: boolean) => void;
  setQuickSwitchOpen: (open: boolean) => void;
}

export const useLayoutStore = create<LayoutState>()(
  persist(
    (set) => ({
      chatListWidth: null,
      chatListCollapsed: false,
      channelsWidth: null,
      channelsCollapsed: false,
      navCompact: false,
      wideFeed: false,
      quickSwitchOpen: false,
      setChatListWidth: (chatListWidth) => set({ chatListWidth }),
      setChatListCollapsed: (chatListCollapsed) => set({ chatListCollapsed }),
      setChannelsWidth: (channelsWidth) => set({ channelsWidth }),
      setChannelsCollapsed: (channelsCollapsed) => set({ channelsCollapsed }),
      setNavCompact: (navCompact) => set({ navCompact }),
      setWideFeed: (wideFeed) => set({ wideFeed }),
      setQuickSwitchOpen: (quickSwitchOpen) => set({ quickSwitchOpen }),
    }),
    {
      name: "quazar-layout",
      partialize: (st) => ({
        chatListWidth: st.chatListWidth,
        chatListCollapsed: st.chatListCollapsed,
        channelsWidth: st.channelsWidth,
        channelsCollapsed: st.channelsCollapsed,
        navCompact: st.navCompact,
        wideFeed: st.wideFeed,
      }),
    }
  )
);
