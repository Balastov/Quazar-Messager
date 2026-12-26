// Интеграционный тест Electron на CI: временный профиль, скрытое окно, API без реальных пользователей.
const { app, BrowserWindow, session, protocol, ipcMain, net, screen, globalShortcut } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { APP_URL, SERVER_ORIGIN, trustedMainFrame } = require('../src/policy.cjs');
const { createProtocolHandler } = require('../src/protocol.cjs');
const { waitForMainWindow } = require('../src/startup-window.cjs');
const { Overlay } = require('../src/overlay.cjs');
const { ScreenWindow, isScreenWindow } = require('../src/screen-window.cjs');
const version = require('../package.json').version;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'quazar-smoke-'));
app.setPath('userData', profile);
app.on('window-all-closed', () => {});
protocol.registerSchemesAsPrivileged([{ scheme: 'quazar-app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
const timeout = setTimeout(() => { console.error('Desktop smoke timed out'); app.exit(1); }, 40_000);
app.whenReady().then(async () => {
  const startupState = { phase: 'checking', currentVersion: version, canContinue: false };
  const splashFile = path.resolve(__dirname, '../src/startup.html');
  ipcMain.handle('startup:state', event => {
    const allowed = trustedMainFrame(event, splash.webContents, url => url === pathToFileURL(splashFile).href);
    assert.ok(allowed, JSON.stringify({ sender: event.sender === splash.webContents, frame: event.senderFrame === event.sender.mainFrame,
      url: event.senderFrame?.url, expected: pathToFileURL(splashFile).href }));
    return startupState;
  });
  const splash = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: path.resolve(__dirname, '../src/startup-preload.cjs') } });
  await splash.loadFile(splashFile);
  assert.equal(await splash.webContents.executeJavaScript("typeof window.quazarStartup.state"), 'function');
  assert.equal((await splash.webContents.executeJavaScript('window.quazarStartup.state()')).currentVersion, version);
  splash.webContents.send('startup:state-changed', { phase: 'error', currentVersion: version, version: '9.0.0', canContinue: false, message: 'Known update failed' });
  const blocked = await splash.webContents.executeJavaScript("new Promise(resolve => setTimeout(() => resolve(document.getElementById('continue').hidden), 100))");
  assert.equal(blocked, true);
  splash.webContents.send('startup:state-changed', { phase: 'error', currentVersion: version, canContinue: true, message: 'Offline' });
  const offline = await splash.webContents.executeJavaScript("new Promise(resolve => setTimeout(() => resolve(document.getElementById('continue').hidden), 100))");
  assert.equal(offline, false); splash.destroy();
  // Реальный сетевой транспорт Electron, но только локальный API с одноразовыми тестовыми данными.
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(request.url === '/api/_smoke' ? {
      body, authorization: request.headers.authorization,
    } : { yandex: false, phone_verification: true }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const backend = `http://127.0.0.1:${server.address().port}`;
  const ses = session.fromPartition('persist:smoke');
  let requests = 0;
  ses.protocol.handle('quazar-app', createProtocolHandler(path.resolve(__dirname, '../renderer'), async (url, options) => {
    assert.ok(url.startsWith(SERVER_ORIGIN + '/api/'));
    requests++;
    return net.fetch(backend + new URL(url).pathname, options);
  }));
  ipcMain.handle('desktop:update-state', event => { assert.ok(trustedMainFrame(event, win.webContents)); return { status: 'disabled', currentVersion: version, manual: false }; });
  ipcMain.handle('desktop:auth-return', () => null);
  const win = new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
    preload: path.resolve(__dirname, '../src/preload.cjs'), additionalArguments: ['--quazar-version=' + version, '--quazar-server=' + SERVER_ORIGIN] } });
  assert.equal(await waitForMainWindow(win, APP_URL + '/auth'), true);
  assert.equal((await win.webContents.executeJavaScript('window.quazarDesktop.updateState()')).status, 'disabled');
  const state = await win.webContents.executeJavaScript(`(async () => {
    for (let i = 0; i < 100 && !document.body.textContent.includes('Создать аккаунт'); i++) await new Promise(resolve => setTimeout(resolve, 50));
    const response = await fetch('/api/auth/providers');
    const posted = await fetch('/api/_smoke', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer smoke-only' }, body: JSON.stringify({ text: 'Привет' }) });
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('quazar-smoke', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('keys');
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('keys', 'readwrite');
      transaction.objectStore('keys').put(key, 'identity');
      transaction.oncomplete = resolve; transaction.onerror = () => reject(transaction.error);
    });
    db.close();
    localStorage.setItem('quazar-smoke-profile', 'retained');
    return { title: document.body.textContent, secure: window.isSecureContext, crypto: !!crypto.subtle,
      storage: typeof indexedDB, bridge: typeof window.quazarDesktop?.updateState,
      node: typeof window.require, api: await response.json(), posted: await posted.json() };
  })()`);
  assert.match(state.title, /Создать аккаунт/);
  assert.doesNotMatch(state.title, /Скачать десктоп версию/);
  assert.equal(state.secure, true);
  assert.equal(state.crypto, true);
  assert.equal(state.storage, 'object');
  assert.equal(state.bridge, 'function');
  assert.equal(state.node, 'undefined');
  assert.equal(state.api.phone_verification, true);
  assert.equal(state.posted.authorization, 'Bearer smoke-only');
  assert.deepEqual(JSON.parse(state.posted.body), { text: 'Привет' });
  assert.ok(requests > 0);
  const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  win.webContents.reload(); await loaded;
  const persisted = await win.webContents.executeJavaScript(`(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('quazar-smoke', 1);
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const key = await new Promise((resolve, reject) => {
      const request = db.transaction('keys').objectStore('keys').get('identity');
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    db.close();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode('retained key'));
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, encrypted);
    return { profile: localStorage.getItem('quazar-smoke-profile'), keyWorks: new TextDecoder().decode(decrypted) === 'retained key', extractable: key.extractable };
  })()`);
  assert.equal(persisted.profile, 'retained');
  assert.equal(persisted.keyWorks, true);
  assert.equal(persisted.extractable, false);
  server.close();
  // Показ экрана в отдельном окне: страница рисует в нём сама, видео идёт, моста и Node там нет, главное окно не трогаем.
  const screenWindow = new ScreenWindow({ screen, fs, file: path.join(profile, 'screen-window.json'), getMain: () => win });
  let child = null;
  win.webContents.setWindowOpenHandler(details => isScreenWindow(details) ? { action: 'allow', overrideBrowserWindowOptions: screenWindow.options() } : { action: 'deny' });
  win.webContents.on('did-create-window', created => { child = created; screenWindow.attach(created); });
  const shown = await win.webContents.executeJavaScript(`(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
    const paint = canvas.getContext('2d'); let n = 0;
    const timer = setInterval(() => { paint.fillStyle = n++ % 2 ? '#0a0' : '#0f0'; paint.fillRect(0, 0, 320, 180); }, 50);
    const view = window.open('about:blank', 'quazar-screen', 'popup');
    const video = view.document.createElement('video'); video.muted = true; video.srcObject = canvas.captureStream(20);
    view.document.body.append(video); await video.play();
    for (let i = 0; i < 60 && !video.videoWidth; i++) await new Promise(resolve => setTimeout(resolve, 50));
    clearInterval(timer);
    return { width: video.videoWidth, origin: view.origin, bridge: typeof view.quazarDesktop, node: typeof view.require, link: window.open('https://example.com/') };
  })()`, true);
  assert.deepEqual(shown, { width: 320, origin: APP_URL, bridge: 'undefined', node: 'undefined', link: null });
  for (let i = 0; i < 60 && !child.isFullScreen(); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(child.isFullScreen(), true);
  assert.equal(win.isFullScreen(), false);
  const gone = new Promise(resolve => child.once('closed', resolve));
  screenWindow.destroy(); await gone;
  assert.equal(screenWindow.open, false);
  // Оверлей: окно ровно по панели в каждом состоянии, ушедшая строка «Запись» не остаётся на экране.
  const overlay = new Overlay({ BrowserWindow, screen, globalShortcut, getMain: () => null, onHotkey: () => {} });
  const base = { globalKeys: false, room: 'Комната', peers: [{ name: 'Анна', micOn: true, isLocal: true }, { name: 'Боб', speaking: true, micOn: false }] };
  const since = new Date().toISOString();
  const knockToast = { id: 'knock:1', kind: 'knock', title: 'Боб Петров стучится', sub: 'в «Переговорную» · Офис',
    actions: [{ id: 'admit', label: 'Впустить', tone: 'primary' }, { id: 'wait', label: 'В зал' }, { id: 'deny', label: 'Отказать', tone: 'danger' }] };
  const callToast = { id: 'call:1', kind: 'call', title: 'Анна звонит', sub: 'Аудиозвонок', actions: [{ id: 'accept', label: 'Принять', tone: 'primary' }, { id: 'reject', label: 'Отклонить', tone: 'danger' }] };
  const infoToast = { id: 'info:1', kind: 'info', title: 'Никто не ответил на стук в «Переговорную». Попробуйте позже — или напишите в чат комнаты.' };
  for (const variant of [{ ...base, recording: { by: 'Боб', since } }, base, { ...base, more: 4 }, { ...base, reconnecting: true },
    { ...base, scale: 1.5, opacity: 40, focus: { phase: 'work', running: true, endsAt: Date.now() + 600_000 } },
    { ...base, focus: { phase: 'break', running: false, remaining: 90 }, recording: { by: 'Боб', since }, peers: [{ name: 'Боб', sharing: true, micOn: true }] }, { ...base, scale: 0.75, more: 2, recording: { by: 'Боб', since } }, { ...base, scale: 1.25 },
    { ...base, toasts: [knockToast, infoToast] }, { ...base, room: null, toasts: [callToast] },
    { ...base, corner: 'bottom-right', scale: 0.75, toasts: [callToast, knockToast, infoToast] }, { ...base, placing: true }, { room: null, placing: true }]) {
    overlay.place(variant.placing === true);
    overlay.update(variant);
    let drawn = null;
    for (let i = 0; i < 60; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      if (!overlay.loaded) continue;
      // Панель на экране — во весь размер окна: ничего не обрезано и нет пустой полосы.
      drawn = await overlay.window.webContents.executeJavaScript(`(() => { const panel = document.getElementById('panel'); const r = document.getElementById('stack').getBoundingClientRect();
        return { height: r.height, width: r.width, inner: innerHeight, innerWidth, scroll: document.documentElement.scrollHeight,
          rec: document.getElementById('rec').getClientRects().length > 0, bg: getComputedStyle(panel).backgroundColor,
          toasts: document.querySelectorAll('.toast').length,
          overflow: [...document.querySelectorAll('.t,.s,button')].filter(e => !e.matches('.info .t')).filter(e => e.scrollHeight > e.clientHeight + 1 || (e.matches('button') && e.scrollWidth > e.clientWidth)).map(e => e.textContent) }; })()`);
      if (Math.abs(drawn.height - drawn.inner) <= 1 && drawn.inner === overlay.window.getBounds().height && drawn.rec === !!variant.recording &&
          drawn.toasts === (variant.toasts?.length ?? 0)) break;
    }
    assert.ok(drawn, 'overlay page did not load');
    const info = JSON.stringify({ variant, drawn });
    assert.equal(drawn.inner, overlay.window.getBounds().height, info);
    assert.ok(Math.abs(drawn.height - drawn.inner) <= 1 && drawn.scroll <= drawn.inner, info);
    assert.ok(Math.abs(drawn.width - drawn.innerWidth) <= 1, info);
    assert.equal(drawn.rec, !!variant.recording, info);
    assert.deepEqual(drawn.overflow, [], info);
    assert.ok(drawn.bg.includes(variant.opacity ? `${variant.opacity / 100})` : '0.78)'), info);
  }
  assert.equal(overlay.window.isVisible(), true);
  overlay.place(false);
  overlay.update(null);
  assert.equal(overlay.window.isVisible(), false);
  overlay.dispose();
  clearTimeout(timeout); win.destroy();
  console.log('DESKTOP_SMOKE_OK: shared renderer, isolated preload, native GET/POST, persistent non-extractable crypto key, overlay sized to its panel');
  app.quit();
}).catch(error => {
  console.error(error);
  console.error('::error title=Desktop runtime check::' + String(error.stack ?? error).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A'));
  clearTimeout(timeout); app.exit(1);
});
