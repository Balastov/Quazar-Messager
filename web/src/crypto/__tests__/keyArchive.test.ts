import { IDBFactory } from "fake-indexeddb";
import nacl from "tweetnacl";
import { beforeEach, expect, it, vi } from "vitest";

// Сервер в памяти: хранит пакеты как есть, прочитать их не может.
const server = vi.hoisted(() => ({ archives: [] as { for_key: string; blob: string }[], accountKey: "" }));
vi.mock("../../api/client", () => ({ http: {
  get: vi.fn(async () => ({ data: [...server.archives].reverse() })),
  post: vi.fn(async (_url: string, body: { for_key: string; blob: string }) => {
    if (body.for_key !== server.accountKey) throw new Error("409");
    server.archives.push(body);
    return { data: null };
  }),
} }));
const { http } = await import("../../api/client");
const { openArchive, sealArchive, syncKeyArchive } = await import("../keyArchive");
const { derivePublicKeyFromSeed, importDeviceIdentities, loadLegacyIdentities, saveIdentitySeed } = await import("../webcrypto");

const seed = (n: number) => new Uint8Array(32).fill(n);
const k0 = seed(1), k1 = seed(2), k2 = seed(3);
const pub = derivePublicKeyFromSeed;
/** Отдельное устройство — своя IndexedDB. */
const device = () => vi.stubGlobal("indexedDB", new IDBFactory());

beforeEach(() => { server.archives = []; server.accountKey = pub(k2); vi.clearAllMocks(); });

it("only the holder of the account key opens the archive, and nobody else can forge one", () => {
  const blob = sealArchive("alice", k2, new Map([[pub(k1), k1]]));
  expect(blob.startsWith("KAR1:")).toBe(true);
  expect(openArchive(blob, "alice", k2)?.get(pub(k1))).toEqual(k1);
  expect(openArchive(blob, "alice", k1)).toBeNull();
  expect(openArchive(blob, "bob", k2)).toBeNull();
  // Сервер знает только открытый ключ аккаунта: запечатать «на него» своим ключом не получится.
  const forger = nacl.box.keyPair();
  const nonce = nacl.randomBytes(24);
  const fake = nacl.box(new TextEncoder().encode(JSON.stringify({ v: 1, user_id: "alice", keys: [] })), nonce,
    nacl.box.keyPair.fromSecretKey(k2).publicKey, forger.secretKey);
  const raw = new Uint8Array(24 + fake.length); raw.set(nonce); raw.set(fake, 24);
  expect(openArchive("KAR1:" + btoa(String.fromCharCode(...raw)), "alice", k2)).toBeNull();
});

it("the old laptop shares its old keys once it has the new one; the new phone opens old messages", async () => {
  // Ноутбук: был K0, потом K1, и через «Это вы входите?» получил новый K2.
  device();
  await importDeviceIdentities("alice", k1, [k0]);
  await importDeviceIdentities("alice", k2, []);
  expect(await syncKeyArchive("alice")).toBe(0);
  expect(server.archives).toHaveLength(1);
  expect(server.archives[0].for_key).toBe(pub(k2));
  expect(server.archives[0].blob).not.toContain(btoa(String.fromCharCode(...k1)).slice(0, 20));
  // Второй раз класть нечего.
  await syncKeyArchive("alice");
  expect(server.archives).toHaveLength(1);

  // Телефон: вошёл по звонку и получил только K2.
  device();
  await saveIdentitySeed(k2, "alice");
  expect(await syncKeyArchive("alice")).toBe(2);
  expect((await loadLegacyIdentities()).map((k) => k.publicKey).sort()).toEqual([pub(k0), pub(k1)].sort());
  expect(server.archives).toHaveLength(1);
  expect(await syncKeyArchive("alice")).toBe(0);
});

it("does not share keys of another account or upload for a stale account key", async () => {
  device();
  await importDeviceIdentities("bob", k1, [k0]);
  await importDeviceIdentities("alice", k2, []);
  await syncKeyArchive("alice");
  expect(http.post).not.toHaveBeenCalled();
  server.accountKey = pub(seed(9));
  device();
  await importDeviceIdentities("alice", k1, []);
  await importDeviceIdentities("alice", k2, []);
  await expect(syncKeyArchive("alice")).rejects.toThrow("409");
});
