import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openSeed, sealSeed } from "../../crypto/passkeyBackup";

vi.mock("../../api/passkeys", () => ({
  passkeysApi: { loginOptions: vi.fn(), login: vi.fn(), registerOptions: vi.fn(), register: vi.fn(), saveKeyBackup: vi.fn() },
}));
const e2e = vi.hoisted(() => ({ status: "ready", accountPublicKey: "" as string | null }));
vi.mock("../../store/e2e", () => ({ useE2EStore: { getState: () => e2e } }));
vi.mock("../../crypto/webcrypto", async (original) => ({
  ...(await original<typeof import("../../crypto/webcrypto")>()), getIdentitySeed: vi.fn(),
}));
const { passkeysApi } = await import("../../api/passkeys");
const { getIdentitySeed, derivePublicKeyFromSeed } = await import("../../crypto/webcrypto");
const { addPasskey, passkeyCancelled, signInWithPasskey } = await import("../passkeys");

const seed = new Uint8Array(32).map((_, i) => i + 1);
const prf = new Uint8Array(32).fill(7);
const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const buf = (bytes: number[]) => new Uint8Array(bytes).buffer;

function fakeCredential(kind: "create" | "get", prfResult: Uint8Array | null) {
  const response = kind === "create"
    ? { clientDataJSON: buf([1]), attestationObject: buf([2]), getTransports: () => ["internal"] }
    : { clientDataJSON: buf([1]), authenticatorData: buf([3]), signature: buf([4]), userHandle: buf([5]) };
  return {
    id: "AQID", rawId: buf([1, 2, 3]), type: "public-key", authenticatorAttachment: "platform", response,
    getClientExtensionResults: () => (prfResult ? { prf: { enabled: true, results: { first: prfResult.buffer } } } : {}),
  };
}

const credentials = { create: vi.fn(), get: vi.fn() };
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
  Object.defineProperty(navigator, "credentials", { value: credentials, configurable: true });
  e2e.status = "ready";
  e2e.accountPublicKey = derivePublicKeyFromSeed(seed);
  vi.mocked(getIdentitySeed).mockResolvedValue(seed);
  vi.mocked(passkeysApi.loginOptions).mockResolvedValue({ challenge_id: "c1", options: { challenge: b64u(new Uint8Array([9, 9])), rpId: "quazar-msg.ru" } });
  vi.mocked(passkeysApi.registerOptions).mockResolvedValue({ challenge_id: "r1", options: {
    challenge: b64u(new Uint8Array([8])), rp: { id: "quazar-msg.ru", name: "Quazar" },
    user: { id: b64u(new TextEncoder().encode("alice")), name: "alice", displayName: "Алиса" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }], excludeCredentials: [{ type: "public-key", id: "AQID" }],
  } });
});
afterEach(() => vi.unstubAllGlobals());

it("seals the chat key for one account and one passkey only", async () => {
  const blob = await sealSeed(seed, prf, "alice");
  expect(blob.startsWith("PKB1:")).toBe(true);
  expect(await openSeed(blob, prf, "alice")).toEqual(seed);
  expect(await openSeed(blob, prf, "bob")).toBeNull();
  expect(await openSeed(blob, new Uint8Array(32).fill(8), "alice")).toBeNull();
  expect(await openSeed("ENC_BACKUP:v1:xyz", prf, "alice")).toBeNull();
});

it("signs in and opens the chat key, never sending the PRF secret to the server", async () => {
  credentials.get.mockResolvedValue(fakeCredential("get", prf));
  vi.mocked(passkeysApi.login).mockResolvedValue({ access_token: "tok", user_id: "alice", passkey_id: "p1",
    key_backup: await sealSeed(seed, prf, "alice") });
  const result = await signInWithPasskey();
  expect(result).toEqual({ token: "tok", userId: "alice", seed });
  const publicKey = credentials.get.mock.calls[0][0].publicKey;
  expect(publicKey.extensions.prf.eval.first).toHaveLength(32);
  expect(new Uint8Array(publicKey.challenge)).toEqual(new Uint8Array([9, 9]));
  const sent = vi.mocked(passkeysApi.login).mock.calls[0][0];
  expect(sent.challenge_id).toBe("c1");
  expect(JSON.stringify(sent)).not.toContain("BwcHBw"); // base64 от байтов PRF (7,7,7…)
  expect((sent.credential as { clientExtensionResults: unknown }).clientExtensionResults).toEqual({});
  expect((sent.credential as { response: { userHandle: string } }).response.userHandle).toBe("BQ");
});

