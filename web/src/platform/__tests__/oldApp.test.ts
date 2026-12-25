/**
 * Новое приложение для Android ставится поверх прежнего и забирает вход и ключи из хранилища сайта
 * (native/android/src/main/assets/old-app.js). Пишем хранилище настоящим кодом сайта и читаем тем самым
 * файлом: формат на сайте изменили — проверка упадёт здесь, а не у людей после обновления.
 */
import { IDBFactory } from "fake-indexeddb";
import nacl from "tweetnacl";
import { encodeBase64 } from "tweetnacl-util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import source from "../../../../native/android/src/main/assets/old-app.js?raw";

interface OldApp {
  token: string | null;
  user: { id: string } | null;
  keys: { seed: string; publicKey: string; account: string | null; current: boolean }[];
  locked: number;
  trusted: Record<string, { publicKey: string; verifiedAt?: string }> | null;
  pushAddress: string | null;
  theme: string | null;
}

const { read, forget } = new Function(`${source}; return { read: oldAppRead, forget: oldAppForget };`)() as {
  read: () => Promise<OldApp>;
  forget: () => Promise<unknown>;
};

beforeEach(() => { vi.resetModules(); vi.stubGlobal("indexedDB", new IDBFactory()); localStorage.clear(); });
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

it("reads the sign-in, all keys and checked codes written by the site", async () => {
  const crypto = await import("../../crypto/webcrypto");
  const { writeBackup } = await import("../../auth/sessionBackup");
  const { useAuthStore } = await import("../../store/auth");
  const { markPeerVerified, resolvePeerTrust } = await import("../../crypto/trust");
  const { cachePrefs } = await import("../../styles/themes");
  const [bob, stray, older, alice] = Array.from({ length: 4 }, () => nacl.randomBytes(32));
  await crypto.saveIdentitySeed(bob, "bob");
  await crypto.saveIdentitySeed(stray);
  await crypto.importDeviceIdentities("alice", alice, [older]);
  useAuthStore.setState({ token: "token-1", user: { id: "alice", username: "alice", display_name: "Алиса" } as never });
  await writeBackup("token-1");
  const mine = crypto.derivePublicKeyFromSeed(alice), peer = crypto.derivePublicKeyFromSeed(bob);
  await resolvePeerTrust("bob", mine, peer);
  await markPeerVerified("bob", mine);
  cachePrefs({ mode: "light", light: "pulsar", dark: null });

  const old = await read();
  expect(old).toMatchObject({ token: "token-1", user: { id: "alice" }, locked: 0, theme: "light" });
  expect(old.trusted?.bob).toMatchObject({ publicKey: peer, verifiedAt: expect.any(String) });
  const key = (seed: Uint8Array, account: string | null, current: boolean) =>
    ({ seed: encodeBase64(seed), publicKey: crypto.derivePublicKeyFromSeed(seed), account, current });
  expect(old.keys[0]).toEqual(key(alice, "alice", true));
  expect(old.keys).toHaveLength(4);
  expect(old.keys).toEqual(expect.arrayContaining([key(older, "alice", false), key(stray, null, false), key(bob, "bob", false)]));

  await forget();
  expect(localStorage.length).toBe(0);
  expect(await read()).toMatchObject({ token: null, user: null, keys: [], trusted: null });
});

it("takes the spare copy of the sign-in and leaves an empty storage empty", async () => {
  expect(await read()).toEqual({ token: null, user: null, keys: [], locked: 0, trusted: null, pushAddress: null, theme: null });
  expect(await indexedDB.databases()).toEqual([]);
  const { writeBackup } = await import("../../auth/sessionBackup");
  await writeBackup("token-2");
  expect((await read()).token).toBe("token-2");
});
