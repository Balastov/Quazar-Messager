/**
 * Вспышка при касании (styles/glow.css, класс qz-tap).
 * На сенсорном экране подсветки при наведении нет: она залипает после касания.
 * Вместо неё кнопка или строка коротко вспыхивает в момент нажатия.
 *
 * Здесь же отмечаем прозрачные значки (крестик, «+»…) классом qz-glow-icon: у них
 * свечение по форме почти не видно (тонкая линия), им нужна подложка пошире.
 * По CSS «прозрачная ли кнопка» не узнать, поэтому смотрим на неё при наведении.
 */
const TARGET = 'button, [role="button"], .qz-contour';
/** Значок: не больше этого по обеим сторонам. */
const ICON_MAX = 48;

function isDisabled(el: Element): boolean {
  return (el as HTMLButtonElement).disabled === true || el.getAttribute("aria-disabled") === "true" || el.classList.contains("qz-no-glow");
}

/** Прозрачность цвета из getComputedStyle: «transparent», rgb(…) или rgba(…, a). */
function alphaOf(color: string): number {
  if (!color || color === "transparent") return 0;
  const m = /rgba?\(([^)]+)\)/.exec(color);
  if (!m) return 1;
  const parts = m[1].split(/[\s,/]+/).filter(Boolean);
  return parts.length >= 4 ? parseFloat(parts[3]) : 1;
}

/** Прозрачная кнопка-значок без картинки внутри (аватар светится по своему кругу). */
export function isBareIcon(el: Element): boolean {
  if (el.classList.contains("qz-contour") || el.querySelector("img, video, canvas")) return false;
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.width > ICON_MAX || r.height > ICON_MAX) return false;
  // Внутри не должно быть ничего с заливкой: кружок аватара с буквами светится по своей форме.
  return [el, ...Array.from(el.querySelectorAll("*"))].every(hasNoFill);
}

function hasNoFill(node: Element): boolean {
  const st = getComputedStyle(node);
  // Еле заметный фон при наведении (--qz-bg-soft, 4 %) свечению не мешает.
  return alphaOf(st.backgroundColor) < 0.1 && /^(none|initial)?$/.test(st.backgroundImage ?? "");
}

/**
 * Подложка — псевдоэлемент ::after с position: absolute. Его ставим, только если он ничего не сдвинет:
 * у кнопки нет своего ::after, а если её саму надо сделать position: relative — внутри нет
 * абсолютно позиционированных значков (бейджей), которые привязаны к кому-то выше.
 */
function glowPlacement(el: Element): { rel: boolean } | null {
  const after = getComputedStyle(el, "::after").content;
  if (after && after !== "none" && after !== "normal") return null;
  const pos = getComputedStyle(el).position;
  if (pos && pos !== "static") return { rel: false };
  const pinned = Array.from(el.querySelectorAll("*")).some((n) => /^(absolute|fixed)$/.test(getComputedStyle(n).position));
  return pinned ? null : { rel: true };
}

/** Проверяем при каждом наведении: кнопка могла сменить вид (стала активной, с заливкой). */
export function markIcon(el: Element): void {
  const place = isBareIcon(el) ? glowPlacement(el) : null;
  el.classList.toggle("qz-glow-icon", !!place);
  el.classList.toggle("qz-glow-rel", !!place?.rel);
  if (place) {
    const r = el.getBoundingClientRect();
    (el as HTMLElement).style.setProperty("--qz-icon-glow", `${Math.round(Math.max(r.width, r.height) + 20)}px`);
  }
}

export function flash(el: Element): void {
  el.classList.remove("qz-tap");
  // Перезапуск анимации, если коснулись повторно до её конца.
  void (el as HTMLElement).offsetWidth;
  el.classList.add("qz-tap");
}

export function installTapGlow(root: Document = document): () => void {
  const target = (e: Event) => {
    const el = (e.target as Element | null)?.closest?.(TARGET);
    return el && !isDisabled(el) ? el : null;
  };
  const onOver = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    const el = target(e);
    if (el) markIcon(el);
  };
  const onDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse") return;
    const el = target(e);
    if (!el) return;
    markIcon(el);
    flash(el);
  };
  const onEnd = (e: AnimationEvent) => {
    if (e.animationName.startsWith("qz-tap")) (e.target as Element).classList.remove("qz-tap");
  };
  root.addEventListener("pointerover", onOver, { capture: true, passive: true });
  root.addEventListener("pointerdown", onDown, { capture: true, passive: true });
  root.addEventListener("animationend", onEnd, true);
  return () => {
    root.removeEventListener("pointerover", onOver, { capture: true });
    root.removeEventListener("pointerdown", onDown, { capture: true });
    root.removeEventListener("animationend", onEnd, true);
  };
}
