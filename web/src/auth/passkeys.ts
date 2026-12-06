/**
 * Ключи доступа (WebAuthn): вход по Face ID, отпечатку или Windows Hello — без звонка и пароля.
 * Если браузер умеет PRF, тот же ключ доступа хранит ключ переписки (см. crypto/passkeyBackup.ts):
 * новое устройство открывает старые личные сообщения одним касанием.
 *
 * Где работает:
 * - браузер и PWA — navigator.credentials;
 * - приложение для Android — нативный модуль QuazarPasskeys (Credential Manager), WebView сам WebAuthn не умеет;
 * - приложение для компьютера — через системный браузер (auth/desktopPasskey.ts): его страница не на quazar-msg.ru.
 *
 * Секрет PRF никогда не уходит на сервер: ответы сериализуем сами и clientExtensionResults отправляем пустым.
 */
import { passkeysApi, type Passkey, type ProofBody } from "../api/passkeys";
import { currentDeviceName } from "../components/devices/PairWidgets";
import { openSeed, prfSalt, sealSeed } from "../crypto/passkeyBackup";
import { derivePublicKeyFromSeed, getIdentitySeed } from "../crypto/webcrypto";
import { inAndroidApp } from "../platform/android";
import { desktop } from "../platform/desktop";
import { inIosApp } from "../platform/ios";
import { useE2EStore } from "../store/e2e";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Нативный модуль приложения для Android: запрос и ответ — WebAuthn JSON (base64url). */
interface NativePasskeys {
  available(): Promise<{ available: boolean }>;
  create(options: { requestJson: string }): Promise<{ responseJson: string }>;
  get(options: { requestJson: string }): Promise<{ responseJson: string }>;
}

function nativePasskeys(): NativePasskeys | undefined {
  if (!inAndroidApp()) return undefined;
  const cap = (window as unknown as { Capacitor?: { Plugins?: { QuazarPasskeys?: NativePasskeys } } }).Capacitor;
  return cap?.Plugins?.QuazarPasskeys;
}

function browserWebAuthn(): boolean {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" &&
    !!navigator.credentials && window.isSecureContext;
}

/**
 * Можно добавлять ключ и входить прямо здесь. В приложении для компьютера — нет (вход через браузер,
 * см. desktopPasskey.ts), в iOS-обёртке — пока нет (нужны associated domains с Team ID Apple).
 */
export function passkeysSupported(): boolean {
  if (typeof window === "undefined" || desktop() || inIosApp()) return false;
  if (inAndroidApp()) return !!nativePasskeys();
  return browserWebAuthn();
}

/** Есть ли встроенный Face ID / отпечаток / Windows Hello (а не только ключ на другом телефоне). */
export async function platformPasskeyAvailable(): Promise<boolean> {
  if (!passkeysSupported()) return false;
  const native = nativePasskeys();
  try {
    if (native) return (await native.available()).available;
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch { return false; }
}

/** Человек закрыл окно Face ID или передумал — это не ошибка, сообщать нечего. */
export function passkeyCancelled(err: unknown): boolean {
  if (err instanceof DOMException) return err.name === "NotAllowedError" || err.name === "AbortError";
  return (err as { code?: string } | null)?.code === "cancelled";
}

/** Ключей Quazar на этом телефоне нет (Android сообщает об этом отдельно). */
export function noPasskeys(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === "none";
}

export const fromB64u = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4)), (c) => c.charCodeAt(0));
export const toB64u = (buf: ArrayBuffer | ArrayBufferView) => {
  const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const descriptors = (list: Json[] | undefined) =>
  list?.map((item) => ({ ...item, id: fromB64u(item.id) })) as PublicKeyCredentialDescriptor[] | undefined;

interface Ceremony {
  /** Ответ для сервера — без секрета PRF. */
  json: Json;
  rawId: string;
  prf: Uint8Array | null;
  prfEnabled: boolean;
}

/** Ответ нативного модуля: вынимаем секрет PRF и вычищаем расширения, прежде чем слать серверу. */
function fromNative(responseJson: string): Ceremony {
  const json = JSON.parse(responseJson) as Json;
  const prf = json.clientExtensionResults?.prf;
  const first = prf?.results?.first;
  return {
    json: { ...json, clientExtensionResults: {} },
    rawId: json.rawId ?? json.id,
    prf: typeof first === "string" ? fromB64u(first) : null,
    prfEnabled: !!prf?.enabled || !!prf?.results,
  };
}

function browserPrf(credential: PublicKeyCredential) {
  const prf = (credential.getClientExtensionResults() as { prf?: { enabled?: boolean; results?: { first?: BufferSource } } }).prf;
  const first = prf?.results?.first;
  return {
    prf: first ? new Uint8Array(first instanceof ArrayBuffer ? first : (first as ArrayBufferView).buffer.slice(0)) : null,
    prfEnabled: !!prf?.enabled || !!prf?.results,
  };
}

async function createCredential(options: Json): Promise<Ceremony> {
  const salt = await prfSalt();
  const native = nativePasskeys();
  if (native) {
    const request = { ...options, extensions: { ...(options.extensions ?? {}), prf: { eval: { first: toB64u(salt) } } } };
    return fromNative((await native.create({ requestJson: JSON.stringify(request) })).responseJson);
  }
  const credential = await navigator.credentials.create({ publicKey: {
    ...options, challenge: fromB64u(options.challenge),
    user: { ...options.user, id: fromB64u(options.user.id) },
    excludeCredentials: descriptors(options.excludeCredentials),
    extensions: { prf: { eval: { first: salt } } },
  } as unknown as PublicKeyCredentialCreationOptions }) as PublicKeyCredential | null;
  if (!credential) throw new DOMException("Ключ доступа не создан", "NotAllowedError");
  const response = credential.response as AuthenticatorAttestationResponse;
  return {
    json: {
      id: credential.id, rawId: toB64u(credential.rawId), type: credential.type,
      response: { clientDataJSON: toB64u(response.clientDataJSON), attestationObject: toB64u(response.attestationObject),
        transports: response.getTransports?.() ?? [] },
      clientExtensionResults: {}, authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
    },
    rawId: toB64u(credential.rawId),
    ...browserPrf(credential),
  };
}

async function getCredential(options: Json, allow?: string[]): Promise<Ceremony> {
  const salt = await prfSalt();
  const allowList = allow ? allow.map((id) => ({ type: "public-key", id })) : options.allowCredentials;
  const native = nativePasskeys();
  if (native) {
    const request = { ...options, allowCredentials: allowList ?? [], extensions: { prf: { eval: { first: toB64u(salt) } } } };
    return fromNative((await native.get({ requestJson: JSON.stringify(request) })).responseJson);
  }
  const credential = await navigator.credentials.get({ publicKey: {
    ...options, challenge: fromB64u(options.challenge), allowCredentials: descriptors(allowList),
    extensions: { prf: { eval: { first: salt } } },
  } as PublicKeyCredentialRequestOptions }) as PublicKeyCredential | null;
  if (!credential) throw new DOMException("Ключ доступа не выбран", "NotAllowedError");
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    json: {
      id: credential.id, rawId: toB64u(credential.rawId), type: credential.type,
      response: { clientDataJSON: toB64u(response.clientDataJSON), authenticatorData: toB64u(response.authenticatorData),
        signature: toB64u(response.signature), userHandle: response.userHandle ? toB64u(response.userHandle) : null },
      clientExtensionResults: {}, authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
    },
    rawId: toB64u(credential.rawId),
    ...browserPrf(credential),
  };
}

