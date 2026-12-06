/**
 * Identity keys: seed-based X25519 (NaCl) + optional WebCrypto CryptoKey for legacy.
 * Seed нужен для backup/restore (фаза 3). Runtime decrypt — через seed или deriveBits.
 */
import nacl from "tweetnacl";
import { encodeBase64, decodeBase64 } from "tweetnacl-util";

const DB_NAME = "quazar-crypto";
const DB_VERSION = 2;
const STORE = "keys";
const RECORD_ID = "identity";
/** Прежние ключи аккаунта: нужны только чтобы читать старую историю. */
const LEGACY_RECORD_ID = "legacy";

const SIGMA = new Uint8Array([
  101, 120, 112, 97, 110, 100, 32, 51, 50, 45, 98, 121, 116, 101, 32, 107,
]);
const ZEROS16 = new Uint8Array(16);

type NaclLowlevel = {
  crypto_core_hsalsa20: (
    out: Uint8Array,
    inp: Uint8Array,
    k: Uint8Array,
    c: Uint8Array
  ) => void;
};

const lowlevel = (nacl as unknown as { lowlevel: NaclLowlevel }).lowlevel;

interface StoredIdentity {
  id: typeof RECORD_ID;
  publicKeyB64: string;
  accountId?: string;
  /** 32-byte seed; required for new keys / backup. */
  seed?: ArrayBuffer;
  /** Legacy phase-1 non-exportable key (no seed). */
  privateKey?: CryptoKey;
}

interface StoredLegacyIdentities {
  id: typeof LEGACY_RECORD_ID;
  keys: Omit<StoredIdentity, "id">[];
}

export interface LocalIdentity {
  publicKey: string;
  privateKey: CryptoKey | null;
  seed: Uint8Array | null;
  accountId?: string;
}

function toLocalIdentity(stored: Omit<StoredIdentity, "id">): LocalIdentity {
  return {
    ...(stored.accountId ? { accountId: stored.accountId } : {}),
    publicKey: stored.publicKeyB64,
    privateKey: stored.privateKey ?? null,
    seed: stored.seed ? new Uint8Array(stored.seed) : null,
  };
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
  });
}

async function loadStoredIdentity(): Promise<StoredIdentity | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(RECORD_ID);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB read failed"));
    req.onsuccess = () => resolve((req.result as StoredIdentity | undefined) ?? null);
  });
}

/**
 * Записывает новую identity. Предыдущая (если ключ другой) уходит в архив,
 * чтобы история, зашифрованная на неё, оставалась читаемой на этом устройстве.
 */
async function replaceIdentity(next: StoredIdentity, imported: Omit<StoredIdentity, "id">[] = [], expected?: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const currentReq = store.get(RECORD_ID);
    currentReq.onsuccess = () => {
      const current = currentReq.result as StoredIdentity | undefined;
      if (expected && current?.publicKeyB64 !== expected) { tx.abort(); return; }
      if (!next.accountId && current?.publicKeyB64 === next.publicKeyB64 && current.accountId) next = { ...next, accountId: current.accountId };
      store.put(next);
      const changed = !!current && (current.publicKeyB64 !== next.publicKeyB64 || current.accountId !== next.accountId);
      if (!changed && !imported.length) return;

      const legacyReq = store.get(LEGACY_RECORD_ID);
      legacyReq.onsuccess = () => {
        const legacy = (legacyReq.result as StoredLegacyIdentities | undefined) ?? {
          id: LEGACY_RECORD_ID,
          keys: [],
        };
        const additions = [...imported];
        if (changed && current) {
          const { id: _id, ...archived } = current;
          additions.push(archived);
        }
        for (const key of additions) {
          if (!legacy.keys.some(k => k.publicKeyB64 === key.publicKeyB64 && k.accountId === key.accountId)) legacy.keys.push(key);
        }
        store.put(legacy);
      };
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB write failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB write aborted"));
  });
}

function seedToBuffer(seed: Uint8Array): ArrayBuffer {
  return seed.buffer.slice(seed.byteOffset, seed.byteOffset + seed.byteLength) as ArrayBuffer;
}

export function derivePublicKeyFromSeed(seed: Uint8Array): string {
  if (seed.length !== 32) {
    throw new Error("Invalid seed length");
  }
  return encodeBase64(nacl.box.keyPair.fromSecretKey(seed).publicKey);
}

/** Делает seed текущей identity этого устройства. */
export async function saveIdentitySeed(seed: Uint8Array, accountId?: string): Promise<string> {
  const publicKeyB64 = derivePublicKeyFromSeed(seed);
  await replaceIdentity({
    id: RECORD_ID,
    publicKeyB64,
    seed: seedToBuffer(seed),
    ...(accountId ? { accountId } : {}),
  });
  return publicKeyB64;
}

export async function generateIdentityKeyPair(accountId?: string): Promise<{
  publicKey: string;
  seed: Uint8Array;
}> {
  const seed = nacl.randomBytes(32);
  const publicKey = await saveIdentitySeed(seed, accountId);
  return { publicKey, seed };
}

