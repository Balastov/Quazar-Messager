import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let vault: typeof import("../vault");
beforeEach(async () => { vi.resetModules(); vi.stubGlobal("indexedDB", new IDBFactory()); vault = await import("../vault"); });
afterEach(() => vi.unstubAllGlobals());

async function rawRecords(): Promise<any[]> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("quazar-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("snapshots"), request = transaction.objectStore("snapshots").getAll();
    transaction.oncomplete = () => { database.close(); resolve(request.result); }; transaction.onerror = () => reject(transaction.error);
  });
}

it("keeps the saved chat list encrypted and reads it back for the same account only", async () => {
  const chats = [{ id: "c1", name: "Бухгалтерия — секретный проект" }];
  await vault.saveSnapshot("alice", "chats", chats);
  const [record] = await rawRecords();
  expect(record.value).toBeUndefined();
  expect(new TextDecoder().decode(record.ciphertext)).not.toContain("секретный");
  expect((await vault.loadSnapshot("alice", "chats"))?.value).toEqual(chats);
  expect(await vault.loadSnapshot("bob", "chats")).toBeNull();
});

it("writes only the latest of frequent updates", async () => {
  vault.saveSnapshotSoon("alice", "chats", ["old"]);
  vault.saveSnapshotSoon("alice", "chats", ["new"]);
  await vault.flushSnapshots();
  expect((await vault.loadSnapshot("alice", "chats"))?.value).toEqual(["new"]);
  expect(await rawRecords()).toHaveLength(1);
});

it("forgets everything on logout, including a save that was still pending", async () => {
  await vault.saveSnapshot("alice", "chats", ["kept"]);
  vault.saveSnapshotSoon("alice", "chats", ["late"], 10);
  await vault.clearOfflineData();
  await new Promise(resolve => setTimeout(resolve, 50));
  await vault.flushSnapshots();
  expect(await rawRecords()).toHaveLength(0);
  expect(await vault.loadSnapshot("alice", "chats")).toBeNull();
});

it("drops a save that was mid-encryption when the account logged out", async () => {
  const saving = vault.saveSnapshot("alice", "chats", ["in flight"]);
  await vault.clearOfflineData();
  await saving;
  expect(await rawRecords()).toHaveLength(0);
});
