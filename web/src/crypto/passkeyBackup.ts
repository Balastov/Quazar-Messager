/**
 * Ключ переписки внутри ключа доступа. Браузер отдаёт секрет PRF (32 байта) только после Face ID /
 * отпечатка, и он свой у каждого ключа доступа. Из него HKDF делает ключ AES-GCM, которым шифруется
 * seed аккаунта. Сервер хранит только шифротекст «PKB1:…» и сам его не откроет.
 */

export const PASSKEY_BACKUP_PREFIX = "PKB1:";
const INFO = new TextEncoder().encode("quazar passkey backup v1");

/** Соль для PRF — одна на всех: секрет всё равно уникален для каждого ключа доступа. */
export async function prfSalt(): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("quazar-e2e-backup-v1")));
}

async function aesKey(prf: BufferSource | Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", prf instanceof Uint8Array ? Uint8Array.from(prf) : prf, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: INFO },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** Копия привязана к аккаунту (AAD): чужой аккаунт её не примет. */
export async function sealSeed(seed: Uint8Array, prf: BufferSource | Uint8Array, userId: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(userId) }, await aesKey(prf), Uint8Array.from(seed)));
  const out = new Uint8Array(iv.length + sealed.length);
  out.set(iv);
  out.set(sealed, iv.length);
  return PASSKEY_BACKUP_PREFIX + toB64(out);
}

/** null — копия не подходит (другой ключ доступа, другой аккаунт, повреждена). */
export async function openSeed(blob: string, prf: BufferSource | Uint8Array, userId: string): Promise<Uint8Array | null> {
  if (!blob.startsWith(PASSKEY_BACKUP_PREFIX)) return null;
  try {
    const raw = fromB64(blob.slice(PASSKEY_BACKUP_PREFIX.length));
    const seed = new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: raw.slice(0, 12), additionalData: new TextEncoder().encode(userId) },
      await aesKey(prf), raw.slice(12)));
    return seed.length === 32 ? seed : null;
  } catch {
    return null;
  }
}