/** Ключ переписки этого устройства — только если он и есть ключ аккаунта (переписка тут читается). */
async function accountSeed(): Promise<Uint8Array | null> {
  const e2e = useE2EStore.getState();
  if (e2e.status !== "ready" || !e2e.accountPublicKey) return null;
  const seed = await getIdentitySeed();
  return seed && derivePublicKeyFromSeed(seed) === e2e.accountPublicKey ? seed : null;
}

/**
 * Секрет PRF для уже существующего ключа доступа — ещё одно касание. Вызов берём у сервера, чтобы
 * знать его rpId; сервер этот ответ не проверяет: здесь нужен лишь секрет для шифрования копии.
 */
async function prfFor(credentialIds: string[]): Promise<{ id: string; prf: Uint8Array } | null> {
  const { options } = await passkeysApi.loginOptions();
  const found = await getCredential(options, credentialIds);
  return found.prf ? { id: found.rawId, prf: found.prf } : null;
}

/** Положить ключ переписки в ключ доступа (если умеет PRF). null — не получилось. */
export async function storeChatKey(passkey: Passkey, userId: string): Promise<Passkey | null> {
  const seed = await accountSeed();
  if (!seed) return null;
  const found = await prfFor([passkey.credential_id]);
  if (!found) return null;
  return passkeysApi.saveKeyBackup(passkey.id, await sealSeed(seed, found.prf, userId));
}

/**
 * Добавить ключ доступа. Без proof сервер пускает только свежий вход (до 15 минут) — иначе 403,
 * и нужно подтвердить звонком. Ключ переписки кладём сразу, если PRF пришёл при создании,
 * иначе — вторым касанием.
 */
export async function addPasskey(userId: string, proof?: ProofBody): Promise<Passkey> {
  const { challenge_id, options } = await passkeysApi.registerOptions(proof);
  const created = await createCredential(options);
  const seed = await accountSeed();
  const passkey = await passkeysApi.register({
    challenge_id, credential: created.json, name: currentDeviceName(),
    key_backup: seed && created.prf ? await sealSeed(seed, created.prf, userId) : null,
  });
  if (!passkey.key_backup && seed && created.prfEnabled) {
    try {
      return (await storeChatKey(passkey, userId)) ?? passkey;
    } catch (err) {
      if (!passkeyCancelled(err)) throw err;
    }
  }
  return passkey;
}

export interface PasskeySignIn {
  token: string;
  userId: string;
  /** Ключ переписки из ключа доступа; null — его там нет или PRF не поддерживается. */
  seed: Uint8Array | null;
}

/** Подтвердить ключом доступа: браузер сам предложит сохранённые ключи Quazar. */
export async function provePasskey(): Promise<{ challengeId: string; credential: Json; prf: Uint8Array | null }> {
  const { challenge_id, options } = await passkeysApi.loginOptions();
  const found = await getCredential(options);
  return { challengeId: challenge_id, credential: found.json, prf: found.prf };
}

/** Вход: браузер (или Android) сам предложит сохранённые ключи доступа Quazar. */
export async function signInWithPasskey(): Promise<PasskeySignIn> {
  const proof = await provePasskey();
  const result = await passkeysApi.login({ challenge_id: proof.challengeId, credential: proof.credential });
  const seed = proof.prf && result.key_backup ? await openSeed(result.key_backup, proof.prf, result.user_id) : null;
  return { token: result.access_token, userId: result.user_id, seed };
}

/** Уже вошли, но переписка тут не читается: достать ключ переписки из ключа доступа. */
export async function unlockWithPasskey(userId: string, passkeys: Passkey[]): Promise<Uint8Array | null> {
  const withKey = passkeys.filter((p) => p.key_backup);
  if (!withKey.length) return null;
  const found = await prfFor(withKey.map((p) => p.credential_id));
  const passkey = found && withKey.find((p) => p.credential_id === found.id);
  return found && passkey?.key_backup ? openSeed(passkey.key_backup, found.prf, userId) : null;
}
