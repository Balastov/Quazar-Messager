/**
 * Ключи доступа (WebAuthn): вход по Face ID, отпечатку или Windows Hello — без звонка и пароля.
 * Если браузер умеет PRF, тот же ключ доступа хранит ключ переписки (см. crypto/passkeyBackup.ts):
 * новое устройство открывает старые личные сообщения одним касанием.
 *
 * Секрет PRF никогда не уходит на сервер: ответы браузера сериализуем сами и clientExtensionResults
 * отправляем пустым.
 */
import { passkeysApi, type Passkey, type ProofBody } from "../api/passkeys";
import { currentDeviceName } from "../components/devices/PairWidgets";
import { openSeed, prfSalt, sealSeed } from "../crypto/passkeyBackup";
import { derivePublicKeyFromSeed, getIdentitySeed } from "../crypto/webcrypto";
import { inAndroidApp } from "../platform/android";
import { desktop } from "../platform/desktop";
import { inIosApp } from "../platform/ios";
import { useE2EStore } from "../store/e2e";

/**
 * Сайт и PWA в браузере. Приложение для компьютера открывает сайт не с quazar-msg.ru, а обёртки
 * Android/iOS пока не умеют WebAuthn в WebView — там кнопок нет.
 */
export function passkeysSupported(): boolean {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" &&
    !!navigator.credentials && window.isSecureContext && !desktop() && !inAndroidApp() && !inIosApp();
}

/** Есть ли встроенный Face ID / отпечаток / Windows Hello (а не только ключ на другом телефоне). */
export async function platformPasskeyAvailable(): Promise<boolean> {
  if (!passkeysSupported()) return false;
  try { return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { return false; }
}

/** Человек закрыл окно Face ID или передумал — это не ошибка, сообщать нечего. */
export function passkeyCancelled(err: unknown): boolean {
  return err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "AbortError");
}

const fromB64u = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4)), (c) => c.charCodeAt(0));
const toB64u = (buf: ArrayBuffer | ArrayBufferView) => {
  const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const descriptors = (list: Json[] | undefined) =>
  list?.map((item) => ({ ...item, id: fromB64u(item.id) })) as PublicKeyCredentialDescriptor[] | undefined;

async function prfExtension() {
  return { prf: { eval: { first: await prfSalt() } } } as AuthenticationExtensionsClientInputs;
}

function prfOutput(credential: PublicKeyCredential): BufferSource | null {
  const prf = (credential.getClientExtensionResults() as { prf?: { results?: { first?: BufferSource } } }).prf;
  return prf?.results?.first ?? null;
}

function prfEnabled(credential: PublicKeyCredential): boolean {
  const prf = (credential.getClientExtensionResults() as { prf?: { enabled?: boolean; results?: unknown } }).prf;
  return !!prf?.enabled || !!prf?.results;
}

function registrationJson(credential: PublicKeyCredential) {
  const response = credential.response as AuthenticatorAttestationResponse;
  return {
    id: credential.id, rawId: toB64u(credential.rawId), type: credential.type,
    response: { clientDataJSON: toB64u(response.clientDataJSON), attestationObject: toB64u(response.attestationObject),
      transports: response.getTransports?.() ?? [] },
    clientExtensionResults: {}, authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
  };
}

function authenticationJson(credential: PublicKeyCredential) {
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    id: credential.id, rawId: toB64u(credential.rawId), type: credential.type,
    response: { clientDataJSON: toB64u(response.clientDataJSON), authenticatorData: toB64u(response.authenticatorData),
      signature: toB64u(response.signature), userHandle: response.userHandle ? toB64u(response.userHandle) : null },
    clientExtensionResults: {}, authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
  };
}

async function ask(options: Json, allow?: string[]): Promise<PublicKeyCredential> {
  const credential = await navigator.credentials.get({ publicKey: {
    ...options, challenge: fromB64u(options.challenge),
    allowCredentials: allow ? allow.map((id) => ({ type: "public-key" as const, id: fromB64u(id) })) : descriptors(options.allowCredentials),
    extensions: await prfExtension(),
  } as PublicKeyCredentialRequestOptions });
  if (!credential) throw new DOMException("Ключ доступа не выбран", "NotAllowedError");
  return credential as PublicKeyCredential;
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
async function prfFor(credentialIds: string[]): Promise<{ id: string; prf: BufferSource } | null> {
  const { options } = await passkeysApi.loginOptions();
  const credential = await ask(options, credentialIds);
  const prf = prfOutput(credential);
  return prf ? { id: toB64u(credential.rawId), prf } : null;
}

/** Положить ключ переписки в ключ доступа (если браузер умеет PRF). null — не получилось. */
export async function storeChatKey(passkey: Passkey, userId: string): Promise<Passkey | null> {
  const seed = await accountSeed();
  if (!seed) return null;
  const found = await prfFor([passkey.credential_id]);
  if (!found) return null;
  return passkeysApi.saveKeyBackup(passkey.id, await sealSeed(seed, found.prf, userId));
}

/**
 * Добавить ключ доступа. Без proof сервер пускает только свежий вход (до 15 минут) — иначе 403,
 * и нужно подтвердить звонком. Ключ переписки кладём сразу, если браузер отдал PRF при создании,
 * иначе — вторым касанием.
 */
export async function addPasskey(userId: string, proof?: ProofBody): Promise<Passkey> {
  const { challenge_id, options } = await passkeysApi.registerOptions(proof);
  const credential = await navigator.credentials.create({ publicKey: {
    ...options, challenge: fromB64u(options.challenge as string),
    user: { ...(options.user as Json), id: fromB64u((options.user as Json).id) },
    excludeCredentials: descriptors(options.excludeCredentials as Json[] | undefined),
    extensions: await prfExtension(),
  } as unknown as PublicKeyCredentialCreationOptions }) as PublicKeyCredential | null;
  if (!credential) throw new DOMException("Ключ доступа не создан", "NotAllowedError");
  const seed = await accountSeed();
  const prf = prfOutput(credential);
  const passkey = await passkeysApi.register({
    challenge_id, credential: registrationJson(credential), name: currentDeviceName(),
    key_backup: seed && prf ? await sealSeed(seed, prf, userId) : null,
  });
  if (!passkey.key_backup && seed && prfEnabled(credential)) {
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
  /** Ключ переписки из ключа доступа; null — его там нет или браузер не умеет PRF. */
  seed: Uint8Array | null;
}

/** Вход: браузер сам предложит сохранённые ключи доступа Quazar. */
export async function signInWithPasskey(): Promise<PasskeySignIn> {
  const { challenge_id, options } = await passkeysApi.loginOptions();
  const credential = await ask(options);
  const result = await passkeysApi.login({ challenge_id, credential: authenticationJson(credential) });
  const prf = prfOutput(credential);
  const seed = prf && result.key_backup ? await openSeed(result.key_backup, prf, result.user_id) : null;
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
