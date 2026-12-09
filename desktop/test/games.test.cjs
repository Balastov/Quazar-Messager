const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Games, regValue, vdfValue, vdfPaths, parseTasklist, steamFolderGame, sanitizeList, parseWindowsPrograms, parseMacPrograms, parsePs } = require('../src/games.cjs');

const REG = `
HKEY_CURRENT_USER\\Software\\Valve\\Steam
    SteamExe    REG_SZ    c:/program files (x86)/steam/steam.exe
    SteamPath    REG_SZ    c:/program files (x86)/steam
    RunningAppID    REG_DWORD    0x23a
`;
const TASKS = '"System Idle Process","0","Services","0","8 K"\r\n"dota2.exe","4242","Console","1","1 200 000 K"\r\n';
const KNOWN = [{ name: 'Counter-Strike 2', exe: ['cs2.exe'] }, { name: 'Dota 2', exe: ['dota2.exe', 'dota2'] }];

function windows({ reg = REG, appName = '', files = {}, tasks = TASKS } = {}) {
  const calls = [];
  const exec = async (file, args) => {
    calls.push([file, ...args].join(' '));
    if (file === 'tasklist') return tasks;
    if (file === 'reg' && args.includes('/v')) return appName ? `\n    Name    REG_SZ    ${appName}\n` : '';
    if (file === 'reg') return reg;
    return '';
  };
  const readFile = async file => files[file.replace(/\\/g, '/').toLowerCase()] ?? '';
  return { calls, games: new Games({ platform: 'win32', exec, readFile, now: () => Date.parse('2026-12-09T18:00:00Z') }) };
}

test('разбор вывода reg query и файлов Steam', () => {
  assert.equal(regValue(REG, 'RunningAppID'), '570');
  assert.equal(regValue(REG, 'SteamPath'), 'c:/program files (x86)/steam');
  assert.equal(regValue(REG, 'Missing'), '');
  assert.equal(vdfValue('"AppState"\n{\n\t"appid"\t\t"570"\n\t"name"\t\t"Dota 2"\n}', 'name'), 'Dota 2');
  assert.deepEqual(vdfPaths('"0" { "path" "C:\\\\Program Files (x86)\\\\Steam" } "1" { "path" "D:\\\\SteamLibrary" }'),
    ['C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary']);
  assert.deepEqual(parseTasklist(TASKS).map(p => p.name), ['System Idle Process', 'dota2.exe']);
});

test('Windows: игра из Steam — название из реестра', async () => {
  const { games } = windows({ appName: 'Dota 2', tasks: '' });
  assert.equal(await games.detect(), 'Dota 2');
});

test('Windows: нет названия в реестре — берём из appmanifest во второй библиотеке Steam', async () => {
  const files = {
    'c:/program files (x86)/steam/steamapps/libraryfolders.vdf': '"libraryfolders" { "1" { "path" "D:\\\\SteamLibrary" } }',
    'd:/steamlibrary/steamapps/appmanifest_570.acf': '"AppState" { "appid" "570" "name" "Dota 2" }',
  };
  const { games } = windows({ files, tasks: '' });
  assert.equal(await games.detect(), 'Dota 2');
});

test('Wallpaper Engine и нулевой номер — не игра; тогда — по списку известных', async () => {
  const idle = windows({ reg: REG.replace('0x23a', '0x0') });
  idle.games.known = sanitizeList(KNOWN, 100);
  assert.equal(await idle.games.detect(), 'Dota 2');
  const wallpaper = windows({ reg: REG.replace('0x23a', '0x694c0'), tasks: '"explorer.exe","1"' });
  wallpaper.games.known = sanitizeList(KNOWN, 100);
  assert.equal(await wallpaper.games.detect(), '');
});

test('свои игры важнее остального', async () => {
  const { games } = windows({ appName: 'Dota 2', tasks: '"MyIndie.EXE","7"' });
  games.custom = sanitizeList([{ name: 'Моя инди', exe: 'myindie.exe' }], 50);
  assert.equal(await games.detect(), 'Моя инди');
});

test('macOS: папка steamapps/common в пути программы и registry.vdf', async () => {
  const ps = '/Users/a/Library/Application Support/Steam/steamapps/common/Hades/Hades.app/Contents/MacOS/Hades\n/usr/sbin/cfprefsd\n';
  assert.equal(steamFolderGame(parsePs(ps)), 'Hades');
  const home = '/Users/a';
  const steam = path.join(home, 'Library', 'Application Support', 'Steam');
  const files = {
    [path.join(steam, 'registry.vdf')]: '"Registry" { "HKCU" { "Software" { "Valve" { "Steam" { "RunningAppID" "1145360" } } } } }',
    [path.join(steam, 'steamapps', 'appmanifest_1145360.acf')]: '"AppState" { "name" "Hades" }',
  };
  const games = new Games({ platform: 'darwin', home, exec: async () => '', readFile: async f => files[f] ?? '' });
  assert.equal(await games.detect(), 'Hades');
});

test('смена игры — событие с временем начала; та же игра — без события; выключили — null', async () => {
  const events = [];
  const { games } = windows({ appName: 'Dota 2' });
  games.onChange = value => events.push(value);
  games.enabled = true;
  await games.tick();
  await games.tick();
  games.stop();
  assert.deepEqual(events, [{ name: 'Dota 2', since: '2026-12-09T18:00:00.000Z' }, null]);
});

test('после перезагрузки страницы настройка снова присылает текущую игру', async () => {
  const events = [];
  const { games } = windows({ appName: 'Dota 2' });
  games.onChange = value => events.push(value);
  games.configure({ enabled: true });
  await new Promise(resolve => setImmediate(resolve));
  await games.tick();
  games.configure({ enabled: true });
  games.stop();
  assert.deepEqual(events.map(e => e && e.name), ['Dota 2', 'Dota 2', null]);
});

test('недоверенные списки со страницы чистятся', () => {
  assert.deepEqual(sanitizeList([{ name: '  Dota   2 ', exe: ['DOTA2.exe'] }, { name: '', exe: ['x.exe'] }, { name: 'X' }, null, 'junk'], 10),
    [{ name: 'Dota 2', exe: ['dota2.exe'] }]);
  assert.deepEqual(sanitizeList('nope', 10), []);
  assert.equal(sanitizeList([{ name: 'a'.repeat(500), exe: 'a.exe' }], 10)[0].name.length, 100);
});

test('«Добавить игру»: программы с окнами без повторов, без служебных на macOS', () => {
  assert.deepEqual(parseWindowsPrograms('dota2\tDota 2\r\nchrome\tGoogle\r\nchrome\tДругая вкладка\r\n\r\n'),
    [{ exe: 'dota2.exe', title: 'Dota 2' }, { exe: 'chrome.exe', title: 'Google' }]);
  const ps = parsePs([
    '/Applications/Hades.app/Contents/MacOS/Hades',
    '/System/Library/CoreServices/Dock.app/Contents/MacOS/Dock',
    '/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper',
  ].join('\n'));
  assert.deepEqual(parseMacPrograms(ps), [{ exe: 'Hades', title: 'Hades' }]);
});
