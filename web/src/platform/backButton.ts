/**
 * «Назад» (кнопка, жест) закрывает то, что открыто последним: фото, видео, окно, экран чата
 * или Спутника на телефоне; потом — с другой вкладки в «Чаты»; дальше — как обычно
 * (приложение свернётся, браузер уйдёт со страницы).
 *
 * - Приложение для Android: нативная часть (MainActivity) спрашивает window.quazarBack().
 * - Браузер и PWA: пока есть что закрыть, в истории лежит одна служебная запись (та же страница).
 *   «Назад» снимает её — ловим popstate и закрываем верхний слой; осталось что закрыть —
 *   кладём запись снова. Закрыли крестиком — убираем запись сами (history.back, этот popstate молчит).
 */
import { useEffect, useRef } from "react";

/** true (или ничего) — «Назад» обработан; false — пропустить к тому, что открыто раньше. */
type BackHandler = () => boolean | void;

interface Entry {
  handler: () => BackHandler;
  /** Запасной уровень (с вкладки в «Чаты»): только когда закрыть больше нечего. */
  fallback: boolean;
}

const stack: Entry[] = [];

/** Обработать «Назад»: от последнего открытого к первому, запасные — в самом конце. */
export function handleBack(): boolean {
  for (const fallback of [false, true]) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].fallback === fallback && stack[i].handler()() !== false) return true;
    }
  }
  return false;
}

/**
 * Пока компонент на экране (и active), «Назад» вызывает onBack. Место в очереди — по времени
 * открытия: новый onBack на каждом рендере его не меняет. В очереди держите только то, что
 * действительно закроется (условие — в active): в браузере под каждый слой — запись в истории.
 */
export function useBackButton(onBack: BackHandler, active = true, options: { fallback?: boolean } = {}): void {
  const latest = useRef(onBack);
  latest.current = onBack;
  const fallback = !!options.fallback;
  useEffect(() => {
    if (!active) return;
    const entry: Entry = { handler: () => latest.current, fallback };
    stack.push(entry);
    historyMode?.changed();
    return () => {
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
      historyMode?.changed();
    };
  }, [active, fallback]);
}

/** Служебная запись в истории браузера: та же страница, плюс эта метка в state. */
const MARK = "quazarBack";

interface HistoryMode {
  changed(): void;
}

let historyMode: HistoryMode | null = null;

/** Режим истории браузера (PWA, вкладка). Возвращает выключатель — для тестов. */
function startHistoryMode(win: Window): () => void {
  const h = win.history;
  const ours = (state: unknown) => !!(state && typeof state === "object" && (state as Record<string, unknown>)[MARK]);
  /** Наша запись сейчас в истории над страницей. */
  let armed = ours(h.state);
  /** Сами вызвали history.back(), ждём его popstate — не считать нажатием «Назад». */
  let removing = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const sync = () => {
    timer = null;
    if (removing) return; // допишем после popstate
    const want = stack.length > 0;
    // Safari бросает исключение, если историю трогают слишком часто (>100 раз за 30 с) — тогда «Назад»
    // просто сработает по-браузерному.
    try {
      if (want && !armed) {
        // Свой state роутера сохраняем: для него это та же запись, переход «назад» к ней — без смены страницы.
        h.pushState({ ...(h.state ?? {}), [MARK]: true }, "");
        armed = true;
      } else if (!want && armed) {
        armed = false;
        // Только если запись — текущая: после перехода по страницам back увёл бы со страницы.
        if (ours(h.state)) {
          removing = true;
          h.back();
        }
      }
    } catch {
      removing = false;
    }
  };
  const changed = () => {
    if (!timer) timer = setTimeout(sync, 0);
  };

  const onPop = (e: PopStateEvent) => {
    if (removing) {
      removing = false;
      armed = ours(e.state);
      changed();
      return;
    }
    if (ours(e.state)) {
      // Вернулись «Вперёд» на нашу запись.
      armed = true;
      changed();
      return;
    }
    if (!armed) return; // обычный переход по страницам — не наш
    armed = false;
    handleBack();
    changed(); // ещё есть что закрыть — снова кладём запись
  };

  win.addEventListener("popstate", onPop);
  historyMode = { changed };
  changed();
  return () => {
    win.removeEventListener("popstate", onPop);
    if (timer) clearTimeout(timer);
    historyMode = null;
  };
}

/** Подключить при старте: в Android — к нативной кнопке, в браузере и PWA — к истории. */
export function installBackButton(win: Window = window): () => void {
  (win as unknown as { quazarBack?: () => boolean }).quazarBack = handleBack;
  const nativeBack =
    (win as unknown as { Capacitor?: { getPlatform?(): string } }).Capacitor?.getPlatform?.() === "android" ||
    !!(win as unknown as { quazarDesktop?: unknown }).quazarDesktop;
  // В приложении для Android «Назад» приходит из MainActivity; в десктопе кнопки «Назад» нет.
  return nativeBack ? () => undefined : startHistoryMode(win);
}
