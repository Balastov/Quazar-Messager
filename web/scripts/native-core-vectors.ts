/**
 * Эталонные данные для нативного ядра (native/core): их выдаёт тот же код, что работает на сайте.
 * Тест InteropTest сверяет с ними шифрование побайтно. Перегенерировать, если меняется формат:
 *   cd web && npx vite-node scripts/native-core-vectors.ts > ../native/core/src/jvmTest/resources/web-vectors.json
 */
import "fake-indexeddb/auto";
import nacl from "tweetnacl";
import { encodeBase64 } from "tweetnacl-util";
import type { PairView } from "../src/api/devices";
import { encryptFile } from "../src/attachments/image";
import { encryptBackup } from "../src/crypto/backup";
import { pairBinding, pairKeys, receiverSecret, sealDeviceKeys } from "../src/crypto/deviceTransfer";
import { computeFingerprint } from "../src/crypto/fingerprint";
import { sealArchive } from "../src/crypto/keyArchive";
import { prfSalt, sealSeed } from "../src/crypto/passkeyBackup";
import { commitNonce, keyNumber } from "../src/crypto/keyNumber";
import { encryptMessage } from "../src/crypto/message";
import { derivePublicKeyFromSeed, saveIdentitySeed } from "../src/crypto/webcrypto";

// Предсказуемая «случайность»: файл не меняется от запуска к запуску, а Kotlin повторяет её в тесте.
let state = 0x9e3779b9;
const drawn: number[] = [];
nacl.setPRNG((out, n) => {
  for (let i = 0; i < n; i++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    out[i] = (state >>> 16) & 0xff;
    drawn.push(out[i]);
  }
});
const b64 = encodeBase64;
const key = () => nacl.randomBytes(32);

const boxes = [0, 1, 15, 16, 17, 31, 32, 33, 63, 64, 65, 127, 128, 129, 1000, 4095, 70_000].map((size) => {
  const secret = key(), nonce = nacl.randomBytes(24), theirs = nacl.box.keyPair(), message = nacl.randomBytes(size);
  return { secret: b64(secret), nonce: b64(nonce), theirPublic: b64(theirs.publicKey), message: b64(message),
    publicKey: b64(nacl.box.keyPair.fromSecretKey(secret).publicKey), boxed: b64(nacl.box(message, nonce, theirs.publicKey, secret)) };
});
// Крайние значения для Poly1305: сплошные 0xff и нули.
for (const fill of [0x00, 0xff]) for (const size of [16, 32, 47]) {
  const secret = new Uint8Array(32).fill(fill || 1), nonce = new Uint8Array(24).fill(fill), theirs = nacl.box.keyPair(), message = new Uint8Array(size).fill(fill);
  boxes.push({ secret: b64(secret), nonce: b64(nonce), theirPublic: b64(theirs.publicKey), message: b64(message),
    publicKey: b64(nacl.box.keyPair.fromSecretKey(secret).publicKey), boxed: b64(nacl.box(message, nonce, theirs.publicKey, secret)) });
}

const alice = key(), bob = key(), old = key();
const alicePublic = derivePublicKeyFromSeed(alice), bobPublic = derivePublicKeyFromSeed(bob);
const messages = ["Привет! 👋", "a", "Строка\nс переносом и \"кавычками\"", "x".repeat(5000)].map((text) => {
  drawn.length = 0;
  const enc2 = encryptMessage(text, bobPublic, alicePublic);
  const random = b64(Uint8Array.from(drawn));
  return { text, enc2, random, enc1: encryptMessage(text, bobPublic) };
});

await saveIdentitySeed(old, "alice-id");
await saveIdentitySeed(alice, "alice-id");
const receiver = pairKeys(), approver = pairKeys(), receiverNonce = b64(key()), approverNonce = b64(key());
const flow: PairView = { id: "12345678-1234-4321-8123-123456789abc", kind: "keys", state: "approved",
  receiver_public_key: receiver.publicKey, approver_public_key: approver.publicKey, account_public_key: alicePublic,
  account: { id: "alice-id", username: "alice", display_name: "Алиса", avatar_url: null },
  device_name: "Телефон \"Мой\" · Android\\1\t/ конец", created_at: "2026-11-05T12:00:00Z", expires_at: "2026-11-05T12:05:00Z", transferred_keys: true,
  commitment: await commitNonce(receiver.publicKey, receiverNonce), approver_nonce: approverNonce, receiver_nonce: receiverNonce };

const file = nacl.randomBytes(3000), sealedFile = encryptFile(file);
const prf = key();
console.log(JSON.stringify({
  boxes, messages,
  alice: { seed: b64(alice), publicKey: alicePublic }, bob: { seed: b64(bob), publicKey: bobPublic }, old: { seed: b64(old), publicKey: derivePublicKeyFromSeed(old) },
  archive: sealArchive("alice-id", alice, new Map([[derivePublicKeyFromSeed(old), old]])),
  backup: { password: "пароль Alice 1", blob: await encryptBackup(alice, "пароль Alice 1") },
  transfer: { flow, receiverSeed: b64(receiver.secretKey), receiverNonce, secretLength: receiverSecret().length,
    binding: await pairBinding(flow), number: await keyNumber(flow), box: await sealDeviceKeys(flow, approver) },
  passkey: { salt: b64(await prfSalt()), prf: b64(prf), userId: "alice-id", blob: await sealSeed(alice, prf, "alice-id") },
  fingerprint: await computeFingerprint(alicePublic, bobPublic),
  file: { plain: b64(file), key: sealedFile.key, blob: b64(sealedFile.blob) },
}, null, 1));
