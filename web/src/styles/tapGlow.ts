/**
 * Вспышка при касании (styles/glow.css, класс qz-tap).
 * На сенсорном экране подсветки при наведении нет: она залипает после касания.
 * Вместо неё кнопка или строка коротко вспыхивает в момент нажатия.
 */
const TARGET = 'button, [role="button"], .qz-contour';

function isDisabled(el: Element): boolean {
  return (el as HTMLButtonElement).disabled === true || el.getAttribute("aria-disabled") === "true" || el.classList.contains("qz-no-glow");
}

export function flash(el: Element): void {
  el.classList.remove("qz-tap");
  // Перезапуск анимации, если коснулись повторно до её конца.
  void (el as HTMLElement).offsetWidth;
  el.classList.add("qz-tap");
}

export function installTapGlow(root: Document = document): () => void {
  const onDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse") return;
    const el = (e.target as Element | null)?.closest?.(TARGET);
    if (!el || isDisabled(el)) return;
    flash(el);
  };
  const onEnd = (e: AnimationEvent) => {
    if (e.animationName.startsWith("qz-tap")) (e.target as Element).classList.remove("qz-tap");
  };
  root.addEventListener("pointerdown", onDown, { capture: true, passive: true });
  root.addEventListener("animationend", onEnd, true);
  return () => {
    root.removeEventListener("pointerdown", onDown, { capture: true });
    root.removeEventListener("animationend", onEnd, true);
  };
}
