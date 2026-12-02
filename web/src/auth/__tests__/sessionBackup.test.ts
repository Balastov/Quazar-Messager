/**
 * Браузер стёр вход в localStorage («прежний вход потерян на устройстве, сервер его не завершал»):
 * вход восстанавливается из копии в IndexedDB, а пропажа уходит в журнал входов.
 */
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StorageReport } from "../../api/devices";

const memory = new Map<string, string>();
const storage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
  key: (i: number) => [...memory.keys()][i] ?? null,
  get length() { return memory.size; },
};
vi.stubGlobal("localStorage", storage);

const me = vi.fn();
const hasKey = vi.fn();
vi.mock("../../api/users", () => ({ usersApi: { me: () => me() } }));
vi.mock("../../crypto/keys", () => ({ loadKeys: () => hasKey() }));
vi.mock("../../api/devices", () => ({ devicesApi: { storageReport: vi.fn() } }));
vi.mock("../../api/client", () => ({
  http: { delete: vi.fn().mockResolvedValue({}), defaults: { headers: { common: {} } }, interceptors: { response: { use: vi.fn() } } },
  setAuthToken: vi.fn(),
}));
vi.mock("../../ws/socket", () => ({ socket: { connect: vi.fn(), disconnect: vi.fn(), on: vi.fn(() => () => {}), onStatus: vi.fn(() => () => {}) } }));
vi.mock("../../notifications/push", () => ({ ensurePushSubscription: vi.fn(), dropPushSubscription: vi.fn() }));
vi.mock("../../notifications/delivery", () => ({ setNotificationUser: vi.fn() }));
vi.mock("../../platform/androidPush", () => ({ dropAndroidPush: vi.fn(), syncAndroidPush: vi.fn() }));
const stub = (extra = {}) => ({ getState: () => ({ reset: vi.fn(), ...extra }), setState: vi.fn(), subscribe: vi.fn() });
vi.mock("../../store/e2e", () => ({ useE2EStore: stub({ sync: vi.fn(), reset: vi.fn() }) }));
vi.mock("../../store/stars", () => ({ useStarsStore: stub() }));
vi.mock("../../notifications/levels", () => ({ useNotifyStore: stub() }));
vi.mock("../../store/admin", () => ({ useAdminStore: stub() }));
vi.mock("../../store/voice", () => ({ useVoiceStore: stub({ leave: vi.fn() }) }));
vi.mock("../../store/doors", () => ({ useDoorsStore: stub() }));
vi.mock("../../store/wallpaper", () => ({ useWallpaperStore: stub({ load: vi.fn(), reset: vi.fn() }) }));
vi.mock("../../store/unread", () => ({ useUnreadStore: stub({ replace: vi.fn() }) }));

const USER = { id: "u-sergey", username: "SergeyDmitrienko" };
const tick = () => new Promise((r) => setTimeout(r, 20));

async function fresh() {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  const auth = await import("../../store/auth");
  const backup = await import("../sessionBackup");
  return { auth, backup };
}

beforeEach(() => {
  memory.clear();
  me.mockReset().mockResolvedValue(USER);
  hasKey.mockReset().mockResolvedValue(null);
});
afterEach(() => vi.useRealTimers());

describe("запасная копия входа", () => {
  it("keeps a copy of the sign-in and restores it when the browser wiped localStorage", async () => {
    let { auth, backup } = await fresh();
    const reports: StorageReport[] = [];
    await backup.startSessionBackup(backup.takeSnapshot(), async (r) => void reports.push(r));
    await auth.useAuthStore.getState().setToken("token-1");
    await tick();
    expect(await backup.readBackup()).toBe("token-1");
    expect(reports.map((r) => r.kind)).toEqual(["empty"]); // первый вход в этом браузере
    reports.length = 0;

    // Браузер стёр localStorage, IndexedDB уцелел (тот же IDBFactory — новый запуск страницы).
    const idb = indexedDB;
    memory.clear();
    memory.set("quazar-draft:chat-1", "черновик");
    vi.resetModules();
    vi.stubGlobal("indexedDB", idb);
    hasKey.mockResolvedValue({ publicKey: "k" });
    auth = await import("../../store/auth");
    backup = await import("../sessionBackup");
    expect(auth.useAuthStore.getState().token).toBeNull();
    await backup.startSessionBackup(backup.takeSnapshot(), async (r) => void reports.push(r));
    await tick();
    expect(auth.useAuthStore.getState().token).toBe("token-1");
    expect(auth.useAuthStore.getState().user).toEqual(USER);
    expect(JSON.parse(memory.get("quazar-auth")!).state.token).toBe("token-1"); // localStorage снова с входом
    expect(reports).toEqual([{ kind: "restored", e2e_key: true, other_keys: 1, persisted: null }]);
  });

  it("logging out removes the copy, so «Выйти» really signs out", async () => {
    const { auth, backup } = await fresh();
    await backup.startSessionBackup(backup.takeSnapshot(), async () => undefined);
    await auth.useAuthStore.getState().setToken("token-1");
    await tick();
    auth.useAuthStore.getState().logout("button");
    await tick();
    expect(await backup.readBackup()).toBeNull();
  });

  it("reports a wiped sign-in after the next login when there was no copy", async () => {
    memory.set("quazar-draft:chat-1", "черновик");
    hasKey.mockResolvedValue({ publicKey: "k" });
    const { auth, backup } = await fresh();
    const reports: StorageReport[] = [];
    await backup.startSessionBackup(backup.takeSnapshot(), async (r) => void reports.push(r));
    expect(reports).toEqual([]); // до входа сообщать некому
    await auth.useAuthStore.getState().setToken("token-2");
    await tick();
    expect(reports).toEqual([{ kind: "lost", e2e_key: true, other_keys: 1, persisted: null }]);
  });

  it("an empty browser is reported as such, a normal start reports nothing", async () => {
    let { auth, backup } = await fresh();
    const reports: StorageReport[] = [];
    await backup.startSessionBackup(backup.takeSnapshot(), async (r) => void reports.push(r));
    await auth.useAuthStore.getState().setToken("token-3");
    await tick();
    expect(reports.map((r) => r.kind)).toEqual(["empty"]);

    // Следующий запуск с целым входом — без отчёта.
    const idb = indexedDB;
    vi.resetModules();
    vi.stubGlobal("indexedDB", idb);
    auth = await import("../../store/auth");
    backup = await import("../sessionBackup");
    await backup.startSessionBackup(backup.takeSnapshot(), async (r) => void reports.push(r));
    await tick();
    expect(reports).toHaveLength(1);
  });

  it("a copy the server no longer accepts is dropped together with the sign-in", async () => {
    let { auth, backup } = await fresh();
    await backup.startSessionBackup(backup.takeSnapshot(), async () => undefined);
    await auth.useAuthStore.getState().setToken("token-old");
    await tick();
    const idb = indexedDB;
    memory.clear();
    vi.resetModules();
    vi.stubGlobal("indexedDB", idb);
    me.mockRejectedValue(Object.assign(new Error("401"), { isAxiosError: true, response: { status: 401 } }));
    auth = await import("../../store/auth");
    backup = await import("../sessionBackup");
    await backup.startSessionBackup(backup.takeSnapshot(), async () => undefined);
    await tick();
    expect(auth.useAuthStore.getState().token).toBeNull();
    expect(await backup.readBackup()).toBeNull();
  });
});
