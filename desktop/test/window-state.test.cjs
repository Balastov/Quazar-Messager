'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { WindowState, fitBounds, parseState, DEFAULT_SIZE } = require('../src/window-state.cjs');

const MAIN = { x: 0, y: 0, width: 1920, height: 1040 };
const RIGHT = { x: 1920, y: 0, width: 1280, height: 984 };

test('нет сохранённого — размер по умолчанию', () => {
  assert.deepEqual(fitBounds(null, [MAIN]), DEFAULT_SIZE);
  assert.equal(parseState('не json'), null);
  assert.equal(parseState('{"width":"a"}'), null);
});

test('окно возвращается туда, где было', () => {
  const state = parseState(JSON.stringify({ x: 100, y: 80, width: 1400, height: 900, maximized: true }));
  assert.deepEqual(fitBounds(state, [MAIN, RIGHT]), { x: 100, y: 80, width: 1400, height: 900 });
  assert.equal(state.maximized, true);
});

test('на втором мониторе: остаётся на нём и ужимается до его размера', () => {
  const state = { x: 2000, y: 50, width: 1600, height: 1200 };
  assert.deepEqual(fitBounds(state, [MAIN, RIGHT]), { x: 1920, y: 0, width: 1280, height: 984 });
});

test('монитор отключили — окно по центру основного экрана, без x/y', () => {
  const state = { x: 2100, y: 100, width: 1200, height: 800 };
  assert.deepEqual(fitBounds(state, [MAIN]), { width: 1200, height: 800 });
});

test('край окна за экраном — сдвигаем внутрь', () => {
  const state = { x: 1700, y: 900, width: 800, height: 600 };
  assert.deepEqual(fitBounds(state, [MAIN]), { x: 1120, y: 440, width: 800, height: 600 });
});

test('сохраняет обычный размер развёрнутого окна и не пишет свёрнутое', () => {
  const files = new Map();
  const fs = { readFileSync: f => { if (!files.has(f)) throw new Error('нет'); return files.get(f); }, writeFileSync: (f, v) => files.set(f, v) };
  const store = new WindowState({ file: 'state.json', fs });
  assert.equal(store.load(), null);
  const win = Object.assign(new EventEmitter(), {
    minimized: false,
    isDestroyed: () => false,
    isMinimized() { return this.minimized; },
    isMaximized: () => true,
    isFullScreen: () => false,
    getNormalBounds: () => ({ x: 10, y: 20, width: 1300, height: 850 }),
    getBounds: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
  });
  store.track(win);
  win.emit('close');
  assert.deepEqual(JSON.parse(files.get('state.json')), { x: 10, y: 20, width: 1300, height: 850, maximized: true });
  files.clear();
  win.minimized = true;
  win.emit('close');
  assert.equal(files.size, 0);
  const again = new WindowState({ file: 'state.json', fs: { readFileSync: () => JSON.stringify({ x: 10, y: 20, width: 1300, height: 850, maximized: true }) } });
  again.load();
  assert.equal(again.maximized, true);
});
