import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEFAULT_GLASS_TRANSPARENCY } from "../styles/glass";

/** С какой ширины окна панель собеседника помещается рядом с чатом (PeerPanel.module.css). */
export const PEER_WIDE_QUERY = "(min-width: 1100px)";

export type AppTab = "chats" | "stars" | "calls" | "settings" | "blackhole";
export type SettingsSection =
  | "profile"
  | "status"
  | "notifications"
  | "calls"
  | "chats"
  | "appearance"
  | "account"
  | "devices"
  | "privacy"
  | "security"
  | "agents"
  | "premium"
  | "learning"
  | "about";

interface UiState {
  tab: AppTab;
  /** На мобиле: чат открыт на весь экран. Не персистим — иначе после reload залипает оверлей. */
  mobileChatOpen: boolean;
  /** ПК: правая панель собеседника. */
  peerPanelOpen: boolean;
  /** Окно уже PEER_WIDE_QUERY: панель собеседника выезжает поверх чата (не персистим). */
  peerOverlayOpen: boolean;
  /** Старое «Избранное» этого браузера: читается из хранилища один раз и переносится в закреплённые. */
  favoriteChatIds: string[];
  /** Прозрачность liquid glass, 0..100 %. */
  glassTransparency: number;
  /** «Размер текста»: текст сообщений, px (12–22); null — по умолчанию для раскладки. Своё на каждом устройстве. */
  textSize: number | null;
  /** Звуки Созвездия: вход и выход, стук, приглашения. */
  starSounds: boolean;
  /** «Калимба в вате» при выключении (ля) и включении (ля октавой выше) своего микрофона. */
  micSounds: boolean;
  /** «Отошёл» по системному детектору простоя (Chrome/Edge на ПК, с разрешения). */
  systemIdle: boolean;
  /** Через сколько минут без действий — «отошёл». */
  idleMinutes: number;
  /** Панель «Участники» в Созвездии открыта (на ПК). */
  starMembersOpen: boolean;
  /** Свёрнутые этажи в списке комнат Рабочих Звёзд. */
  collapsedFloorIds: string[];
  /** Свёрнутые разделы Звёзд: «<id Звезды>:satellite» или «<id Звезды>:planet». */
  collapsedStarSections: string[];
  /** Подсказку «Это Звезда» на «Обзоре» уже прочитали («Понятно»). */
  starHintSeen: boolean;
  setStarHintSeen: (seen: boolean) => void;
  /** Окно «Обратная связь» (не персистим). */
  feedbackOpen: boolean;
  /** Открытый раздел настроек; null — список разделов (на телефоне). */
  settingsSection: SettingsSection | null;
  setSettingsSection: (section: SettingsSection | null) => void;
  /** Перейти в настройки сразу к разделу. */
  openSettings: (section: SettingsSection) => void;
  setFeedbackOpen: (open: boolean) => void;
  setTab: (tab: AppTab) => void;
  setMobileChatOpen: (open: boolean) => void;
  setPeerPanelOpen: (open: boolean) => void;
  setPeerOverlayOpen: (open: boolean) => void;
  /** Кнопка в шапке чата: на широком окне — панель рядом, на узком — поверх чата. */
  togglePeerPanel: () => void;
  setGlassTransparency: (value: number) => void;
  setTextSize: (value: number | null) => void;
  setStarSounds: (on: boolean) => void;
  setMicSounds: (on: boolean) => void;
  setSystemIdle: (on: boolean) => void;
  setIdleMinutes: (minutes: number) => void;
  setStarMembersOpen: (open: boolean) => void;
  toggleFloor: (floorId: string) => void;
  toggleStarSection: (key: string) => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      tab: "chats",
      mobileChatOpen: false,
      peerPanelOpen: true,
      peerOverlayOpen: false,
      favoriteChatIds: [],
      glassTransparency: DEFAULT_GLASS_TRANSPARENCY,
      textSize: null,
      starSounds: true,
      micSounds: true,
      systemIdle: false,
      idleMinutes: 5,
      starMembersOpen: false,
      collapsedFloorIds: [],
      collapsedStarSections: [],
      starHintSeen: false,
      feedbackOpen: false,
      settingsSection: null,

      setSettingsSection: (settingsSection) => set({ settingsSection }),
      openSettings: (settingsSection) => set({ tab: "settings", mobileChatOpen: false, settingsSection }),
      setFeedbackOpen: (feedbackOpen) => set({ feedbackOpen }),
      setTab: (tab) => set({ tab, mobileChatOpen: false }),
      setMobileChatOpen: (mobileChatOpen) => set({ mobileChatOpen }),
      setPeerPanelOpen: (peerPanelOpen) => set({ peerPanelOpen }),
      setPeerOverlayOpen: (peerOverlayOpen) => set({ peerOverlayOpen }),
      togglePeerPanel: () =>
        set((s) =>
          window.matchMedia?.(PEER_WIDE_QUERY).matches
            ? { peerPanelOpen: !s.peerPanelOpen, peerOverlayOpen: false }
            : { peerOverlayOpen: !s.peerOverlayOpen }
        ),
      setGlassTransparency: (glassTransparency) => set({ glassTransparency }),
      setTextSize: (textSize) => set({ textSize }),
      setStarSounds: (starSounds) => set({ starSounds }),
      setMicSounds: (micSounds) => set({ micSounds }),
      setSystemIdle: (systemIdle) => set({ systemIdle }),
      setIdleMinutes: (idleMinutes) => set({ idleMinutes }),
      setStarMembersOpen: (starMembersOpen) => set({ starMembersOpen }),
      toggleFloor: (floorId) =>
        set((s) => ({
          collapsedFloorIds: s.collapsedFloorIds.includes(floorId)
            ? s.collapsedFloorIds.filter((id) => id !== floorId)
            : [...s.collapsedFloorIds, floorId],
        })),
      setStarHintSeen: (starHintSeen) => set({ starHintSeen }),
      toggleStarSection: (key) =>
        set((s) => ({
          collapsedStarSections: s.collapsedStarSections.includes(key)
            ? s.collapsedStarSections.filter((k) => k !== key)
            : [...s.collapsedStarSections, key],
        })),

    }),
    {
      name: "quazar-ui",
      // Раздела «Контакты» больше нет: у кого он был открыт последним, попадёт в чаты.
      merge: (saved, current) => {
        const next = { ...current, ...(saved as Partial<UiState>) };
        return (next.tab as string) === "contacts" ? { ...next, tab: "chats" as const } : next;
      },
      partialize: (state) => ({
        tab: state.tab,
        peerPanelOpen: state.peerPanelOpen,
        glassTransparency: state.glassTransparency,
        textSize: state.textSize,
        starSounds: state.starSounds,
        micSounds: state.micSounds,
        systemIdle: state.systemIdle,
        idleMinutes: state.idleMinutes,
        starMembersOpen: state.starMembersOpen,
        collapsedFloorIds: state.collapsedFloorIds,
        collapsedStarSections: state.collapsedStarSections,
        starHintSeen: state.starHintSeen,
        settingsSection: state.settingsSection,
      }),
    }
  )
);
