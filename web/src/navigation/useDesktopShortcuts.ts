import { useEffect } from "react";
import { useChatStore } from "../store/chat";
import { useLayoutStore } from "../store/layout";
import { useUiStore } from "../store/ui";

/** Открыто какое-нибудь окно (диалог, меню) — Esc и стрелки принадлежат ему. */
function modalOpen(): boolean {
  return !!document.querySelector('[role="dialog"][aria-modal="true"], [role="menu"]');
}

/** Ctrl на Windows и Linux, ⌘ на Mac. Клавиши — по физическому месту (code), чтобы работали в русской раскладке. */
const mod = (e: KeyboardEvent) => (e.ctrlKey || e.metaKey) && !e.altKey;

/** Соседний чат в списке слева (как он показан сейчас: закреплённые, по свежести). */
function stepChat(delta: 1 | -1): boolean {
  const rows = [...document.querySelectorAll<HTMLElement>("[data-chat-id]")];
  if (!rows.length) return false;
  const active = useChatStore.getState().activeChatId;
  const index = rows.findIndex((row) => row.dataset.chatId === active);
  const next = rows[index < 0 ? (delta > 0 ? 0 : rows.length - 1) : index + delta];
  if (!next) return false;
  next.click();
  next.scrollIntoView({ block: "nearest" });
  return true;
}

/**
 * Сочетания клавиш на компьютере:
 * Ctrl+K — быстрый переход; Ctrl+\ — свернуть/развернуть список слева (Ctrl+B занят жирным в поле ввода);
 * Alt+↑/↓ — предыдущий/следующий чат; Esc — закрыть панель собеседника поверх чата.
 */
export function useDesktopShortcuts(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return;
      const layout = useLayoutStore.getState();
      const ui = useUiStore.getState();
      if (mod(e) && !e.shiftKey && e.code === "KeyK") {
        e.preventDefault();
        layout.setQuickSwitchOpen(!layout.quickSwitchOpen);
        return;
      }
      if (layout.quickSwitchOpen) return;
      if (mod(e) && !e.shiftKey && e.code === "Backslash") {
        e.preventDefault();
        if (ui.tab === "chats") layout.setChatListCollapsed(!layout.chatListCollapsed);
        else if (ui.tab === "stars") layout.setChannelsCollapsed(!layout.channelsCollapsed);
        else layout.setNavCompact(!layout.navCompact);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        if (ui.tab !== "chats" || modalOpen()) return;
        if (stepChat(e.key === "ArrowDown" ? 1 : -1)) e.preventDefault();
        return;
      }
      if (e.key === "Escape" && ui.peerOverlayOpen && !modalOpen()) {
        ui.setPeerOverlayOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
