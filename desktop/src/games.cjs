// Во что играет человек — как в Discord: смотрим запущенные программы раз в 20 секунд.
// Порядок: свои игры (добавленные вручную) → Steam (номер запущенной игры) → папка steamapps/common
// в пути программы (macOS, Linux) → список известных игр с сервера.
// Список программ никуда не уходит: странице отдаём только название найденной игры, а для
// «Добавить игру» — программы с окнами, по запросу пользователя.
const { execFile } = require('node:child_process');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const POLL_MS = 20_000;
const MAX_NAME = 100;
const MAX_KNOWN = 3000;
const MAX_CUSTOM = 50;
// Не игры, хоть и запускаются через Steam.
const NOT_GAMES = new Set(['431960' /* Wallpaper Engine */, '250820' /* SteamVR */, '228980' /* Steamworks Redistributables */]);

const clean = value => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : '');
const exeKey = value => clean(value).toLowerCase();

function defaultExec(file, args) {
  return new Promise(resolve => {
    execFile(file, args, { timeout: 8000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => resolve(error ? '' : String(stdout)));
  });
}

async function defaultRead(file) {
  try { return await fsp.readFile(file, 'utf8'); } catch { return ''; }
}

/** Значение из вывода `reg query` (REG_DWORD — числом в десятичной записи). */
function regValue(text, name) {
  const re = new RegExp(`^\\s+${name}\\s+(REG_\\w+)\\s+(.*?)\\s*$`, 'im');
  const m = re.exec(text || '');
  if (!m) return '';
  if (m[1].toUpperCase() === 'REG_DWORD') return String(parseInt(m[2], 16) || 0);
  return m[2];
}

/** "key"  "value" из файлов Steam (.vdf, .acf); первое совпадение, без учёта регистра ключа. */
function vdfValue(text, key) {
  const m = new RegExp(`"${key}"\\s+"((?:[^"\\\\]|\\\\.)*)"`, 'i').exec(text || '');
  return m ? m[1].replace(/\\\\/g, '\\') : '';
}

/** Все библиотеки Steam из libraryfolders.vdf ("path" ...). */
function vdfPaths(text) {
  const out = [];
  const re = /"path"\s+"((?:[^"\\]|\\.)*)"/gi;
  let m;
  while ((m = re.exec(text || ''))) out.push(m[1].replace(/\\\\/g, '\\'));
  return out;
}

/** `tasklist /fo csv /nh` → имена программ ("dota2.exe"). */
function parseTasklist(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^"([^"]+)"/.exec(line.trim());
    if (m) out.push({ name: m[1], path: '' });
  }
  return out;
}

/** `ps -axo comm=` → полный путь и имя файла программы. */
function parsePs(text) {
  return String(text || '').split('\n').map(line => line.trim()).filter(Boolean)
    .map(full => ({ name: path.posix.basename(full), path: full }));
}

/** «…/steamapps/common/Hades/Hades.app/…» → «Hades». */
function steamFolderGame(processes) {
  for (const p of processes) {
    const m = /[\\/]steamapps[\\/]common[\\/]([^\\/]+)[\\/]/i.exec(p.path || '');
    if (m && !/^steamworks|^steamvr/i.test(m[1])) return clean(m[1]);
  }
  return '';
}

/** Первая игра из списка, чья программа запущена. entries: [{ name, exe: [..] }]. */
function matchList(processes, entries) {
  if (!entries.length) return '';
  const running = new Set(processes.map(p => p.name.toLowerCase()));
  for (const entry of entries) if (entry.exe.some(exe => running.has(exe))) return entry.name;
  return '';
}

/** Недоверенный список со страницы → [{ name, exe: [строчные имена] }]. */
function sanitizeList(value, limit) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value.slice(0, limit)) {
    const name = clean(item?.name);
    const exes = (Array.isArray(item?.exe) ? item.exe : [item?.exe]).map(exeKey).filter(Boolean).slice(0, 10);
    if (name && exes.length) out.push({ name, exe: exes });
  }
  return out;
}

/** Программы с окнами для «Добавить игру»: [{ exe, title }]. */
function parseWindowsPrograms(text) {
  const seen = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const [proc, ...rest] = line.split('\t');
    const exe = clean(proc);
    if (!exe) continue;
    const key = `${exe}.exe`.toLowerCase();
    if (!seen.has(key)) seen.set(key, { exe: `${exe}.exe`, title: clean(rest.join(' ')) || exe });
  }
  return [...seen.values()];
}

