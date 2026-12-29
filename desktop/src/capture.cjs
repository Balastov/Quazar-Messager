const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { isAppUrl } = require('./policy.cjs');

/**
 * macOS 15+: источник выбирают в системном окне — ему не нужно разрешение «Запись экрана».
 * Тот же номер источника подставляет сам Electron при useSystemPicker (lib/browser/api/session.ts), но без звука:
 * показ с Mac всегда шёл немым. Поэтому отвечаем сами. При обновлении Electron номер сверить.
 */
const MAC_SYSTEM_PICKER = -4;
const hasSystemPicker = () => process.platform === 'darwin' && Number.parseInt(process.getSystemVersion(), 10) >= 15;

function installCapture({ session, BrowserWindow, desktopCapturer, ipcMain, getWindow, systemPicker = hasSystemPicker() }) {
  let systemPick = -1;
  let picker = null;
  let finish = null;
  let sources = [];
  let audioRequested = false;
  let pending = false;
  const pickerFile = path.join(__dirname, 'source-picker.html');
  const trustedPicker = e => !!picker && e.sender === picker.webContents && e.senderFrame === e.sender.mainFrame && e.senderFrame.url === pathToFileURL(pickerFile).href;
  ipcMain.handle('capture:list', e => {
    if (!trustedPicker(e)) throw new Error('Forbidden');
    return { audioRequested, sources: sources.map(source => ({ id: source.id, name: source.name, thumbnail: source.thumbnail.toDataURL() })) };
  });
  ipcMain.on('capture:select', (e, value) => {
    if (!trustedPicker(e) || !finish) return;
    const source = sources.find(item => item.id === value?.id);
    finish(source ? { video: source, ...(audioRequested && value.audio === true ? { audio: 'loopback' } : {}) } : null);
  });
  // Отказ — только callback(null): callback({}) в Electron 45 бросает TypeError
  // («Video was requested, but no video stream was provided») прямо в главном процессе,
  // и при закрытии окна выбора Windows показывает «A JavaScript error occurred».
  session.setDisplayMediaRequestHandler(async (request, callback) => {
    const owner = getWindow();
    if (!owner || request.frame !== owner.webContents.mainFrame || !isAppUrl(request.securityOrigin) || !request.userGesture || pending) { callback(null); return; }
    if (systemPicker) {
      // Номер каждый раз новый, иначе система отдаст прежний источник. Звук — всего компьютера, без самого Квазара.
      callback({ video: { id: `window:${MAC_SYSTEM_PICKER}:${systemPick--}`, name: '' }, ...(request.audioRequested ? { audio: 'loopback' } : {}) });
      return;
    }
    pending = true;
    try {
      sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 240, height: 150 }, fetchWindowIcons: false });
      if (owner.isDestroyed()) { pending = false; callback(null); return; }
      audioRequested = request.audioRequested;
      picker = new BrowserWindow({ width: 720, height: 540, parent: owner, modal: true, title: 'Выберите источник трансляции',
        autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'picker-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
      const timer = setTimeout(() => finish?.(null), 90_000);
      finish = result => {
        if (!finish) return;
        finish = null; pending = false; clearTimeout(timer);
        const current = picker; picker = null; sources = [];
        if (current && !current.isDestroyed()) current.close();
        // Окно Квазара могли закрыть, пока открыт выбор: тогда callback бросает — гасим, а не роняем процесс.
        try { callback(result); } catch {}
      };
      picker.on('closed', () => finish?.(null));
      picker.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      picker.webContents.on('will-navigate', event => event.preventDefault());
      await picker.loadFile(pickerFile);
    } catch { if (finish) finish(null); else { pending = false; callback(null); } }
  });
}
module.exports = { installCapture };
