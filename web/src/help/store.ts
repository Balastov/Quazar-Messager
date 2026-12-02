/** Окно «Справка» в приложении: какая статья открыта (null — закрыто). */
import { create } from "zustand";

interface HelpState {
  article: string | null;
  open(article?: string): void;
  close(): void;
}

export const useHelpStore = create<HelpState>((set) => ({
  article: null,
  open: (article = "glossary") => set({ article }),
  close: () => set({ article: null }),
}));

export const openHelp = (article?: string) => useHelpStore.getState().open(article);
