import { create } from "zustand";

/**
 * Как сейчас показан личный звонок:
 * full — на весь экран (две звезды или видео);
 * chat — звонок слева, переписка с этим человеком справа (компьютер);
 * mini — свёрнут в капсулу поверх мессенджера.
 */
export type CallView = "full" | "chat" | "mini";

interface CallViewState {
  view: CallView;
  /** Где стоит капсула на компьютере (перетаскивают мышью); null — по центру сверху. */
  capsule: { x: number; y: number } | null;
  setView: (view: CallView) => void;
  setCapsule: (pos: { x: number; y: number } | null) => void;
}

export const useCallViewStore = create<CallViewState>((set) => ({
  view: "full",
  capsule: null,
  setView: (view) => set({ view }),
  setCapsule: (capsule) => set({ capsule }),
}));
