const path = require('node:path');
const APP_URL = 'quazar-app://app';
const SERVER_ORIGIN = 'https://quazar-msg.ru';
const UPDATE_URL = `${SERVER_ORIGIN}/desktop-updates/`;
function updateUrl(platform, arch) { return `${UPDATE_URL}${platform === 'darwin' ? 'mac' : 'win'}-${arch}/`; }
// watch.html — плеер «Совместного просмотра»; чужие сайты открываются только внутри неё, по её собственной CSP.
const CSP = `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' https: data: blob:; media-src 'self' blob:; connect-src 'self' https: wss:; worker-src 'self' blob:; frame-src ${SERVER_ORIGIN}/watch.html; frame-ancestors 'none'; base-uri 'self'; object-src 'none'`;

function isAppUrl(value) {
  try { const u = new URL(value); return u.protocol === 'quazar-app:' && u.hostname === 'app' && !u.port && !u.username && !u.password; }
  catch { return false; }
}
function externalUrl(value) {
  try {
    const u = new URL(value);
    return ['https:', 'http:', 'mailto:', 'tel:'].includes(u.protocol) && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}
function trustedMainFrame(event, contents, allowedUrl = isAppUrl) {
  return !!contents && event.sender === contents && event.senderFrame === contents.mainFrame && allowedUrl(event.senderFrame.url);
}
function requestTarget(rawUrl, root) {
  if (!isAppUrl(rawUrl)) return null;
  const u = new URL(rawUrl);
  let pathname;
  try { pathname = decodeURIComponent(u.pathname); } catch { return null; }
  if (pathname.includes('\0') || pathname.includes('\\')) return null;
  if (pathname.startsWith('/api/') || pathname.startsWith('/media/')) {
    const remote = new URL(u.pathname + u.search, SERVER_ORIGIN);
    if (remote.origin !== SERVER_ORIGIN) return null;
    return { remote: remote.href };
  }
  const filename = path.resolve(root, '.' + pathname);
  if (!filename.startsWith(path.resolve(root) + path.sep) && filename !== path.resolve(root)) return null;
  return { file: path.extname(pathname) ? filename : path.join(root, 'index.html') };
}
function allowedNotification(value) {
  if (!value || typeof value.title !== 'string' || typeof value.body !== 'string') return null;
  const data = value.data ?? {};
  const route = {};
  for (const key of ['kind', 'chatId', 'starId', 'channelId', 'callId', 'messageId', 'threadId', 'door', 'knockId', 'lobbyChannelId', 'action']) {
    if (typeof data[key] === 'string' && data[key].length <= 128) route[key] = data[key];
  }
  return { title: value.title.slice(0, 160), body: value.body.slice(0, 1000),
    tag: typeof value.tag === 'string' ? value.tag.slice(0, 160) : '', silent: value.silent !== false, data: route };
}
function authUrl(value) {
  try {
    const u = new URL(value);
    if (u.username || u.password || u.protocol !== 'https:') return null;
    if (u.origin === SERVER_ORIGIN && /^\/api\/auth\/(yandex|bitrix24)\/start$/.test(u.pathname) && u.searchParams.get('client') === 'desktop' && /^[\w-]{43}$/.test(u.searchParams.get('challenge') ?? '')) return u.href;
    if (u.origin === 'https://oauth.yandex.ru' && u.pathname === '/authorize') return u.href;
    // Привязка и подтверждение через Битрикс24: сразу на портал компании (облачный *.bitrix24.*).
    if (!u.port && /^[a-z0-9-]+\.bitrix24\.[a-z]{2,6}$/.test(u.hostname) && u.pathname === '/oauth/authorize/') return u.href;
    // Вход ключом доступа: WebAuthn работает только на quazar-msg.ru, поэтому — в системном браузере.
    if (u.origin === SERVER_ORIGIN && u.pathname === '/passkey-desktop' && !u.hash && [...u.searchParams.keys()].sort().join() === 'box,challenge'
      && /^[\w-]{43}$/.test(u.searchParams.get('challenge') ?? '') && /^[\w-]{43}$/.test(u.searchParams.get('box') ?? '')) return u.href;
  } catch { /* invalid */ }
  return null;
}
function authReturn(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'quazar-desktop:' || u.hostname !== 'auth' || u.username || u.password || u.port || u.search || u.hash.length > 2048) return null;
    const params = new URLSearchParams(u.hash.slice(1));
    if (u.pathname === '/passkey') {
      // Одноразовый код входа ключом доступа; без секрета приложения он бесполезен.
      const code = params.get('code') ?? '';
      if ([...params.keys()].join() !== 'code' || !/^[\w-]{16,64}$/.test(code)) return null;
      return '#' + new URLSearchParams({ passkey: code }).toString();
    }
    if (u.pathname !== '/yandex' && u.pathname !== '/bitrix24') return null;
    if (![...params.keys()].length || [...params].some(([key, val]) => !['code', 'error', 'linked', 'reauth'].includes(key) || val.length > 256)) return null;
    // Яндекс — как раньше; Битрикс24 помечаем, чтобы страница открыла /auth/bitrix24.
    return (u.pathname === '/bitrix24' ? '#bitrix24&' : '#') + params.toString();
  } catch { return null; }
}
function isUpdateLaunch(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'quazar-desktop:' && u.hostname === 'app' && u.pathname === '/update' &&
      !u.username && !u.password && !u.port && !u.search && !u.hash;
  } catch { return false; }
}
// «Открыть в приложении» на сайте: quazar-desktop://app/open?to=/invite/<код>. Пропускаем только адреса,
// которыми делятся: приглашение в Звезду, гостевая ссылка, подключение устройства, ссылки из уведомлений.
const LINK_PATH = /^\/(?:invite\/[A-Za-z0-9_-]{1,64}\/?|guest\/[A-Za-z0-9_-]{1,64}\/?|connect)?$/;
function openLinkTarget(value) {
  try {
    if (typeof value !== 'string' || value.length > 4096) return null;
    const u = new URL(value);
    if (u.protocol !== 'quazar-desktop:' || u.hostname !== 'app' || u.pathname !== '/open' || u.username || u.password || u.port || u.hash) return null;
    const keys = [...u.searchParams.keys()];
    const to = u.searchParams.get('to');
    if (keys.length !== 1 || keys[0] !== 'to' || !to || !to.startsWith('/') || to.startsWith('//') || to.includes('\\')) return null;
    const target = new URL(to, 'https://link.invalid');
    if (target.origin !== 'https://link.invalid' || !LINK_PATH.test(target.pathname)) return null;
    if (target.pathname === '/' && !target.search) return null;
    return target.pathname + target.search + target.hash;
  } catch { return null; }
}
// Разрешения, которые окно Quazar получает без вопросов (у Electron нет своих окон «Разрешить?»).
// idle-detection — «Точнее определять, что я отошёл» (простой компьютера и блокировка экрана).
const ALLOWED_PERMISSIONS = new Set(['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen', 'display-capture', 'speaker-selection', 'idle-detection']);
// Плеер «Совместного просмотра» — кадр внутри окна: ему можно только развернуться на весь экран.
function framePermission(permission, details) {
  return permission === 'fullscreen' && details?.isMainFrame === false && /^https:\/\//.test(details.requestingUrl ?? '');
}
module.exports = { ALLOWED_PERMISSIONS, framePermission, APP_URL, SERVER_ORIGIN, UPDATE_URL, updateUrl, CSP, isAppUrl, trustedMainFrame, externalUrl, requestTarget, allowedNotification, authUrl, authReturn, isUpdateLaunch, openLinkTarget };
