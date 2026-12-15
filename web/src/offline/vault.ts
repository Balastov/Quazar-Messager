/**
 * Что показать без связи с сервером (сейчас — список чатов). Лежит в IndexedDB этого браузера,
 * зашифрованное неизвлекаемым ключом AES-GCM, как черновики (chat/drafts.ts): ключ нельзя достать
 * скриптом, а в файлах браузера нет открытого текста. Личные сообщения внутри остаются как пришли
 * с сервера — зашифрованными E2E, их расшифровывают при показе теми же ключами, что и ленту.
 * Выход из аккаунта стирает всё вместе с ключами.
 */
interface StoredSnapshot { key: string; iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer; savedAt: number }
export interface Snapshot<T> { value: T; savedAt: number }

const DB_NAME = "quazar-offline";
let database: Promise<IDBDatabase> | null = null;
const keys = new Map<string, Promise<CryptoKey>>();
/** Растёт при каждом стирании: запись, начатая до выхода из аккаунта, после него не ляжет. */
let generation = 0;
const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; write: () => Promise<void> }>();

function db(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("snapshots", { keyPath: "key" });
      request.result.createObjectStore("keys");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Offline storage is blocked"));
  }).catch(error => { database = null; throw error; });
  return database;
}

function run<T>(store: string, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest | void): Promise<T | undefined> {
  return db().then(database => new Promise<T | undefined>((resolve, reject) => {
    const transaction = database.transaction(store, mode);
    const request = work(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request ? request.result as T : undefined);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("Offline storage write aborted"));
  }));
}

function accountKey(userId: string): Promise<CryptoKey> {
  let key = keys.get(userId);
  if (!key) {
    key = (async () => {
      const saved = await run<CryptoKey>("keys", "readonly", store => store.get(userId));
      if (saved) return saved;
      const generated = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      const database = await db();
      // Другая вкладка могла создать ключ одновременно: берём тот, что уже лежит.
      return new Promise<CryptoKey>((resolve, reject) => {
        const transaction = database.transaction("keys", "readwrite"), store = transaction.objectStore("keys");
        const request = store.get(userId);
        let selected = generated;
        request.onsuccess = () => { if (request.result) selected = request.result; else store.put(generated, userId); };
        transaction.oncomplete = () => resolve(selected);
        transaction.onerror = () => reject(transaction.error);
      });
    })().catch(error => { keys.delete(userId); throw error; });
    keys.set(userId, key);
  }
  return key;
}

const recordKey = (userId: string, name: string) => `${userId}:${name}`;
const additionalData = (key: string) => new TextEncoder().encode(key);

export async function saveSnapshot(userId: string, name: string, value: unknown): Promise<void> {
  const started = generation;
  const key = recordKey(userId, name);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  let ciphertext: ArrayBuffer;
  try {
    ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: additionalData(key) }, await accountKey(userId), plaintext);
  } finally { plaintext.fill(0); }
  const record: StoredSnapshot = { key, iv, ciphertext, savedAt: Date.now() };
  // Проверка — в момент создания транзакции: IndexedDB выполняет их по очереди, стирание идёт после.
  await run("snapshots", "readwrite", store => (started === generation ? store.put(record) : undefined));
}

/** Сохранить чуть позже: список чатов обновляется на каждое сообщение — пишем последний вариант. */
export function saveSnapshotSoon(userId: string, name: string, value: unknown, delayMs = 3000): void {
  const key = recordKey(userId, name);
  const previous = pending.get(key);
  if (previous) clearTimeout(previous.timer);
  const write = () => { pending.delete(key); return saveSnapshot(userId, name, value).catch(() => {}); };
  pending.set(key, { timer: setTimeout(() => void write(), delayMs), write });
}

export async function loadSnapshot<T>(userId: string, name: string): Promise<Snapshot<T> | null> {
  const key = recordKey(userId, name);
  const record = await run<StoredSnapshot>("snapshots", "readonly", store => store.get(key));
  if (!record) return null;
  const plaintext = new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: record.iv, additionalData: additionalData(key) }, await accountKey(userId), record.ciphertext));
  try {
    return { value: JSON.parse(new TextDecoder().decode(plaintext)) as T, savedAt: record.savedAt };
  } finally { plaintext.fill(0); }
}

/** Стереть сохранённое `prefix…` аккаунта, кроме `keep` (чаты, из которых вышли или которые удалены). */
export async function pruneSnapshots(userId: string, prefix: string, keep: Set<string>): Promise<void> {
  const start = recordKey(userId, prefix);
  const stored = await run<IDBValidKey[]>("snapshots", "readonly", store => store.getAllKeys());
  const stale = (stored ?? []).map(String).filter(key => key.startsWith(start) && !keep.has(key.slice(userId.length + 1)));
  for (const key of stale) {
    const timer = pending.get(key);
    if (timer) { clearTimeout(timer.timer); pending.delete(key); }
  }
  if (stale.length) await run("snapshots", "readwrite", store => { for (const key of stale) store.delete(key); });
}

/** Выход из аккаунта: отложенные записи отменяем, сохранённое и ключи стираем. */
export async function clearOfflineData(): Promise<void> {
  generation++;
  for (const { timer } of pending.values()) clearTimeout(timer);
  pending.clear();
  keys.clear();
  await run("snapshots", "readwrite", store => store.clear());
  await run("keys", "readwrite", store => store.clear());
}

/** Для тестов: дописать отложенное прямо сейчас. */
export async function flushSnapshots(): Promise<void> {
  const writes = [...pending.values()];
  for (const { timer } of writes) clearTimeout(timer);
  await Promise.all(writes.map(({ write }) => write()));
}