function parseMacPrograms(processes) {
  const seen = new Map();
  for (const p of processes) {
    if (!/\.app\/Contents\/MacOS\//.test(p.path) || /^\/(System|usr|Library\/Apple)\//.test(p.path)) continue;
    if (/\/Contents\/(Frameworks|Helpers|PlugIns|Library)\//.test(p.path) || /Helper/.test(p.name)) continue;
    const app = /([^/]+)\.app\/Contents\/MacOS\/[^/]+$/.exec(p.path);
    const key = p.name.toLowerCase();
    if (!seen.has(key)) seen.set(key, { exe: p.name, title: clean(app ? app[1] : p.name) });
  }
  return [...seen.values()];
}

class Games {
  constructor({ platform = process.platform, onChange = () => {}, exec = defaultExec, readFile = defaultRead,
    home = os.homedir(), now = () => Date.now(), pollMs = POLL_MS } = {}) {
    Object.assign(this, { platform, onChange, exec, readFile, home, now, pollMs });
    this.enabled = false; this.known = []; this.custom = [];
    this.current = null; this.timer = null; this.running = false;
  }

  /** Настройки со страницы: { enabled, known, custom }. Включили — проверяем сразу и дальше по таймеру. */
  configure(value) {
    this.enabled = value?.enabled === true;
    this.known = sanitizeList(value?.known, MAX_KNOWN);
    this.custom = sanitizeList(value?.custom, MAX_CUSTOM);
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (!this.enabled) { this.set(''); return; }
    // Страницу могли перезагрузить: текущая игра ей неизвестна.
    if (this.current) this.onChange(this.current);
    this.timer = setInterval(() => { void this.tick(); }, this.pollMs);
    this.timer.unref?.();
    void this.tick();
  }

  stop() { this.configure({ enabled: false }); }

  async tick() {
    if (this.running || !this.enabled) return;
    this.running = true;
    try {
      const name = await this.detect();
      if (this.enabled) this.set(name);
    } catch { /* не смогли — попробуем в следующий раз */ } finally { this.running = false; }
  }

  set(name) {
    if ((this.current?.name ?? '') === name) return;
    this.current = name ? { name, since: new Date(this.now()).toISOString() } : null;
    this.onChange(this.current);
  }

  async processes() {
    if (this.platform === 'win32') return parseTasklist(await this.exec('tasklist', ['/fo', 'csv', '/nh']));
    return parsePs(await this.exec('ps', ['-axo', 'comm=']));
  }

  async detect() {
    const processes = await this.processes();
    return matchList(processes, this.custom) || await this.steamGame() || steamFolderGame(processes)
      || matchList(processes, this.known) || '';
  }

  steamRoot() {
    if (this.platform === 'darwin') return path.join(this.home, 'Library', 'Application Support', 'Steam');
    return path.join(this.home, '.steam', 'steam');
  }

  /** Игра, которую сейчас запустил Steam: номер из реестра (Windows) или registry.vdf. */
  async steamGame() {
    let id = '', root = '';
    if (this.platform === 'win32') {
      const reg = await this.exec('reg', ['query', 'HKCU\\Software\\Valve\\Steam']);
      id = regValue(reg, 'RunningAppID');
      root = regValue(reg, 'SteamPath');
      if (!id || id === '0' || NOT_GAMES.has(id)) return '';
      const name = regValue(await this.exec('reg', ['query', `HKCU\\Software\\Valve\\Steam\\Apps\\${id}`, '/v', 'Name']), 'Name');
      if (clean(name)) return clean(name);
    } else {
      const registry = await this.readFile(this.platform === 'darwin'
        ? path.join(this.steamRoot(), 'registry.vdf') : path.join(this.home, '.steam', 'registry.vdf'));
      id = vdfValue(registry, 'RunningAppID');
      root = this.steamRoot();
      if (!id || id === '0' || NOT_GAMES.has(id)) return '';
    }
    if (!/^\d+$/.test(id) || !root) return '';
    const join = this.platform === 'win32' ? path.win32.join : path.join;
    const libraries = [root, ...vdfPaths(await this.readFile(join(root, 'steamapps', 'libraryfolders.vdf')))];
    for (const library of new Set(libraries)) {
      const name = clean(vdfValue(await this.readFile(join(library, 'steamapps', `appmanifest_${id}.acf`)), 'name'));
      if (name) return name;
    }
    return '';
  }

  /** Программы с окнами — для «Добавить игру». */
  async programs() {
    if (this.platform === 'win32') {
      const script = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process | Where-Object { $_.MainWindowTitle } | '
        + 'ForEach-Object { $_.ProcessName + [char]9 + $_.MainWindowTitle }';
      return parseWindowsPrograms(await this.exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', script]));
    }
    return parseMacPrograms(parsePs(await this.exec('ps', ['-axo', 'comm='])));
  }
}

module.exports = { Games, regValue, vdfValue, vdfPaths, parseTasklist, parsePs, steamFolderGame, matchList, sanitizeList,
  parseWindowsPrograms, parseMacPrograms, POLL_MS };
