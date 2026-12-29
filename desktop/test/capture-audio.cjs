// Windows на CI: настоящий показ экрана со звуком через наше окно выбора. Запуск: npx electron test/capture-audio.cjs
const { app, BrowserWindow, desktopCapturer, ipcMain, protocol, session } = require('electron');
const assert = require('node:assert/strict');
const { installCapture } = require('../src/capture.cjs');
const { APP_URL } = require('../src/policy.cjs');

protocol.registerSchemesAsPrivileged([{ scheme: 'quazar-app', privileges: { standard: true, secure: true } }]);
app.on('window-all-closed', () => {});
const timeout = setTimeout(() => { console.error('Capture check timed out'); app.exit(1); }, 60_000);

/** Нажать первый источник в нашем окне выбора, не трогая галочку звука. */
async function pickFirst(picker) {
  return picker.webContents.executeJavaScript(`(async () => {
    for (let i = 0; i < 200 && !document.querySelector('#sources button'); i++) await new Promise(done => setTimeout(done, 50));
    const audio = document.getElementById('audio').checked;
    setTimeout(() => document.querySelector('#sources button').click(), 50);
    return audio;
  })()`);
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('capture-check');
  ses.protocol.handle('quazar-app', () => new Response('<!doctype html><title>check</title>', { headers: { 'content-type': 'text/html' } }));
  ses.setPermissionCheckHandler(() => true);
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(true));
  const win = new BrowserWindow({ width: 400, height: 300, webPreferences: { session: ses, sandbox: true, contextIsolation: true } });
  installCapture({ session: ses, BrowserWindow, desktopCapturer, ipcMain, getWindow: () => win, systemPicker: false });
  await win.loadURL(APP_URL + '/');
  const picked = new Promise(resolve => app.once('browser-window-created', (_event, picker) =>
    picker.webContents.once('did-finish-load', () => resolve(pickFirst(picker)))));
  // Те же ограничения, что в web/src/calls/screenCapture.ts.
  const result = await win.webContents.executeJavaScript(`(async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, systemAudio: 'include', windowAudio: 'window',
        audio: { restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 } });
      await new Promise(done => setTimeout(done, 3000));
      return stream.getTracks().map(track => ({ kind: track.kind, state: track.readyState, muted: track.muted, settings: track.getSettings() }));
    } catch (error) { return { error: error.name + ': ' + error.message }; }
  })()`, true);
  console.log(JSON.stringify(result));
  assert.equal(await picked, true, 'галочка звука должна стоять сразу');
  assert.ok(Array.isArray(result), result.error);
  assert.deepEqual(result.map(track => track.kind + ' ' + track.state).sort(), ['audio live', 'video live']);
  clearTimeout(timeout);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