it("without PRF still signs in, just without the chat key", async () => {
  credentials.get.mockResolvedValue(fakeCredential("get", null));
  vi.mocked(passkeysApi.login).mockResolvedValue({ access_token: "tok", user_id: "alice", passkey_id: "p1", key_backup: "PKB1:x" });
  expect((await signInWithPasskey()).seed).toBeNull();
});

it("adding a passkey stores the chat key right away when PRF comes with creation", async () => {
  credentials.create.mockResolvedValue(fakeCredential("create", prf));
  vi.mocked(passkeysApi.register).mockImplementation(async (body) => ({ id: "p1", credential_id: "AQID", name: body.name,
    backed_up: true, key_backup: body.key_backup, created_at: "", last_used_at: null }));
  const added = await addPasskey("alice");
  expect(await openSeed(added.key_backup!, prf, "alice")).toEqual(seed);
  const publicKey = credentials.create.mock.calls[0][0].publicKey;
  expect(new TextDecoder().decode(publicKey.user.id)).toBe("alice");
  expect(new Uint8Array(publicKey.excludeCredentials[0].id)).toEqual(new Uint8Array([1, 2, 3]));
  const sent = vi.mocked(passkeysApi.register).mock.calls[0][0];
  expect((sent.credential as { clientExtensionResults: unknown }).clientExtensionResults).toEqual({});
  expect(passkeysApi.saveKeyBackup).not.toHaveBeenCalled();
});

it("does not store a chat key that is not the account key", async () => {
  e2e.accountPublicKey = "другой ключ";
  credentials.create.mockResolvedValue(fakeCredential("create", prf));
  vi.mocked(passkeysApi.register).mockImplementation(async (body) => ({ id: "p1", credential_id: "AQID", name: body.name,
    backed_up: true, key_backup: body.key_backup, created_at: "", last_used_at: null }));
  expect((await addPasskey("alice")).key_backup).toBeNull();
});

it("treats a closed Face ID window as cancel, not as an error", () => {
  expect(passkeyCancelled(new DOMException("x", "NotAllowedError"))).toBe(true);
  expect(passkeyCancelled(new Error("network"))).toBe(false);
});

it("inside the Android app goes through the native module and strips the PRF secret", async () => {
  const native = { available: vi.fn(async () => ({ available: true })), create: vi.fn(), get: vi.fn() };
  vi.stubGlobal("Capacitor", { getPlatform: () => "android", Plugins: { QuazarPasskeys: native } });
  native.get.mockResolvedValue({ responseJson: JSON.stringify({ id: "AQID", rawId: "AQID", type: "public-key",
    response: { clientDataJSON: "AQ", authenticatorData: "Aw", signature: "BA", userHandle: "BQ" },
    clientExtensionResults: { prf: { results: { first: b64u(prf) } } } }) });
  vi.mocked(passkeysApi.login).mockResolvedValue({ access_token: "tok", user_id: "alice", passkey_id: "p1",
    key_backup: await sealSeed(seed, prf, "alice") });
  const { passkeysSupported } = await import("../passkeys");
  expect(passkeysSupported()).toBe(true);
  expect((await signInWithPasskey()).seed).toEqual(seed);
  const request = JSON.parse(native.get.mock.calls[0][0].requestJson);
  expect(request.challenge).toBe(b64u(new Uint8Array([9, 9])));
  expect(request.extensions.prf.eval.first).toMatch(/^[\w-]{43}$/);
  expect(credentials.get).not.toHaveBeenCalled();
  const sent = vi.mocked(passkeysApi.login).mock.calls[0][0];
  expect((sent.credential as { clientExtensionResults: unknown }).clientExtensionResults).toEqual({});
  expect(JSON.stringify(sent)).not.toContain(b64u(prf));
});
