/**
 * Запасная копия входа и диагностика «постоянно выкидывает».
 *
 * Вход хранится в localStorage («quazar-auth»). Некоторые браузеры и «чистильщики» стирают его,
 * хотя сервер вход не завершал (журнал входов: «прежний вход потерян на устройстве»). Поэтому:
 * - копия токена лежит ещё и в IndexedDB; пропала запись в localStorage, а копия цела — вход
 *   восстанавливается без звонка. Любой выход стирает и копию;
 * - браузер просят хранить данные сайта постоянно (navigator.storage.persist);
 * - пропажу приложение сообщает серверу после входа — в журнале видно, что именно стёр браузер.
 */
import { devicesApi, type StorageReport } from "../api/devices";
import { loadKeys } from "../crypto/keys";
import { adoptSavedToken, useAuthStore } from "../store/auth";

const DB = "quazar-session";
const STORE = "kv";
const KEY = "auth";

/** Записи zustand и темы, которые приложение пишет само при запуске, — по ним не судим о пропаже. */
const STARTUP_KEYS = new Set(["quazar-auth", "quazar-ui", "quazar-unread", "quazar-theme", "quazar-theme-prefs"]);

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = work(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
    });
  } finally {
    db.close();
  }
}

export async function readBackup(): Promise<string | null> {
  try {
    const value = (await run("readonly", (s) => s.get(KEY))) as { token?: unknown } | undefined;
    return typeof value?.token === "string" && value.token ? value.token : null;
  } catch {
    return null;
  }
}

export async function writeBackup(token: string | null): Promise<void> {
  try {
    if (token) await run("readwrite", (s) => s.put({ token, savedAt: Date.now() }, KEY));
    else await run("readwrite", (s) => s.delete(KEY));
  } catch {
    // Нет IndexedDB (приватный режим) — работаем без копии.
  }
}

/** Сколько записей Квазара в localStorage, кроме тех, что приложение пишет при каждом запуске. */
export function otherKeys(storage: Storage = localStorage): number {
  try {
    let n = 0;
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i) ?? "";
      if (/^quazar/i.test(key) && !STARTUP_KEYS.has(key)) n++;
    }
    return n;
  } catch {
    return 0;
  }
}

async function persisted(): Promise<boolean | null> {
  try {
    return navigator.storage?.persisted ? await navigator.storage.persisted() : null;
  } catch {
    return null;
  }
}

/** Попросить браузер не удалять данные сайта. Firefox спрашивает окном — там не просим. */
async function askPersistence(): Promise<void> {
  try {
    if (/Firefox\//.test(navigator.userAgent) || !navigator.storage?.persist) return;
    if (!(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    // Не дали — не страшно: есть запасная копия.
  }
}

/** Что было в браузере при запуске: снимать до того, как приложение начнёт писать в хранилище. */
export interface StartupSnapshot {
  hadToken: boolean;
  otherKeys: number;
}

export function takeSnapshot(): StartupSnapshot {
  return { hadToken: !!useAuthStore.getState().token, otherKeys: otherKeys() };
}

/**
 * Запуск: восстановить вход из копии, если браузер стёр его в localStorage, держать копию
 * в согласии с входом и сообщить серверу о пропаже, когда вход снова есть.
 */
export async function startSessionBackup(
  snapshot: StartupSnapshot,
  report: (r: StorageReport) => Promise<unknown> = (r) => devicesApi.storageReport(r),
) {
  const backup = await readBackup();
  let pending: StorageReport | null = null;

  if (!snapshot.hadToken && !useAuthStore.getState().token) {
    const e2eKey = !!(await loadKeys().catch(() => null));
    const base = { e2e_key: e2eKey, other_keys: snapshot.otherKeys, persisted: await persisted() };
    if (backup) {
      pending = { kind: "restored", ...base };
      adoptSavedToken(backup);
    } else {
      pending = { kind: e2eKey || snapshot.otherKeys > 0 ? "lost" : "empty", ...base };
    }
  }

  const sync = () => {
    const { token, user } = useAuthStore.getState();
    if (pending && token && user) {
      const sent = pending;
      pending = null;
      void report(sent).catch(() => undefined);
    }
  };

  let last = useAuthStore.getState().token;
  if (last && last !== backup) void writeBackup(last);
  if (last) void askPersistence();
  useAuthStore.subscribe((st) => {
    if (st.token !== last) {
      // Копия не пережила выход: «Восстановлено» после выхода было бы неправдой.
      if (!st.token && pending?.kind === "restored") pending = { ...pending, kind: "lost" };
      last = st.token;
      void writeBackup(st.token);
      if (st.token) void askPersistence();
    }
    sync();
  });
  sync();
}
