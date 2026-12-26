import { create } from "zustand";
import { desktop } from "../platform/desktop";
import { canOpenScreenWindow, openScreenWindow, type OpenedScreenWindow } from "../platform/screenWindow";

/** Что показано в отдельном окне: комната и чей экран (null — оба показа рядом). */
export interface ScreenWindowTarget {
  starId: string;
  channelId: string;
  sharerId: string | null;
}

interface ScreenWindowState {
  target: ScreenWindowTarget | null;
  container: HTMLElement | null;
  /** Окно сейчас на весь экран. */
  full: boolean;
  /** Сколько мониторов: на один переносить некуда. */
  displays: number;
  /** false — отдельного окна здесь нет, разворачивайте показ как обычно. */
  open: (target: ScreenWindowTarget) => boolean;
  close: () => void;
}

let opened: OpenedScreenWindow | null = null;

export const useScreenWindow = create<ScreenWindowState>((set) => ({
  target: null,
  container: null,
  full: true,
  displays: 1,
  open: (target) => {
    if (opened) { set({ target }); return true; }
    if (!canOpenScreenWindow()) return false;
    opened = openScreenWindow(() => {
      opened = null;
      set({ target: null, container: null });
    });
    if (!opened) return false;
    set({ target, container: opened.container });
    return true;
  },
  close: () => opened?.close(),
}));

desktop()?.onScreenWindow?.((state) => {
  if (state) useScreenWindow.setState({ full: state.full, displays: state.displays });
});
