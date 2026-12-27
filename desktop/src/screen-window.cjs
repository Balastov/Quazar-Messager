'use strict';
// Показ экрана в своём окне: главное окно Quazar остаётся свободным, показ можно унести на другой монитор.
// Окно открывает сама страница (window.open с этим именем) и рисует в нём: пустая страница того же origin,
// в том же процессе, без preload и без переходов по ссылкам.
const { WindowState } = require('./window-state.cjs');

const FRAME_NAME = 'quazar-screen';

/** Страница просит окно показа, а не открыть ссылку. */
function isScreenWindow({ url, frameName } = {}) {
  return frameName === FRAME_NAME && (url === 'about:blank' || url === '');
}

function centre(area) {
  const width = Math.min(1280, area.width), height = Math.min(760, area.height);
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height };
}

class ScreenWindow {
  constructor({ screen, file, fs, getMain, icon, onState = () => {}, onFocus = () => {} }) {
    Object.assign(this, { screen, getMain, icon, onState, onFocus });
    this.place = new WindowState({ file, fs });
    this.place.load();
    this.window = null;
    for (const name of ['display-added', 'display-removed']) screen.on?.(name, () => this.report());
  }

  /** Где открыть: там же, где в прошлый раз; впервые — на другом мониторе, чем Quazar, если он есть. */
  bounds() {
    const displays = this.screen.getAllDisplays();
    if (this.place.state) return this.place.options(displays.map(display => display.workArea));
    const main = this.getMain();
    const own = main ? this.screen.getDisplayMatching(main.getBounds()) : this.screen.getPrimaryDisplay();
    return centre((displays.find(display => display.id !== own.id) ?? own).workArea);
  }

  options() {
    return { ...this.bounds(), minWidth: 480, minHeight: 320, show: true, frame: true, autoHideMenuBar: true, fullscreenable: true,
      backgroundColor: '#05040b', title: 'Quazar — демонстрация экрана', icon: this.icon,
      webPreferences: { preload: undefined, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false } };
  }

  /** Окно создано: на весь экран, следим за местом и фокусом. */
  attach(win) {
    this.window = win;
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    this.place.track(win);
    for (const name of ['enter-full-screen', 'leave-full-screen']) win.on(name, () => this.report());
    for (const name of ['focus', 'blur']) win.on(name, () => this.onFocus());
    win.on('closed', () => { if (this.window === win) { this.window = null; this.report(); this.onFocus(); } });
    win.setFullScreen(true);
    this.report();
  }

  get open() { return !!this.window && !this.window.isDestroyed(); }

  /** Что знает страница: открыто ли окно, на весь ли экран, есть ли куда перенести. null — окно закрыто. */
  report() {
    this.onState(this.open ? { full: this.window.isFullScreen(), displays: this.screen.getAllDisplays().length } : null);
  }

  /** Кнопки мини-формы: «В окне» / «На весь экран» и «На другой монитор». */
  command(action) {
    if (!this.open) return;
    if (action === 'full') this.window.setFullScreen(!this.window.isFullScreen());
    if (action === 'move') this.move();
  }

  move() {
    const win = this.window;
    const displays = this.screen.getAllDisplays();
    if (displays.length < 2) return;
    const current = this.screen.getDisplayMatching(win.getBounds());
    const next = displays[(displays.findIndex(display => display.id === current.id) + 1) % displays.length];
    const place = () => { if (!win.isDestroyed()) win.setBounds(centre(next.workArea)); };
    if (!win.isFullScreen()) { place(); return; }
    // Полноэкранное окно не двигается: сначала выходим, на новом мониторе снова на весь экран.
    win.once('leave-full-screen', () => { place(); if (!win.isDestroyed()) win.setFullScreen(true); });
    win.setFullScreen(false);
  }

  /** Страница Quazar перезагружается или упала — рисовать в окне больше некому. */
  destroy() { if (this.open) this.window.destroy(); }
}

module.exports = { ScreenWindow, isScreenWindow, FRAME_NAME };
