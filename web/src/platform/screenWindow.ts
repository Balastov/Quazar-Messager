/**
 * Показ экрана в отдельном окне десктопа. Окно пустое и того же origin: страница Quazar сама рисует в нём
 * порталом, а здесь — всё, что нужно чужому документу: стили, тема, клавиши разговора и закрытие.
 */
import { desktop } from "./desktop";

export const SCREEN_WINDOW_NAME = "quazar-screen";

export interface OpenedScreenWindow {
  container: HTMLElement;
  close(): void;
}

/** Есть ли отдельное окно: только новое приложение для компьютера; браузер и старое — полный экран, как раньше. */
export function canOpenScreenWindow(): boolean {
  return !!desktop()?.screenWindow;
}

/** Стили и тема окна Quazar — в другое окно; новые (подгруженные позже, сменили тему) — тоже. */
function mirrorStyles(doc: Document): () => void {
  const isStyle = (node: Node): node is HTMLElement =>
    node instanceof HTMLStyleElement || (node instanceof HTMLLinkElement && node.rel === "stylesheet");
  const copies = new Map<Node, HTMLElement>();
  const sync = () => {
    const styles = [...document.head.childNodes].filter(isStyle);
    for (const [source, copy] of copies) {
      if (!styles.includes(source as HTMLElement)) { copy.remove(); copies.delete(source); }
    }
    for (const source of styles) {
      const known = copies.get(source);
      if (known) {
        if (source instanceof HTMLStyleElement && known.textContent !== source.textContent) known.textContent = source.textContent;
        continue;
      }
      const copy = doc.importNode(source, true);
      if (source instanceof HTMLLinkElement) (copy as HTMLLinkElement).href = source.href;
      copies.set(source, copy);
      doc.head.append(copy);
    }
  };
  const root = document.documentElement;
  const syncRoot = () => {
    for (const { name } of [...doc.documentElement.attributes]) {
      if (!root.hasAttribute(name)) doc.documentElement.removeAttribute(name);
    }
    for (const { name, value } of [...root.attributes]) doc.documentElement.setAttribute(name, value);
  };
  sync();
  syncRoot();
  const head = new MutationObserver(sync);
  head.observe(document.head, { childList: true, subtree: true, characterData: true });
  const attributes = new MutationObserver(syncRoot);
  attributes.observe(root, { attributes: true });
  return () => { head.disconnect(); attributes.disconnect(); };
}

const editable = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
};

/**
 * Клавиши микрофона, звука и рации слушает главное окно — повторяем нажатия там. Esc закрывает окно Quazar поверх
 * показа («Позвать»), а если его нет — возвращает показ в Quazar.
 */
function forwardKeys(win: Window, onEscape: () => void): void {
  const forward = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      if (event.type !== "keydown") return;
      if (!win.document.querySelector('[role="dialog"][aria-modal="true"]')) { onEscape(); return; }
    } else if (editable(event.target)) return;
    const { key, code, ctrlKey, shiftKey, altKey, metaKey, repeat, location } = event;
    const copy = new KeyboardEvent(event.type, { key, code, ctrlKey, shiftKey, altKey, metaKey, repeat, location, bubbles: true, cancelable: true });
    if (!document.body.dispatchEvent(copy)) event.preventDefault();
  };
  win.addEventListener("keydown", forward);
  win.addEventListener("keyup", forward);
  // Ушли из окна с зажатой рацией — отпускания клавиши не будет.
  win.addEventListener("blur", () => window.dispatchEvent(new Event("blur")));
}

/** Открыть окно показа (по нажатию). null — не открылось. onClose — закрыли любым способом, один раз. */
export function openScreenWindow(onClose: () => void): OpenedScreenWindow | null {
  const win = window.open("about:blank", SCREEN_WINDOW_NAME, "popup");
  if (!win) return null;
  const doc = win.document;
  doc.title = "Quazar — демонстрация экрана";
  doc.body.style.cssText = "margin:0;overflow:hidden;background:#05040b";
  const container = doc.createElement("div");
  container.style.cssText = "position:fixed;inset:0";
  doc.body.replaceChildren(container);
  const stopStyles = mirrorStyles(doc);
  let closed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    stopStyles();
    stopState?.();
    onClose();
  };
  const close = () => { finish(); win.close(); };
  // Десктоп сообщает и о закрытии, которого страница окна не увидела.
  const stopState = desktop()?.onScreenWindow?.((state) => { if (!state && win.closed) finish(); });
  win.addEventListener("pagehide", finish);
  forwardKeys(win, close);
  return { container, close };
}
