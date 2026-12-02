const test = require('node:test');
const assert = require('node:assert/strict');
const { applyBadge, sanitizeBadge, dockText } = require('../src/badge.cjs');

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

function fakes() {
  const calls = [];
  const app = { dock: { setBadge: text => calls.push(['dock', text]) }, setBadgeCount: n => calls.push(['count', n]) };
  const window = { isDestroyed: () => false, setOverlayIcon: (image, text) => calls.push(['overlay', image && image.src, text]) };
  const nativeImage = { createFromDataURL: src => ({ src, isEmpty: () => false }) };
  return { calls, app, window, nativeImage };
}

test('macOS: число в Dock, больше 99 — «99+», ноль убирает значок', () => {
  const { calls, app, window, nativeImage } = fakes();
  for (const count of [3, 150, 0]) applyBadge({ app, window, nativeImage, platform: 'darwin' }, { count });
  assert.deepEqual(calls, [['dock', '3'], ['dock', '99+'], ['dock', '']]);
  assert.equal(dockText(99), '99');
});

test('Windows: кружок поверх значка на панели задач, без мигания; ноль снимает кружок', () => {
  const { calls, app, window, nativeImage } = fakes();
  applyBadge({ app, window, nativeImage, platform: 'win32' }, { count: 12, icon: PNG });
  applyBadge({ app, window, nativeImage, platform: 'win32' }, { count: 0, icon: PNG });
  assert.deepEqual(calls, [['overlay', PNG, 'Непрочитанных: 12'], ['overlay', null, '']]);
});

test('Linux: счётчик оболочки', () => {
  const { calls, app, window, nativeImage } = fakes();
  applyBadge({ app, window, nativeImage, platform: 'linux' }, { count: 5 });
  assert.deepEqual(calls, [['count', 5]]);
});

test('недоверенные данные страницы отбрасываются', () => {
  assert.deepEqual(sanitizeBadge({ count: -1, icon: PNG }), { count: 0, icon: null });
  assert.deepEqual(sanitizeBadge({ count: '7' }), { count: 0, icon: null });
  assert.deepEqual(sanitizeBadge({ count: 2, icon: 'data:image/svg+xml;base64,PHN2Zz4=' }), { count: 2, icon: null });
  assert.deepEqual(sanitizeBadge({ count: 2, icon: 'file:///etc/passwd' }), { count: 2, icon: null });
  assert.deepEqual(sanitizeBadge({ count: 2, icon: 'data:image/png;base64,' + 'A'.repeat(70000) }), { count: 2, icon: null });
  assert.deepEqual(sanitizeBadge(null), { count: 0, icon: null });
});
