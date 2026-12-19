'use strict';
// Размер, положение и «развёрнуто» главного окна: запоминаем между запусками.
// Монитор могли отключить или сменить разрешение — тогда окно возвращается на видимый экран.

const DEFAULT_SIZE = { width: 1240, height: 820 };
const MIN_SIZE = { width: 380, height: 560 };
const SAVE_DELAY_MS = 500;

const finite = value => typeof value === 'number' && Number.isFinite(value);

/** Сохранённое состояние или null, если файла нет или он испорчен. */
function parseState(text) {
  try {
    const data = JSON.parse(text);
    if (!data || !finite(data.width) || !finite(data.height)) return null;
    return {
      x: finite(data.x) ? Math.round(data.x) : undefined,
      y: finite(data.y) ? Math.round(data.y) : undefined,
      width: Math.round(data.width),
      height: Math.round(data.height),
      maximized: data.maximized === true,
    };
  } catch {
    return null;
  }
}

function overlap(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * Опции BrowserWindow (x, y, width, height) по сохранённому состоянию и рабочим областям экранов.
 * Окно должно поместиться на экран, с которым больше всего пересекается; не пересекается ни с одним —
 * сохранённый размер (в пределах основного экрана) по центру, без x/y.
 */
function fitBounds(state, workAreas) {
  const areas = (workAreas ?? []).filter(a => a && finite(a.width) && finite(a.height));
  if (!state) return { ...DEFAULT_SIZE };
  const size = { width: Math.max(MIN_SIZE.width, state.width), height: Math.max(MIN_SIZE.height, state.height) };
  if (!areas.length) return size;
  const placed = finite(state.x) && finite(state.y) ? { x: state.x, y: state.y, ...size } : null;
  const best = placed
    ? areas.map(area => ({ area, score: overlap(placed, area) })).sort((a, b) => b.score - a.score)[0]
    : null;
  if (!best || best.score <= 0) {
    const area = areas[0];
    return { width: Math.min(size.width, area.width), height: Math.min(size.height, area.height) };
  }
  const { area } = best;
  const width = Math.min(size.width, area.width);
  const height = Math.min(size.height, area.height);
  const x = Math.min(Math.max(placed.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(placed.y, area.y), area.y + area.height - height);
  return { x, y, width, height };
}

class WindowState {
  constructor({ file, fs }) {
    this.file = file;
    this.fs = fs;
    this.timer = null;
    this.state = null;
  }

  /** Прочитать сохранённое; повреждённый файл — как будто его нет. */
  load() {
    try {
      this.state = parseState(this.fs.readFileSync(this.file, 'utf8'));
    } catch {
      this.state = null;
    }
    return this.state;
  }

  /** Опции для нового окна. */
  options(workAreas) {
    return fitBounds(this.state, workAreas);
  }

  get maximized() {
    return !!this.state?.maximized;
  }

  /** Следить за окном: двигали, тянули, разворачивали — сохранить (с задержкой), закрывают — сразу. */
  track(win) {
    const later = () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.save(win), SAVE_DELAY_MS);
      this.timer.unref?.();
    };
    for (const name of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(name, later);
    win.on('close', () => this.save(win));
  }

  save(win) {
    clearTimeout(this.timer);
    this.timer = null;
    if (!win || win.isDestroyed?.() || win.isMinimized?.()) return;
    // Развёрнутое окно: запоминаем его обычный размер, чтобы «восстановить» возвращало его.
    const bounds = win.getNormalBounds?.() ?? win.getBounds();
    const state = { ...bounds, maximized: !!(win.isMaximized?.() || win.isFullScreen?.()) };
    this.state = state;
    try {
      this.fs.writeFileSync(this.file, JSON.stringify(state));
    } catch {
      // Нет места или прав — не мешаем работе, в следующий раз окно откроется по умолчанию.
    }
  }
}

module.exports = { WindowState, fitBounds, parseState, DEFAULT_SIZE, MIN_SIZE };
