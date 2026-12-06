import nacl from "tweetnacl";
import { beforeEach, expect, it, vi } from "vitest";
import { sealSeed } from "../../crypto/passkeyBackup";

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
  clear: () => memory.clear(),
});

vi.mock("../../api/passkeys", () => ({
  passkeysApi: { desktopApprove: vi.fn(), desktopSeed: vi.fn(), desktopExchange: vi.fn() },
}));
vi.mock("../passkeys", async (original) => ({ ...(await original<typeof import("../passkeys")>()), provePasskey: vi.fn() }));
const bridge = vi.hoisted(() => ({ openAuth: vi.fn(async (_url: string) => {}), serverOrigin: "https://quazar-msg.ru" }));
vi.mock("../../platform/desktop", () => ({ desktop: () => bridge, publicOrigin: () => "https://quazar-msg.ru" }));
const { passkeysApi } = await import("../../api/passkeys");
const { provePasskey, toB64u } = await import("../passkeys");
const { approveDesktopLogin, finishDesktopPasskeyLogin, openForApp, sealForApp, startDesktopPasskeyLogin } = await import("../desktopPasskey");

const seed = new Uint8Array(32).map((_, i) => i + 1);
const prf = new Uint8Array(32).fill(7);
beforeEach(() => { vi.clearAllMocks(); memory.clear(); });

it("seals the chat key so that only the app's temporary key opens it", () => {
  const app = nacl.box.keyPair();
  const sealed = sealForApp(seed, app.publicKey);
  expect(openForApp(sealed, app.secretKey)).toEqual(seed);
  expect(openForApp(sealed, nacl.box.keyPair().secretKey)).toBeNull();
});

it("the app, the browser and the app again: session and chat key arrive, the secret never leaves the app", async () => {
  await startDesktopPasskeyLogin();
  const url = new URL(bridge.openAuth.mock.calls[0][0]);
  expect(url.origin + url.pathname).toBe("https://quazar-msg.ru/passkey-desktop");
  const saved = JSON.parse(localStorage.getItem("quazar.desktop.passkey")!);
  expect(url.search).not.toContain(saved.verifier);
  expect(url.search).not.toContain(encodeURIComponent(saved.secret));

  // Браузер.
  vi.mocked(provePasskey).mockResolvedValue({ challengeId: "c1", credential: { id: "x" }, prf });
  vi.mocked(passkeysApi.desktopApprove).mockResolvedValue({ code: "c".repeat(32), user_id: "alice",
    key_backup: await sealSeed(seed, prf, "alice") });
  const back = await approveDesktopLogin(url.searchParams.get("challenge")!, url.searchParams.get("box")!);
  expect(back).toBe("quazar-desktop://auth/passkey#code=" + "c".repeat(32));
  const approveBody = vi.mocked(passkeysApi.desktopApprove).mock.calls[0][0];
  expect(atob(approveBody.box_key)).toHaveLength(32);
  const sealed = vi.mocked(passkeysApi.desktopSeed).mock.calls[0][1];

  // Снова приложение.
  vi.mocked(passkeysApi.desktopExchange).mockResolvedValue({ access_token: "tok", user_id: "alice", sealed_seed: sealed });
  const result = await finishDesktopPasskeyLogin("c".repeat(32));
  expect(result).toEqual({ token: "tok", userId: "alice", seed });
  const [, verifier] = vi.mocked(passkeysApi.desktopExchange).mock.calls[0];
  const digest = toB64u(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  expect(digest).toBe(url.searchParams.get("challenge"));
  expect(localStorage.getItem("quazar.desktop.passkey")).toBeNull();
});

it("a stale or foreign return does not sign in", async () => {
  await expect(finishDesktopPasskeyLogin("c".repeat(32))).rejects.toThrow(/устарел/);
  await expect(approveDesktopLogin("bad", "AA")).rejects.toThrow(/повреждена/);
  expect(provePasskey).not.toHaveBeenCalled();
});