export async function restoreIdentityFromSeed(seedB64: string): Promise<{
  publicKey: string;
}> {
  const publicKey = await saveIdentitySeed(decodeBase64(seedB64));
  return { publicKey };
}

export async function loadIdentityKeyPair(): Promise<LocalIdentity | null> {
  const stored = await loadStoredIdentity();
  return stored ? toLocalIdentity(stored) : null;
}

export async function loadLegacyIdentities(): Promise<LocalIdentity[]> {
  const db = await openDb();
  const legacy = await new Promise<StoredLegacyIdentities | null>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(LEGACY_RECORD_ID);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB read failed"));
    req.onsuccess = () =>
      resolve((req.result as StoredLegacyIdentities | undefined) ?? null);
  });
  return (legacy?.keys ?? []).map(toLocalIdentity);
}

export async function getIdentitySeed(): Promise<Uint8Array | null> {
  const stored = await loadStoredIdentity();
  if (!stored?.seed) return null;
  return new Uint8Array(stored.seed);
}

/** Tag only an identity verified against this account's server key. */
export async function bindIdentityToAccount(accountId: string, expectedPublicKey: string): Promise<void> {
  const stored = await loadStoredIdentity();
  if (!stored || stored.publicKeyB64 !== expectedPublicKey) throw new Error("Ключ устройства изменился");
  if (stored.accountId !== accountId) await replaceIdentity({ ...stored, accountId }, [], expectedPublicKey);
}

/** One IndexedDB transaction imports the current identity and attributable historical keys. */
export async function importDeviceIdentities(accountId: string, seed: Uint8Array, archived: Uint8Array[]): Promise<void> {
  const keys = archived.map(value => ({ publicKeyB64: derivePublicKeyFromSeed(value), seed: seedToBuffer(value), accountId }));
  await replaceIdentity({ id: RECORD_ID, publicKeyB64: derivePublicKeyFromSeed(seed), seed: seedToBuffer(seed), accountId }, keys);
}

/** Добавить прежние ключи аккаунта в архив этого устройства (текущий ключ не меняется). Сколько добавлено. */
export async function addLegacyIdentities(accountId: string, seeds: Uint8Array[]): Promise<number> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    let added = 0;
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const legacyReq = store.get(LEGACY_RECORD_ID);
    legacyReq.onsuccess = () => {
      const legacy = (legacyReq.result as StoredLegacyIdentities | undefined) ?? { id: LEGACY_RECORD_ID, keys: [] };
      for (const seed of seeds) {
        const publicKeyB64 = derivePublicKeyFromSeed(seed);
        if (legacy.keys.some((k) => k.publicKeyB64 === publicKeyB64 && k.accountId === accountId)) continue;
        legacy.keys.push({ publicKeyB64, seed: seedToBuffer(seed), accountId });
        added++;
      }
      if (added) store.put(legacy);
    };
    tx.oncomplete = () => resolve(added);
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB write failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB write aborted"));
  });
}

export async function clearIdentityKeys(): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const req = tx.objectStore(STORE).delete(RECORD_ID);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB delete failed"));
    req.onsuccess = () => resolve();
  });
}

/**
 * Стирает с этого устройства ключи переписки аккаунта — текущий и прежние из архива.
 * Ключи других аккаунтов в этом браузере остаются.
 */
export async function forgetAccountKeys(accountId: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const currentReq = store.get(RECORD_ID);
    currentReq.onsuccess = () => {
      const current = currentReq.result as StoredIdentity | undefined;
      if (current?.accountId === accountId) store.delete(RECORD_ID);
    };
    const legacyReq = store.get(LEGACY_RECORD_ID);
    legacyReq.onsuccess = () => {
      const legacy = legacyReq.result as StoredLegacyIdentities | undefined;
      if (!legacy) return;
      const keys = legacy.keys.filter((key) => key.accountId !== accountId);
      if (keys.length !== legacy.keys.length) store.put({ ...legacy, keys });
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB delete failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB delete aborted"));
  });
}

/** NaCl crypto_box_beforenm using WebCrypto-derived shared secret (legacy keys). */
export async function deriveBoxSharedKey(
  privateKey: CryptoKey,
  theirPublicKeyRaw: Uint8Array
): Promise<Uint8Array> {
  const keyBuffer = new Uint8Array(theirPublicKeyRaw);
  const theirPublicKey = await crypto.subtle.importKey(
    "raw",
    keyBuffer,
    { name: "X25519" },
    false,
    []
  );

  const bits = await crypto.subtle.deriveBits(
    { name: "X25519", public: theirPublicKey },
    privateKey,
    256
  );

  const scalar = new Uint8Array(bits);
  const sharedKey = new Uint8Array(32);
  lowlevel.crypto_core_hsalsa20(sharedKey, ZEROS16, scalar, SIGMA);
  return sharedKey;
}
