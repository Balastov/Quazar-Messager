/**
 * Старые сообщения возвращаются сами. Если ключ аккаунта сменился (вошли на новом телефоне по звонку),
 * прежние ключи остались на прежних устройствах. Как только такое устройство снова откроет переписку
 * (получит текущий ключ проверенным путём — с другого устройства, ключом доступа или паролем), оно
 * запечатывает прежние ключи на текущий ключ аккаунта и кладёт на сервер. Остальные устройства
 * аккаунта забирают их и открывают старые сообщения.
 *
 * Формат: "KAR1:" + base64(nonce[24] + nacl.box(json, nonce, pk, sk)) — box «сам себе» на ключ аккаунта:
 * открыть и подделать может только тот, у кого есть секрет этого ключа. Сервер не может ни прочитать,
 * ни подложить свои ключи.
 */
import nacl from "tweetnacl";
import { decodeBase64, encodeBase64 } from "tweetnacl-util";
import { http } from "../api/client";
import { addLegacyIdentities, derivePublicKeyFromSeed, loadIdentityKeyPair, loadLegacyIdentities, type LocalIdentity } from "./webcrypto";

const PREFIX = "KAR1:";
/** Столько прежних ключей не бывает — защита от раздутых пакетов. */
const MAX_KEYS = 200;

interface Archive { for_key: string; blob: string }
type Seeds = Map<string, Uint8Array>; // публичный ключ → seed

function usable(identity: LocalIdentity | null): identity is LocalIdentity & { seed: Uint8Array } {
  try { return !!identity?.seed && derivePublicKeyFromSeed(identity.seed) === identity.publicKey; }
  catch { return false; }
}

function boxKeys(seed: Uint8Array) {
  return nacl.box.keyPair.fromSecretKey(seed);
}

export function sealArchive(userId: string, accountSeed: Uint8Array, keys: Seeds): string {
  const pair = boxKeys(accountSeed);
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const plain = new TextEncoder().encode(JSON.stringify({ v: 1, user_id: userId,
    keys: [...keys].map(([publicKey, seed]) => ({ public_key: publicKey, seed: encodeBase64(seed) })) }));
  try {
    const box = nacl.box(plain, nonce, pair.publicKey, pair.secretKey);
    const out = new Uint8Array(nonce.length + box.length);
    out.set(nonce); out.set(box, nonce.length);
    return PREFIX + encodeBase64(out);
  } finally { plain.fill(0); }
}

/** Открыть архив ключом, на который он запечатан. Чужой, повреждённый или поддельный — null. */
export function openArchive(blob: string, userId: string, seed: Uint8Array): Seeds | null {
  if (!blob.startsWith(PREFIX)) return null;
  try {
    const raw = decodeBase64(blob.slice(PREFIX.length));
    const pair = boxKeys(seed);
    const plain = nacl.box.open(raw.subarray(nacl.box.nonceLength), raw.subarray(0, nacl.box.nonceLength), pair.publicKey, pair.secretKey);
    if (!plain) return null;
    const data = JSON.parse(new TextDecoder().decode(plain));
    plain.fill(0);
    if (data.v !== 1 || data.user_id !== userId || !Array.isArray(data.keys) || data.keys.length > MAX_KEYS) return null;
    const keys: Seeds = new Map();
    for (const entry of data.keys) {
      const value = decodeBase64(entry.seed);
      if (value.length !== 32 || derivePublicKeyFromSeed(value) !== entry.public_key) return null;
      keys.set(entry.public_key, value);
    }
    return keys;
  } catch { return null; }
}

/**
 * Забрать прежние ключи с сервера и, если у этого устройства есть ключи, которых там нет, — положить.
 * Возвращает, сколько ключей добавилось на это устройство (тогда историю стоит расшифровать заново).
 */
export async function syncKeyArchive(userId: string): Promise<number> {
  const current = await loadIdentityKeyPair();
  if (!usable(current) || (current.accountId && current.accountId !== userId)) return 0;
  const legacy = (await loadLegacyIdentities()).filter((k): k is LocalIdentity & { seed: Uint8Array } => k.accountId === userId && usable(k));
  const mine: Seeds = new Map([[current.publicKey, current.seed], ...legacy.map((k) => [k.publicKey, k.seed] as const)]);

  const { data: archives } = await http.get<Archive[]>("/users/me/key-archive");
  // Что уже лежит на сервере для текущего ключа и что из этого новое для устройства.
  const known: Seeds = new Map();
  for (const archive of archives) {
    const seed = mine.get(archive.for_key);
    if (!seed) continue;
    for (const [publicKey, value] of openArchive(archive.blob, userId, seed) ?? []) {
      if (archive.for_key === current.publicKey) known.set(publicKey, value);
      if (!mine.has(publicKey)) mine.set(publicKey, value);
    }
  }
  const fresh = [...mine].filter(([publicKey]) => publicKey !== current.publicKey && !legacy.some((k) => k.publicKey === publicKey));
  const added = fresh.length ? await addLegacyIdentities(userId, fresh.map(([, seed]) => seed)) : 0;

  // Прежние ключи, которых нет в архиве для текущего ключа, — положить (всё, что знаем, одним пакетом).
  const all: Seeds = new Map([...mine].filter(([publicKey]) => publicKey !== current.publicKey));
  const missing = [...all.keys()].some((publicKey) => !known.has(publicKey));
  if (missing && all.size <= MAX_KEYS) {
    await http.post("/users/me/key-archive", { for_key: current.publicKey, blob: sealArchive(userId, current.seed, all) });
  }
  return added;
}
