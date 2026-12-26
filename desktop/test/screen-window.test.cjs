const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { ScreenWindow, isScreenWindow } = require('../src/screen-window.cjs');

const ONE = { id: 1, workArea: { x: 0, y: 0, width: 1440, height: 875 } };
const TWO = { id: 2, workArea: { x: 1440, y: 0, width: 2560, height: 1400 } };

class FakeWindow extends EventEmitter {
  constructor(bounds) { super(); this.bounds = bounds; this.full = false; this.destroyed = false;
    this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: fn => { this.openHandler = fn; } }); }
  getBounds() { return this.bounds; }
  setBounds(bounds) { this.bounds = bounds; }
  isFullScreen() { return this.full; }
  setFullScreen(on) { if (this.full === on) return; this.full = on; this.emit(on ? 'enter-full-screen' : 'leave-full-screen'); }
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; this.emit('closed'); }
}
function setup({ displays = [ONE, TWO], saved = null } = {}) {
  const states = [];
  let focus = 0;
  const screen = { getAllDisplays: () => displays, getPrimaryDisplay: () => displays[0],
    getDisplayMatching: b => displays.find(d => b.x >= d.workArea.x && b.x < d.workArea.x + d.workArea.width) ?? displays[0], on() {} };
  const fs = { readFileSync: () => { if (!saved) throw new Error('ENOENT'); return JSON.stringify(saved); }, writeFileSync() {} };
  const view = new ScreenWindow({ screen, fs, file: 'x', getMain: () => new FakeWindow({ x: 10, y: 10, width: 1000, height: 700 }),
    onState: state => states.push(state), onFocus: () => { focus++; } });
  return { view, states, focused: () => focus };
}
const on = (bounds, display) => bounds.x >= display.workArea.x && bounds.x + bounds.width <= display.workArea.x + display.workArea.width;

test('only the blank page with our name becomes the screen window, links do not', () => {
  assert.equal(isScreenWindow({ url: 'about:blank', frameName: 'quazar-screen' }), true);
  assert.equal(isScreenWindow({ url: 'https://example.com/', frameName: 'quazar-screen' }), false);
  assert.equal(isScreenWindow({ url: 'about:blank', frameName: '' }), false);
  assert.equal(isScreenWindow(), false);
});

test('opens on the monitor without Quazar, then where it was last time', () => {
  assert.ok(on(setup().view.options(), TWO));
  assert.ok(on(setup({ displays: [ONE] }).view.options(), ONE));
  const { x, y, width, height } = setup({ saved: { x: 100, y: 50, width: 900, height: 600 } }).view.options();
  assert.deepEqual({ x, y, width, height }, { x: 100, y: 50, width: 900, height: 600 });
  const { webPreferences } = setup().view.options();
  assert.deepEqual([webPreferences.preload, webPreferences.sandbox, webPreferences.contextIsolation, webPreferences.nodeIntegration], [undefined, true, true, false]);
});

test('goes full screen, toggles, moves to the next monitor and reports the closing', () => {
  const { view, states, focused } = setup();
  const win = new FakeWindow({ x: 1500, y: 10, width: 900, height: 600 });
  view.attach(win);
  assert.deepEqual(states.at(-1), { full: true, displays: 2 });
  assert.deepEqual(win.openHandler(), { action: 'deny' });
  view.command('move');
  assert.ok(on(win.getBounds(), ONE));
  assert.equal(win.isFullScreen(), true);
  view.command('full');
  assert.deepEqual(states.at(-1), { full: false, displays: 2 });
  view.command('quit');
  assert.equal(view.open, true);
  win.emit('focus');
  assert.equal(focused(), 1);
  view.destroy();
  assert.equal(states.at(-1), null);
  assert.equal(view.open, false);
  view.command('full');
});
