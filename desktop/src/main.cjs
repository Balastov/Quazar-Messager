const { app, BrowserWindow, Menu, Tray, nativeImage, ipcMain, protocol, session, net, shell, dialog, Notification, desktopCapturer, powerMonitor, screen, globalShortcut } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { ALLOWED_PERMISSIONS, framePermission, APP_URL, SERVER_ORIGIN, isAppUrl, trustedMainFrame, externalUrl, allowedNotification, authUrl, authReturn, isUpdateLaunch, openLinkTarget } = require('./policy.cjs');
const { createProtocolHandler } = require('./protocol.cjs');
const { installCapture } = require('./capture.cjs');
const { Updates } = require('./updates.cjs');
const { Startup } = require('./startup.cjs');
const { applyBadge } = require('./badge.cjs');
const { waitForMainWindow } = require('./startup-window.cjs');
const { DesktopLauncher } = require('./launch.cjs');
const { Overlay, displayList } = require('./overlay.cjs');
const { ScreenWindow, isScreenWindow } = require('./screen-window.cjs');
const { Games } = require('./games.cjs');
const { WindowState } = require('./window-state.cjs');
const { HealthLog, MemoryWatch, PageRecovery } = require('./health.cjs');

protocol.registerSchemesAsPrivileged([{ scheme: 'quazar-app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
app.setName('Quazar');
// Путь не содержит версии: обновление не меняет профиль, токены и ключи IndexedDB.
const profile = path.join(app.getPath('appData'), 'Quazar');
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
if (process.platform === 'win32') app.setAppUserModelId('ru.quazar.messenger');
let window = null, tray = null, quitting = false, busy = false, updates = null;
let startupWindow = null, startup = null, starting = true, opening = false;
let pendingAuth = null, pendingLink = null, rendererReady = false;
let launcher = null, pendingLaunch = false, overlay = null, games = null, windowState = null, screenWindow = null;
const health = new HealthLog({ dir: path.join(profile, 'logs'), fs });
const notifications = new Map();
const mainSender = event => !!window && !window.isDestroyed() && trustedMainFrame(event, window.webContents);
const show = () => { const target = starting ? startupWindow : window; if (target && !target.isDestroyed()) { if (target.isMinimized()) target.restore(); target.show(); target.focus(); } };
const send = (channel, value) => { if (window && !window.isDestroyed()) window.webContents.send(channel, value); };
const openExternal = value => { const url = externalUrl(value); return url ? shell.openExternal(url) : Promise.resolve(); };

async function quit() {
  if (busy) {
    const answer = await dialog.showMessageBox(window, { type: 'question', message: 'Завершить Quazar и прервать разговор?', buttons: ['Остаться', 'Завершить'], defaultId: 0, cancelId: 0 });
    if (answer.response !== 1) return;
  }
  quitting = true; app.quit();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  const receiveAuth = value => {
    const fragment = authReturn(value);
    if (!fragment) return;
    if (rendererReady) send('desktop:auth-returned', fragment); else pendingAuth = fragment;
    show();
  };
  const receiveLink = value => {
    const to = openLinkTarget(value);
    if (to) {
      if (rendererReady) send('desktop:open-link', to); else pendingLink = to;
      show(); return;
    }
    if (isUpdateLaunch(value)) {
      if (launcher) void launcher.run(); else pendingLaunch = true;
      show(); return;
    }
    receiveAuth(value);
  };
  app.on('open-url', (event, url) => { event.preventDefault(); receiveLink(url); });
  app.on('second-instance', (_event, argv) => { const link = argv.find(value => value.startsWith('quazar-desktop:')); if (link) receiveLink(link); show(); });
  const initialLink = process.argv.find(value => value.startsWith('quazar-desktop:'));
  if (initialLink) receiveLink(initialLink);
  app.on('activate', show);
  app.on('window-all-closed', () => {});
  app.on('before-quit', event => {
    if (!quitting && busy) { event.preventDefault(); void quit(); return; }
    quitting = true;
  });
  app.whenReady().then(async () => {
    if (app.isPackaged) app.setAsDefaultProtocolClient('quazar-desktop');
    health.write('start', { version: app.getVersion(), electron: process.versions.electron, platform: process.platform, arch: process.arch });
    app.on('child-process-gone', (_event, details) => health.write('process-gone', { type: details.type, reason: details.reason, code: details.exitCode }));
    const root = path.join(app.getAppPath(), 'renderer');
    const ses = session.fromPartition('persist:quazar-v1');
    ses.protocol.handle('quazar-app', createProtocolHandler(root, (url, options) => net.fetch(url, options)));
    ses.setPermissionCheckHandler((contents, permission, origin) => contents === window?.webContents && isAppUrl(origin) && ALLOWED_PERMISSIONS.has(permission));
    ses.setPermissionRequestHandler((contents, permission, callback, details) => callback(contents === window?.webContents
      && (isAppUrl(details.requestingUrl) && ALLOWED_PERMISSIONS.has(permission) || framePermission(permission, details))));
    // Размер и положение окна — как в прошлый раз (если тот экран ещё подключён).
    windowState = new WindowState({ file: path.join(app.getPath('userData'), 'window-state.json'), fs });
    windowState.load();
    window = new BrowserWindow({ ...windowState.options(screen.getAllDisplays().map(display => display.workArea)), minWidth: 380, minHeight: 560, show: false, backgroundColor: '#07060f', title: 'Quazar',
      icon: path.join(root, 'icons/icon-512.png'), autoHideMenuBar: true,
      webPreferences: { partition: 'persist:quazar-v1', preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true,
        nodeIntegration: false, webSecurity: true, backgroundThrottling: false,
        additionalArguments: [`--quazar-version=${app.getVersion()}`, `--quazar-server=${SERVER_ORIGIN}`] } });
    windowState.track(window);
    window.on('close', event => { if (!quitting && tray && !tray.isDestroyed()) { event.preventDefault(); window.hide(); } });
    window.on('closed', () => { window = null; if (!quitting) { quitting = true; app.quit(); } });
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) rendererReady = false; });
    window.webContents.on('did-finish-load', () => {
      rendererReady = true;
      if (pendingAuth) { send('desktop:auth-returned', pendingAuth); pendingAuth = null; }
      if (pendingLink) { send('desktop:open-link', pendingLink); pendingLink = null; }
    });
    window.webContents.on('will-navigate', (event, url) => {
      if (isAppUrl(url) && !new URL(url).pathname.startsWith('/api/')) return;
      event.preventDefault(); void openExternal(isAppUrl(url) ? SERVER_ORIGIN + new URL(url).pathname + new URL(url).search : url);
    });
    window.webContents.on('will-attach-webview', event => event.preventDefault());
    // Показ экрана в отдельном окне; всё остальное, что просит открыть страница, — ссылки для браузера.
    screenWindow = new ScreenWindow({ screen, fs, file: path.join(app.getPath('userData'), 'screen-window-state.json'), getMain: () => window,
      icon: path.join(root, 'icons/icon-512.png'), onState: state => send('desktop:screen-window-state', state), onFocus: () => overlay?.refresh() });
    window.webContents.setWindowOpenHandler(details => {
      if (isScreenWindow(details)) return screenWindow.open ? { action: 'deny' } : { action: 'allow', overrideBrowserWindowOptions: screenWindow.options() };
      void openExternal(details.url); return { action: 'deny' };
    });
    window.webContents.on('did-create-window', (child, details) => { if (isScreenWindow(details)) screenWindow.attach(child); else child.destroy(); });
    // Процесс страницы упал (например, кончилась память): без перезагрузки окно осталось бы чёрным до перезапуска.
    const recovery = new PageRecovery({ log: health,
      reload: () => setImmediate(() => {
        if (quitting || !window || window.isDestroyed()) return;
        window.loadURL(APP_URL + '/').catch(error => health.write('page-load-failed', { code: error?.code }));
      }),
      giveUp: () => { void dialog.showMessageBox({ type: 'error', message: 'Quazar несколько раз подряд не смог показать страницу.',
        detail: 'Перезапустите приложение. Если это повторится, пришлите журнал: «Quazar» → «Показать журнал сбоев» в меню или у значка в трее.',
        buttons: ['Перезапустить', 'Закрыть Quazar'], defaultId: 0, cancelId: 1 }).then(answer => {
        if (answer.response === 0) app.relaunch();
        quitting = true; app.quit();
      }); } });
    window.webContents.on('render-process-gone', (_event, details) => {
      busy = false; rendererReady = false; screenWindow.destroy(); overlay?.place(false); overlay?.update(null);
      // При запуске о неудаче скажет окно запуска, при выходе поднимать нечего.
      if (starting || quitting) health.write('page-gone', { reason: details.reason, code: details.exitCode }); else recovery.gone(details);
    });
    window.on('unresponsive', () => health.write('page-frozen'));
    window.on('responsive', () => health.write('page-unfrozen'));
    const memory = new MemoryWatch({ log: health, metrics: () => app.getAppMetrics(), system: () => process.getSystemMemoryInfo(),
      probe: async () => {
        if (!rendererReady || !window || window.isDestroyed()) return {};
        const [heap, nodes] = await window.webContents.executeJavaScript('[performance.memory?.usedJSHeapSize ?? 0, document.getElementsByTagName("*").length]');
        return { heap: Math.round(heap / 1048576), nodes, busy, visible: window.isVisible() };
      } });
    memory.start();
    // Оверлей поверх окон: пока я в комнате, а окно Quazar не впереди.
    overlay = new Overlay({ BrowserWindow, screen, globalShortcut, getMain: () => window, getScreenWindow: () => screenWindow?.window, onHotkey: action => send('desktop:hotkey', action),
      onKeys: taken => send('desktop:overlay-keys', taken), onAction: value => send('desktop:overlay-action', value),
      onMoved: position => send('desktop:overlay-moved', position), onPlacing: on => send('desktop:overlay-placing', on),
      onOpen: () => { if (process.platform === 'darwin') app.focus({ steal: true }); show(); } });
    for (const name of ['focus', 'blur', 'show', 'hide', 'minimize', 'restore']) window.on(name, () => overlay?.refresh());
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) { screenWindow.destroy(); overlay?.place(false); overlay?.update(null); } });
    app.on('will-quit', () => { memory.stop(); overlay?.dispose(); games?.stop(); });
    installCapture({ session: ses, BrowserWindow, desktopCapturer, ipcMain, getWindow: () => window });

    const { autoUpdater } = require('electron-updater');
    updates = new Updates({ updater: autoUpdater, platform: process.platform, arch: process.arch, version: app.getVersion(), packaged: app.isPackaged,
      isBusy: () => busy, openExternal, quitAndInstall: () => { autoUpdater.quitAndInstall(false, true); } });
    // Установщик не тихий: на Windows его окно «Установка…» видно, пока старая версия меняется на новую, — иначе
    // кажется, что Quazar закрылся насовсем. Приложение он запускает сам (--force-run).
    // BaseUpdater сообщает об успешном старте установки до app.quit(); ошибки не переводят окно в режим выхода.
    require('electron').autoUpdater.on('before-quit-for-update', () => { quitting = true; });
    updates.on('state', state => send('desktop:update', state));
    launcher = new DesktopLauncher({ updates, show, isStarting: () => starting,
      onState: state => send('desktop:update', state),
      onBlocked: reason => { if (window && !window.isDestroyed() && !quitting) return dialog.showMessageBox(window, { type: 'info', message: reason, buttons: ['OK'] }); } });
    if (pendingLaunch) { pendingLaunch = false; void launcher.run(); }
    const checkWithFeedback = async () => {
      show();
      if (starting) { if (startup) await startup.start(); return; }
      const state = await updates.check();
      send('desktop:update', { ...state, requested: true });
      if (['error', 'up-to-date', 'disabled'].includes(state.status)) {
        await dialog.showMessageBox(window, { type: 'info', message: state.status === 'up-to-date' ? 'Установлена актуальная версия Quazar.'
          : state.status === 'disabled' ? 'Проверка обновлений доступна в установленном приложении.' : state.message, buttons: ['OK'] });
      }
    };
    const guarded = handler => (event, ...args) => { if (!mainSender(event)) throw new Error('Forbidden'); return handler(...args); };
    ipcMain.handle('desktop:update-state', guarded(() => updates.state));
    ipcMain.handle('desktop:update-check', guarded(() => updates.check()));
    ipcMain.handle('desktop:update-install', guarded(() => updates.install()));
    ipcMain.handle('desktop:auth-open', guarded(value => { const url = authUrl(value); if (!url) throw new Error('Invalid auth URL'); return shell.openExternal(url); }));
    ipcMain.handle('desktop:auth-return', guarded(() => { const fragment = pendingAuth; pendingAuth = null; return fragment; }));
    ipcMain.handle('desktop:take-link', guarded(() => { const to = pendingLink; pendingLink = null; return to; }));
    ipcMain.on('desktop:overlay', (event, value) => { if (mainSender(event)) overlay?.update(value); });
    ipcMain.on('desktop:screen-window', (event, action) => { if (mainSender(event)) screenWindow?.command(action); });
    ipcMain.on('desktop:badge', (event, value) => { if (mainSender(event)) applyBadge({ app, window, nativeImage }, value); });
    ipcMain.handle('desktop:displays', guarded(() => displayList(screen)));
    ipcMain.on('desktop:overlay-place', (event, on) => { if (mainSender(event)) overlay?.place(on === true); });
    // Во что играю (с 2.23.0): страница включает определение и получает только название игры.
    games = new Games({ onChange: value => send('desktop:game', value) });
    ipcMain.on('desktop:games', (event, value) => { if (mainSender(event)) games.configure(value); });
    ipcMain.handle('desktop:programs', guarded(() => games.programs()));
    // Из страницы оверлея — только «курсор над кнопкой» и нажатая кнопка.
    ipcMain.on('overlay:hover', (event, on) => { if (overlay?.fromOverlay(event)) overlay.hover(on === true); });
    ipcMain.on('overlay:action', (event, value) => { if (overlay?.fromOverlay(event)) overlay.action(value?.toast, value?.action); });
    ipcMain.on('desktop:busy', (event, value) => { if (mainSender(event)) busy = value === true; });
    ipcMain.on('desktop:clear-notifications', event => { if (mainSender(event)) { for (const note of notifications.values()) note.close(); notifications.clear(); } });
    ipcMain.on('desktop:close-notification', (event, tag) => { if (mainSender(event) && typeof tag === 'string') notifications.get(tag)?.close(); });
    ipcMain.handle('desktop:notification', guarded(value => {
      const options = allowedNotification(value);
      if (!options || !Notification.isSupported()) return false;
      const key = options.tag || String(Date.now());
      notifications.get(key)?.close();
      const note = new Notification({ title: options.title, body: options.body, silent: options.silent, icon: path.join(root, 'icons/icon-192.png') });
      note.on('click', () => { show(); send('desktop:navigate', options.data); });
      note.on('close', () => { if (notifications.get(key) === note) notifications.delete(key); });
      notifications.set(key, note);
      if (notifications.size > 100) { const first = notifications.keys().next().value; notifications.get(first)?.close(); notifications.delete(first); }
      note.show(); return true;
    }));
    const showLog = () => { health.write('log-opened'); shell.showItemInFolder(health.file); };
    const menu = Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ label: 'Quazar', submenu: [{ label: 'Открыть Quazar', click: show }, { label: 'Проверить обновления', click: checkWithFeedback }, { label: 'Показать журнал сбоев', click: showLog }, { type: 'separator' }, { label: 'Завершить Quazar', accelerator: 'Cmd+Q', click: quit }] }] : []),
      { label: 'Правка', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: 'Вид', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }, ...(!app.isPackaged ? [{ role: 'toggleDevTools' }] : [])] },
      ...(process.platform !== 'darwin' ? [{ label: 'Quazar', submenu: [{ label: 'Проверить обновления', click: checkWithFeedback }, { label: 'Показать журнал сбоев', click: showLog }, { label: 'Завершить Quazar', accelerator: 'Control+Q', click: quit }] }] : []),
    ]);
    Menu.setApplicationMenu(menu);
    try {
      tray = new Tray(nativeImage.createFromPath(path.join(root, 'icons/icon-48.png')).resize({ width: process.platform === 'darwin' ? 18 : 24, height: process.platform === 'darwin' ? 18 : 24 }));
      tray.setToolTip('Quazar');
      tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Открыть Quazar', click: show }, { label: 'Проверить обновления', click: checkWithFeedback }, { label: 'Показать журнал сбоев', click: showLog }, { type: 'separator' }, { label: 'Завершить Quazar', click: quit }]));
      tray.on('double-click', show);
      if (process.platform === 'darwin') tray.on('click', show);
    } catch { tray = null; }
    powerMonitor.on('resume', () => { if (starting) { if (startup) void startup.start(); } else { send('desktop:navigate', { kind: 'resume' }); void updates.check(); } });
    startup = new Startup(updates);
    const splashFile = path.join(__dirname, 'startup.html');
    const startupSender = event => !!startupWindow && trustedMainFrame(event, startupWindow.webContents, url => url === pathToFileURL(splashFile).href);
    const guardStartup = fn => (event, ...args) => { if (!startupSender(event)) throw new Error('Forbidden'); return fn(...args); };
    ipcMain.handle('startup:state', guardStartup(() => startup.state));
    ipcMain.handle('startup:retry', guardStartup(() => startup.start()));
    ipcMain.handle('startup:continue', guardStartup(() => startup.continueWithoutCheck()));
    ipcMain.on('startup:quit', event => { if (startupSender(event)) void quit(); });
    startupWindow = new BrowserWindow({ width: 480, height: 540, frame: false, resizable: false, maximizable: false, fullscreenable: false, show: false, autoHideMenuBar: true, title: 'Quazar — запуск', backgroundColor: '#090811',
      webPreferences: { preload: path.join(__dirname, 'startup-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    startupWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    startupWindow.webContents.on('will-navigate', event => event.preventDefault());
    startupWindow.on('closed', () => { startupWindow = null; if (starting && !quitting) void quit(); });
    startup.on('state', state => {
      if (startupWindow && !startupWindow.isDestroyed()) startupWindow.webContents.send('startup:state-changed', state);
      if (state.phase !== 'ready' || !starting || opening) return;
      opening = true; startup.dispose();
      void waitForMainWindow(window, APP_URL + '/').then(ready => {
        if (!ready || quitting) return;
        starting = false;
        if (windowState?.maximized && !window.isMaximized()) window.maximize();
        show(); startupWindow?.close();
        void launcher.ready();
        const interval = setInterval(() => void updates.check(), 30 * 60_000); interval.unref();
      }).catch(error => { if (!quitting) { dialog.showErrorBox('Не удалось открыть Quazar', error.message); void quit(); } });
    });
    await startupWindow.loadFile(splashFile); show();
    await startup.start();
  }).catch(error => { dialog.showErrorBox('Quazar не запустился', String(error.message).slice(0, 500)); quitting = true; app.quit(); });
}
