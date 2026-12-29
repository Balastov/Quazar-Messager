const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const { installCapture } = require('../src/capture.cjs');

function fixture(getSources = async () => [{ id: 'screen:1', name: 'Screen', thumbnail: { toDataURL: () => 'data:image/png;base64,' } }], systemPicker = false) {
  let picker, handler;
  const listeners = {}, handlers = {}, mainFrame = {};
  class Window extends EventEmitter {
    constructor() { super(); picker = this; this.webContents = { mainFrame: {}, setWindowOpenHandler() {}, on() {} }; }
    isDestroyed() { return false; }
    async loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
    close() { this.emit('closed'); }
  }
  const owner = { webContents: { mainFrame }, isDestroyed: () => false };
  installCapture({ session: { setDisplayMediaRequestHandler: value => { handler = value; } }, BrowserWindow: Window,
    desktopCapturer: { getSources }, ipcMain: { on: (name, fn) => { listeners[name] = fn; }, handle: (name, fn) => { handlers[name] = fn; } }, getWindow: () => owner, systemPicker });
  return { request: patch => ({ frame: mainFrame, securityOrigin: 'quazar-app://app', userGesture: true, audioRequested: false, ...patch }),
    run: (...args) => handler(...args), get picker() { return picker; },
    event: () => ({ sender: picker.webContents, senderFrame: picker.webContents.mainFrame }), listeners, handlers };
}
test('capture rejects subframes, foreign origins and missing user gestures before enumerating sources', async () => {
  let enumerated = 0;
  const f = fixture(async () => { enumerated++; return []; });
  for (const patch of [{ frame: {} }, { securityOrigin: 'https://evil.test' }, { userGesture: false }]) {
    let result;
    await f.run(f.request(patch), value => { result = value; });
    assert.equal(result, null);
  }
  assert.equal(enumerated, 0);
});
test('capture starts only after an explicit source selection and cannot add unrequested audio', async () => {
  const f = fixture(); let result;
  await f.run(f.request(), value => { result = value; });
  assert.equal(result, undefined);
  const list = f.handlers['capture:list'](f.event());
  assert.equal(list.sources[0].name, 'Screen');
  f.listeners['capture:select'](f.event(), { id: 'screen:1', audio: true });
  assert.equal(result.video.id, 'screen:1');
  assert.equal(result.audio, undefined);
});
test('closing the picker cancels exactly once and a foreign IPC sender cannot select a screen', async () => {
  const f = fixture(); const results = [];
  await f.run(f.request({ audioRequested: true }), value => results.push(value));
  f.listeners['capture:select']({ sender: {}, senderFrame: {} }, { id: 'screen:1', audio: true });
  assert.equal(results.length, 0);
  f.picker.close();
  assert.deepEqual(results, [null]);
});
test('a second request cannot race source enumeration and replace the first picker', async () => {
  let resolve;
  const f = fixture(() => new Promise(done => { resolve = done; }));
  const first = f.run(f.request(), () => {});
  let rejected;
  await f.run(f.request(), value => { rejected = value; });
  assert.equal(rejected, null);
  resolve([]); await first; f.picker.close();
});
test('cancelling never passes an empty object, which Electron 45 rejects with a TypeError', async () => {
  const strict = value => { if (value !== null && !value?.video) throw new TypeError('Video was requested, but no video stream was provided'); };
  const f = fixture();
  await f.run(f.request(), strict);
  assert.doesNotThrow(() => f.picker.close());
  const g = fixture();
  await g.run(g.request(), strict);
  assert.doesNotThrow(() => g.listeners['capture:select'](g.event(), { id: 'missing' }));
});
test('a throwing callback after the owner window is gone does not escape the picker close', async () => {
  const f = fixture();
  await f.run(f.request(), () => { throw new TypeError('Render frame was disposed'); });
  assert.doesNotThrow(() => f.picker.close());
});
test('the macOS system picker gets system audio when it was requested and a fresh source id every time', async () => {
  let enumerated = 0; const results = [];
  const f = fixture(async () => { enumerated++; return []; }, true);
  await f.run(f.request({ audioRequested: true }), value => results.push(value));
  await f.run(f.request(), value => results.push(value));
  await f.run(f.request({ securityOrigin: 'https://evil.test', audioRequested: true }), value => results.push(value));
  assert.deepEqual(results, [{ video: { id: 'window:-4:-1', name: '' }, audio: 'loopback' }, { video: { id: 'window:-4:-2', name: '' } }, null]);
  assert.equal(enumerated, 0);
});
test('the system picker id is checked against this Electron version only', () => {
  // Обновляете Electron — сверьте kMacOsNativePickerId в его lib/browser/api/session.ts с MAC_SYSTEM_PICKER.
  assert.equal(require('../package.json').devDependencies.electron, '45.2.1');
});
