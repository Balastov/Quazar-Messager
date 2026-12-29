// Настоящий показ со звуком через наше окно выбора на CI: весь экран и окно чужой программы. Запуск: npx electron test/capture-audio.cjs
const { app, BrowserWindow, desktopCapturer, ipcMain, protocol, session } = require('electron');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { installCapture } = require('../src/capture.cjs');
const { APP_URL } = require('../src/policy.cjs');

protocol.registerSchemesAsPrivileged([{ scheme: 'quazar-app', privileges: { standard: true, secure: true } }]);
app.on('window-all-closed', () => {});
const timeout = setTimeout(() => { console.error('Capture check timed out'); app.exit(1); }, 60_000);

const windows = process.platform === 'win32';
/** Чужая программа с окном: её и показываем. */
const other = windows ? spawn('notepad.exe') : spawn('open', ['-a', 'TextEdit', '-n']);
/** Звук играет третья программа: свой собственный звук Квазар из показа вырезает. */
function playTone() {
  const rate = 48000, frames = rate * 40, wav = Buffer.alloc(44 + frames * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + frames * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) wav.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 440 / rate) * 9000), 44 + i * 2);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'quazar-tone-')), 'tone.wav');
  fs.writeFileSync(file, wav);
  return windows ? spawn('powershell', ['-NoProfile', '-Command', `(New-Object Media.SoundPlayer '${file}').PlaySync()`]) : spawn('afplay', [file]);
}

/** Нажать в нашем окне выбора источник с таким названием, не трогая галочку звука. */
function pick(picker, pattern) {
  return picker.webContents.executeJavaScript(`(async () => {
    const buttons = () => [...document.querySelectorAll('#sources button')];
    for (let i = 0; i < 200 && !buttons().length; i++) await new Promise(done => setTimeout(done, 50));
    const names = buttons().map(button => button.textContent);
    const target = buttons().find(button => ${pattern}.test(button.textContent));
    const audio = document.getElementById('audio').checked;
    setTimeout(() => target ? target.click() : window.close(), 50);
    return { audio, names, found: target?.textContent ?? null };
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
  const tone = playTone();
  tone.on('error', () => {});
  await new Promise(done => setTimeout(done, 3000));
  const failures = [];
  for (const [what, pattern] of [['весь экран', /^(Entire screen|Screen \d)/i], ['окно программы', /Notepad|TextEdit|Untitled/i]]) {
    const picked = new Promise(resolve => app.once('browser-window-created', (_event, picker) =>
      picker.webContents.once('did-finish-load', () => resolve(pick(picker, pattern)))));
    // Те же ограничения, что в web/src/calls/screenCapture.ts.
    const result = await win.webContents.executeJavaScript(`(async () => {
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, systemAudio: 'include', windowAudio: 'window',
          audio: { restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 } });
        const sound = stream.getAudioTracks()[0];
        let peak = 0;
        if (sound) {
          const context = new AudioContext(), meter = context.createAnalyser(), wave = new Float32Array(2048);
          context.createMediaStreamSource(new MediaStream([sound])).connect(meter);
          for (let i = 0; i < 30; i++) { await new Promise(done => setTimeout(done, 100)); meter.getFloatTimeDomainData(wave); peak = Math.max(peak, ...wave.map(Math.abs)); }
        }
        const tracks = stream.getTracks().map(track => track.kind + ' ' + track.readyState).sort();
        stream.getTracks().forEach(track => track.stop());
        return { tracks, peak };
      } catch (error) { return { error: error.name + ': ' + error.message }; }
    })()`, true);
    const choice = await picked;
    console.log(what, JSON.stringify({ ...choice, ...result }));
    if (!choice.audio) failures.push(what + ': галочка звука не стоит');
    if (result.error || result.tracks.join() !== 'audio live,video live') failures.push(what + ': ' + (result.error ?? result.tracks.join()));
  }
  tone.kill(); other.kill();
  // Громкость только печатаем: у машины сборки может не быть звуковой карты.
  assert.deepEqual(failures, []);
  clearTimeout(timeout);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
