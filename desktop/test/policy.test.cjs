const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { ALLOWED_PERMISSIONS, CSP, framePermission, APP_URL, requestTarget, isAppUrl, externalUrl, allowedNotification, authUrl, authReturn, updateUrl, openLinkTarget } = require('../src/policy.cjs');
const { createProtocolHandler } = require('../src/protocol.cjs');

test('navigation and IPC origins cannot be confused with another host or protocol', () => {
  assert.ok(isAppUrl(APP_URL + '/auth'));
  for (const url of ['https://app/', 'quazar-app://app.evil/', 'quazar-app://evil@app/', 'quazar-app://app:42/', 'file:///etc/passwd']) assert.equal(isAppUrl(url), false);
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,test', 'https://user:pass@quazar-msg.ru/']) assert.equal(externalUrl(url), null);
  assert.equal(externalUrl('https://example.com/'), 'https://example.com/');
});
test('local file access is contained and API forwarding has a fixed backend', () => {
  const root = path.resolve('/tmp/renderer');
  assert.equal(requestTarget(APP_URL + '/auth/yandex', root).file, path.join(root, 'index.html'));
  assert.equal(requestTarget(APP_URL + '/api/users/me', root).remote, 'https://quazar-msg.ru/api/users/me');
  for (const suffix of ['/%2f..%2fprivate.txt', '/..%2fprivate.txt', '/%5c..%5cprivate.txt', '/%00file']) assert.equal(requestTarget(APP_URL + suffix, root), null);
  assert.equal(requestTarget('https://evil.test/api/users/me', root), null);
});
test('notification click payload carries only bounded app routes', () => {
  const out = allowedNotification({ title: 'Message', body: 'Body', tag: 'x', data: { kind: 'message', chatId: 'chat', url: 'file:///etc/passwd', execute: true } });
  assert.deepEqual(out.data, { kind: 'message', chatId: 'chat' });
  assert.equal(allowedNotification({ title: 42, body: 'x' }), null);
});
test('OAuth opens only the expected entry points and accepts no token-bearing deep links', () => {
  assert.ok(authUrl('https://quazar-msg.ru/api/auth/yandex/start?client=desktop&challenge=' + 'a'.repeat(43)));
  assert.ok(authUrl('https://oauth.yandex.ru/authorize?client_id=x'));
  assert.equal(authUrl('https://evil.test/authorize'), null);
  assert.equal(authUrl('https://quazar-msg.ru/api/auth/yandex/start?client=web'), null);
  // Битрикс24 компании: старт на нашем сервере и привязка сразу на облачном портале.
  assert.ok(authUrl('https://quazar-msg.ru/api/auth/bitrix24/start?client=desktop&challenge=' + 'a'.repeat(43)));
  assert.ok(authUrl('https://acme.bitrix24.ru/oauth/authorize/?client_id=local.x&state=s'));
  assert.equal(authUrl('https://acme.bitrix24.ru.evil.test/oauth/authorize/'), null);
  assert.equal(authUrl('https://acme.bitrix24.ru/rest/user.current'), null);
  assert.equal(authUrl('http://acme.bitrix24.ru/oauth/authorize/'), null);
  assert.equal(authReturn('quazar-desktop://auth/bitrix24#code=abc'), '#bitrix24&code=abc');
  assert.equal(authReturn('quazar-desktop://auth/yandex#code=abc'), '#code=abc');
  assert.equal(authReturn('quazar-desktop://auth/bitrix24#token=abc'), null);
  const key = 'a'.repeat(43);
  assert.ok(authUrl(`https://quazar-msg.ru/passkey-desktop?challenge=${key}&box=${key}`));
  assert.equal(authUrl(`https://quazar-msg.ru/passkey-desktop?challenge=${key}&box=${key}&next=x`), null);
  assert.equal(authUrl(`https://quazar-msg.ru/passkey-desktop?challenge=short&box=${key}`), null);
  assert.equal(authUrl(`https://evil.test/passkey-desktop?challenge=${key}&box=${key}`), null);
  assert.equal(authReturn('quazar-desktop://auth/passkey#code=' + 'c'.repeat(32)), '#passkey=' + 'c'.repeat(32));
  assert.equal(authReturn('quazar-desktop://auth/passkey#code=bad%20code'), null);
  assert.equal(authReturn('quazar-desktop://auth/passkey#code=' + 'c'.repeat(32) + '&linked=1'), null);
  assert.equal(authReturn('quazar-desktop://auth/other#code=' + 'c'.repeat(32)), null);
  assert.equal(authReturn('quazar-desktop://auth/yandex#code=one-time'), '#code=one-time');
  for (const value of ['quazar://auth/yandex#code=x', 'quazar-desktop://auth/yandex-extra#code=x', 'quazar-desktop://auth/yandex#access_token=x', 'quazar-desktop://evil/yandex#code=x']) assert.equal(authReturn(value), null);
  assert.notEqual(updateUrl('darwin', 'arm64'), updateUrl('darwin', 'x64'));
});
test('packaged routes and missing assets never fall back to remote HTML', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'quazar-protocol-'));
  try {
    await fs.writeFile(path.join(root, 'index.html'), '<main>local renderer</main>');
    const handle = createProtocolHandler(root, () => { throw new Error('unexpected remote request'); });
    const response = await handle(new Request(APP_URL + '/auth'));
    assert.match(await response.text(), /local renderer/);
    assert.match(response.headers.get('Content-Security-Policy'), /object-src 'none'/);
    assert.equal((await handle(new Request(APP_URL + '/assets/missing.js'))).status, 404);
    assert.equal((await handle(new Request(APP_URL + '/auth', { method: 'POST' }))).status, 405);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test('API proxy preserves bearer and request body while removing browser cookies and origin', async () => {
  let sent;
  const handle = createProtocolHandler('/tmp/renderer', async (url, options) => {
    sent = { url, options, body: await new Response(options.body).text() };
    return new Response('ok', { headers: { 'Content-Encoding': 'gzip', 'Set-Cookie': 'secret=x' } });
  });
  const response = await handle(new Request(APP_URL + '/api/chats', { method: 'POST', headers: {
    Authorization: 'Bearer test-token', Cookie: 'browser=private', Origin: APP_URL, 'Content-Type': 'application/json',
  }, body: '{"name":"test"}' }));
  assert.equal(sent.url, 'https://quazar-msg.ru/api/chats');
  assert.equal(sent.options.headers.get('Authorization'), 'Bearer test-token');
  assert.equal(sent.options.headers.get('Cookie'), null);
  assert.equal(sent.options.headers.get('Origin'), null);
  assert.equal(sent.body, '{"name":"test"}');
  assert.equal(response.headers.get('Content-Encoding'), null);
  assert.equal(response.headers.get('Set-Cookie'), null);
  assert.equal(await response.text(), 'ok');
});
test('API redirects cannot serve external scripts through the privileged app origin', async () => {
  const handle = createProtocolHandler('/tmp/renderer', async () => Response.redirect('https://evil.test/', 302));
  assert.equal((await handle(new Request(APP_URL + '/api/redirect'))).status, 502);
});

test('the app window gets the permissions its features need, and nothing risky', () => {
  // «Точнее определять, что я отошёл»: без idle-detection Electron молча отказывает — окна «Разрешить?» нет.
  for (const permission of ['media', 'notifications', 'display-capture', 'idle-detection']) assert.ok(ALLOWED_PERMISSIONS.has(permission), permission);
  for (const permission of ['geolocation', 'clipboard-read', 'openExternal', 'midiSysex', 'fileSystem']) assert.equal(ALLOWED_PERMISSIONS.has(permission), false, permission);
});

test('the shared video player is the only frame, and it may only go full screen', () => {
  assert.match(CSP, /frame-src https:\/\/quazar-msg\.ru\/watch\.html;/);
  const frame = { isMainFrame: false, requestingUrl: 'https://www.youtube.com/embed/x' };
  assert.equal(framePermission('fullscreen', frame), true);
  for (const permission of ['media', 'notifications', 'display-capture', 'geolocation']) assert.equal(framePermission(permission, frame), false, permission);
  assert.equal(framePermission('fullscreen', { ...frame, isMainFrame: true }), false);
  assert.equal(framePermission('fullscreen', { isMainFrame: false, requestingUrl: 'http://example.com/' }), false);
});

test('links from the site open only shared Quazar pages inside the app', () => {
  const open = to => openLinkTarget(`quazar-desktop://app/open?to=${encodeURIComponent(to)}`);
  assert.equal(open('/invite/Ab_9-x'), '/invite/Ab_9-x');
  assert.equal(open('/guest/code123'), '/guest/code123');
  assert.equal(open('/connect#k=1&v=2'), '/connect#k=1&v=2');
  assert.equal(open('/?star=s1&channel=c1&message=m1'), '/?star=s1&channel=c1&message=m1');
  for (const to of ['/', '//evil.example/invite/x', 'https://evil.example/invite/x', '/auth', '/oauth/authorize?x=1', '/invite/../auth',
    '/invite/a/b', '/help', '\\\\evil', '/guest/' + 'a'.repeat(65), 'javascript:alert(1)']) assert.equal(open(to), null, to);
  for (const url of ['quazar-desktop://app/open', 'quazar-desktop://app/open?to=%2Finvite%2Fx&x=1', 'quazar-desktop://evil/open?to=%2Finvite%2Fx',
    'quazar-desktop://app/update', 'quazar-desktop://app/open?to=%2Finvite%2Fx#h', 'https://app/open?to=%2Finvite%2Fx', 42]) assert.equal(openLinkTarget(url), null, String(url));
});
