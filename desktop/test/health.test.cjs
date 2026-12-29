'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HealthLog, MemoryWatch, PageRecovery, memoryByProcess, MAX_RELOADS, RELOAD_WINDOW_MS } = require('../src/health.cjs');

const memo = () => { const events = []; return { events, write: (event, data) => events.push({ event, ...data }) }; };

test('журнал пишется строками JSON и не растёт бесконечно', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quazar-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = new HealthLog({ dir: path.join(dir, 'logs'), fs, now: () => 0, maxBytes: 200 });
  for (let i = 0; i < 50; i++) log.write('memory', { total: i });
  const lines = fs.readFileSync(log.file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.at(-1), { at: '1970-01-01T00:00:00.000Z', event: 'memory', total: 49 });
  assert.deepEqual(fs.readdirSync(log.dir).sort(), ['quazar.log', 'quazar.old.log']);
  assert.ok(fs.statSync(log.file).size < 300 && fs.statSync(log.old).size < 300);
});

test('журнал недоступен — приложение работает дальше', () => {
  const broken = new Proxy({}, { get: () => () => { throw new Error('ENOSPC'); } });
  new HealthLog({ dir: '/нет', fs: broken }).write('start');
});

test('память по процессам: на Windows — выделенная, иначе — рабочий набор', () => {
  assert.deepEqual(memoryByProcess([
    { pid: 1, type: 'Tab', memory: { privateBytes: 8 * 1024 * 1024, workingSetSize: 1024 } },
    { pid: 2, type: 'Utility', name: 'Audio Service', memory: { workingSetSize: 10 * 1024 } },
  ]), { total: 8202, processes: [{ pid: 1, type: 'Tab', mb: 8192 }, { pid: 2, type: 'Audio Service', mb: 10 }] });
});

test('запись раз в 10 минут и сразу при скачке памяти', async () => {
  const log = memo(); let now = 0, size = 300;
  const watch = new MemoryWatch({ log, now: () => now, metrics: () => [{ pid: 1, type: 'Tab', memory: { privateBytes: size * 1024 } }],
    system: () => ({ free: 2048 * 1024 }), probe: async () => ({ heap: 40 }) });
  await watch.check();
  now += 60_000; await watch.check();
  assert.equal(log.events.length, 1);
  now += 60_000; size = 900; await watch.check();
  assert.equal(log.events.length, 2);
  assert.deepEqual(log.events[1], { event: 'memory', total: 900, processes: [{ pid: 1, type: 'Tab', mb: 900 }], free: 2048, page: { heap: 40 } });
  now += 10 * 60_000; await watch.check();
  assert.equal(log.events.length, 3);
});

test('страница зависла или упала — память всё равно записана', async () => {
  for (const [probe, page] of [[() => new Promise(() => {}), { silent: true }], [() => { throw new Error('gone'); }, {}]]) {
    const log = memo();
    await new MemoryWatch({ log, metrics: () => [], probe, probeMs: 10 }).check();
    assert.deepEqual(log.events[0].page, page);
  }
});

test('упавшая страница поднимается, но не по кругу', () => {
  const log = memo(); let now = 0, reloads = 0, stopped = 0;
  const recovery = new PageRecovery({ log, now: () => now, reload: () => reloads++, giveUp: () => stopped++ });
  for (let i = 0; i < MAX_RELOADS; i++) { recovery.gone({ reason: 'oom', exitCode: 1 }); now += 1000; }
  assert.deepEqual([reloads, stopped], [MAX_RELOADS, 0]);
  recovery.gone({ reason: 'oom', exitCode: 1 });
  assert.deepEqual([reloads, stopped], [MAX_RELOADS, 1]);
  now += RELOAD_WINDOW_MS;
  recovery.gone({ reason: 'crashed', exitCode: 2 });
  assert.deepEqual([reloads, stopped], [MAX_RELOADS + 1, 1]);
  assert.deepEqual(log.events[0], { event: 'page-gone', reason: 'oom', code: 1 });
});

test('обычное завершение процесса страницы — не падение', () => {
  let reloads = 0;
  new PageRecovery({ log: memo(), reload: () => reloads++, giveUp: () => reloads++ }).gone({ reason: 'clean-exit', exitCode: 0 });
  assert.equal(reloads, 0);
});
