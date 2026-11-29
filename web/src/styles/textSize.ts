/**
 * «Размер текста» (Настройки → Оформление), как в Telegram: размер текста сообщений в пикселях.
 * Весь интерфейс растёт вместе с ним: font-size везде — calc(Npx * var(--qz-text-scale)), а
 * текст сообщений в CSS — 14px, поэтому множитель = размер / 14.
 * Не выбран (null) — как задумано для раскладки: на телефоне 16 (множитель 1.15 в theme.css),
 * на компьютере 14.
 */

/** Текст сообщения в CSS при множителе 1. */
const MESSAGE_PX = 14;
export const TEXT_SIZE_MIN = 12;
export const TEXT_SIZE_MAX = 22;

/** Размер по умолчанию для раскладки — его показывает ползунок, пока пользователь ничего не выбрал. */
export function defaultTextSize(phone: boolean): number {
  return phone ? 16 : 14;
}

export function clampTextSize(size: number): number {
  return Math.min(TEXT_SIZE_MAX, Math.max(TEXT_SIZE_MIN, Math.round(size)));
}

/** Выбранный размер → --qz-text-scale на <html>; null — убрать, решает theme.css. */
export function applyTextSize(size: number | null, root: HTMLElement = document.documentElement): void {
  if (size === null || !Number.isFinite(size)) {
    root.style.removeProperty("--qz-text-scale");
    return;
  }
  root.style.setProperty("--qz-text-scale", (clampTextSize(size) / MESSAGE_PX).toFixed(4));
}
