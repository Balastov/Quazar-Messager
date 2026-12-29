'use strict';
// Здоровье приложения: журнал памяти и сбоев на этом компьютере и возвращение страницы после падения.
// В журнал попадают только числа и названия процессов — ни текстов, ни имён, ни номеров, ни адресов, ни ключей.
const path = require('node:path');

const MAX_LOG_BYTES = 512 * 1024;
const CHECK_MS = 60_000;
const SAMPLE_MS = 10 * 60_000;
// Память скакнула между плановыми записями — записываем сразу.
const JUMP_MB = 512;
const PROBE_MS = 2000;
// Столько раз за это время поднимаем страницу сами, дальше спрашиваем человека.
const MAX_RELOADS = 3;
const RELOAD_WINDOW_MS = 10 * 60_000;

/** Журнал в одном файле: дорос до предела — становится quazar.old.log, прежний старый удаляется. */
class HealthLog {
  constructor({ dir, fs, now = () => Date.now(), maxBytes = MAX_LOG_BYTES }) {
    Object.assign(this, { dir, fs, now, maxBytes });
    this.file = path.join(dir, 'quazar.log');
    this.old = path.join(dir, 'quazar.old.log');
  }

  write(event, data = {}) {
    try {
      this.fs.mkdirSync(this.dir, { recursive: true });
      let size = 0;
      try { size = this.fs.statSync(this.file).size; } catch { /* файла ещё нет */ }
      if (size >= this.maxBytes) this.fs.renameSync(this.file, this.old);
      this.fs.appendFileSync(this.file, JSON.stringify({ at: new Date(this.now()).toISOString(), event, ...data }) + '\n');
    } catch { /* нет места или прав — работе не мешаем */ }
  }
}

const mb = kilobytes => Math.round((Number(kilobytes) || 0) / 1024);

/** app.getAppMetrics() → сколько МБ у каждого процесса. privateBytes — выделенная память, есть только на Windows. */
function memoryByProcess(metrics) {
  const processes = metrics.map(item => ({
    pid: item.pid,
    type: item.name || item.type,
    mb: mb(item.memory?.privateBytes ?? item.memory?.workingSetSize),
  }));
  return { total: processes.reduce((sum, item) => sum + item.mb, 0), processes };
}

/** Следит за памятью: запись раз в 10 минут и сразу, если стало заметно больше или меньше. */
class MemoryWatch {
  /** probe — подробности о странице (куча JS, число элементов); не ответила за 2 с — пишем без них. */
  constructor({ log, metrics, system = () => ({}), probe = async () => ({}), now = () => Date.now(), probeMs = PROBE_MS }) {
    Object.assign(this, { log, metrics, system, probe, now, probeMs });
    this.timer = null; this.last = null; this.checking = false;
  }

  start() {
    this.timer ??= setInterval(() => { void this.check(); }, CHECK_MS);
    this.timer.unref?.();
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  async check() {
    if (this.checking) return;
    this.checking = true;
    try {
      const memory = memoryByProcess(this.metrics());
      const at = this.now();
      if (this.last && at - this.last.at < SAMPLE_MS && Math.abs(memory.total - this.last.total) < JUMP_MB) return;
      this.last = { at, total: memory.total };
      let timer;
      const page = await Promise.race([
        Promise.resolve().then(this.probe).catch(() => ({})),
        new Promise(resolve => { timer = setTimeout(() => resolve({ silent: true }), this.probeMs); }),
      ]);
      clearTimeout(timer);
      this.log.write('memory', { ...memory, free: mb(this.system().free), page });
    } catch { /* не смогли измерить — попробуем через минуту */ } finally { this.checking = false; }
  }
}

/** Страница упала: поднять самим или, если падает раз за разом, остановиться. */
class PageRecovery {
  constructor({ reload, giveUp, log, now = () => Date.now(), max = MAX_RELOADS, windowMs = RELOAD_WINDOW_MS }) {
    Object.assign(this, { reload, giveUp, log, now, max, windowMs });
    this.reloads = [];
  }

  gone(details) {
    this.log.write('page-gone', { reason: details?.reason, code: details?.exitCode });
    if (details?.reason === 'clean-exit') return;
    const at = this.now();
    this.reloads = this.reloads.filter(time => at - time < this.windowMs);
    if (this.reloads.length >= this.max) {
      this.log.write('page-gave-up', { reloads: this.reloads.length });
      this.giveUp();
      return;
    }
    this.reloads.push(at);
    this.log.write('page-reload', { attempt: this.reloads.length });
    this.reload();
  }
}

module.exports = { HealthLog, MemoryWatch, PageRecovery, memoryByProcess, MAX_RELOADS, RELOAD_WINDOW_MS };
