/**
 * Кнопка «Назад» в приложении для Android: нативная часть (MainActivity) спрашивает
 * window.quazarBack(). Закрывается последнее открытое — фото, видео, окно; на телефоне
 * из чата возвращаемся к списку. Вернули false — закрывать нечего, приложение свернётся.
 */
import { useEffect, useRef } from "react";

/** true — «Назад» обработан; false — пропустить к тому, что открыто раньше. */
type BackHandler = () => boolean | void;

const stack: { handler: () => BackHandler }[] = [];

/** Обработать «Назад»: от последнего открытого к первому. */
export function handleBack(): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].handler()() !== false) return true;
  }
  return false;
}

/**
 * Пока компонент на экране (и active), «Назад» вызывает onBack. Место в очереди — по времени
 * открытия: новый onBack на каждом рендере его не меняет.
 */
export function useBackButton(onBack: BackHandler, active = true): void {
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    if (!active) return;
    const entry = { handler: () => latest.current };
    stack.push(entry);
    return () => {
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
    };
  }, [active]);
}

/** Подключить к нативной кнопке. Вызывается один раз при старте; в браузере ничего не мешает. */
export function installBackButton(): void {
  (window as unknown as { quazarBack?: () => boolean }).quazarBack = handleBack;
}
