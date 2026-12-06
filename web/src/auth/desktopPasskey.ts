/**
 * Вход в приложение для компьютера ключом доступа. Страница приложения не на quazar-msg.ru, поэтому
 * WebAuthn работает в системном браузере:
 *
 * 1. Приложение: секрет verifier и временная пара X25519 → открывает в браузере
 *    /passkey-desktop?challenge=SHA-256(verifier)&box=<открытый ключ>.
 * 2. Браузер: Face ID / Touch ID / Windows Hello → сервер даёт одноразовый код. Если ключ доступа
 *    хранит ключ переписки, браузер открывает его секретом PRF и запечатывает на ключ приложения.
 *    Затем — ссылка quazar-desktop://auth/passkey#code=….
 * 3. Приложение: код + verifier → сеанс и запечатанный ключ переписки, который открывает только оно.
 *
 * Перехваченный код без verifier бесполезен, ключ переписки по дороге не виден ни серверу, ни ссылке.
 */
import nacl from "tweetnacl";
import { passkeysApi } from "../api/passkeys";
import { openSeed } from "../crypto/passkeyBackup";
import { desktop, publicOrigin } from "../platform/desktop";
import { fromB64u, provePasskey, toB64u } from "./passkeys";

const KEY = "quazar.desktop.passkey";
const LIFETIME_MS = 30 * 60_000;
export const DESKTOP_RETURN = "quazar-desktop://auth/passkey";

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function sha256b64u(text: string): Promise<string> {
  return toB64u(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/** Запечатать ключ переписки на открытый ключ приложения: эфемерный ключ + nonce + box. */
export function sealForApp(seed: Uint8Array, appPublicKey: Uint8Array): string {
  const sender = nacl.box.keyPair();
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const box = nacl.box(seed, nonce, appPublicKey, sender.secretKey);
  const out = new Uint8Array(32 + nonce.length + box.length);
  out.set(sender.publicKey); out.set(nonce, 32); out.set(box, 32 + nonce.length);
  return toB64(out);
}

export function openForApp(sealed: string, appSecretKey: Uint8Array): Uint8Array | null {
  try {
    const raw = fromB64(sealed);
    const seed = nacl.box.open(raw.slice(56), raw.slice(32, 56), raw.slice(0, 32), appSecretKey);
    return seed && seed.length === 32 ? seed : null;
  } catch { return null; }
}

/** Шаг 1, в приложении: открыть браузер. */
export async function startDesktopPasskeyLogin(): Promise<void> {
  const bridge = desktop();
  if (!bridge) throw new Error("Только в приложении для компьютера");
  const verifier = toB64u(crypto.getRandomValues(new Uint8Array(32)));
  const box = nacl.box.keyPair();
  // Переживает перезапуск, если ОС откроет возврат уже в новом процессе (как вход через Яндекс).
  localStorage.setItem(KEY, JSON.stringify({ verifier, secret: toB64(box.secretKey), expires: Date.now() + LIFETIME_MS }));
  const params = new URLSearchParams({ challenge: await sha256b64u(verifier), box: toB64u(box.publicKey) });
  await bridge.openAuth(`${publicOrigin()}/passkey-desktop?${params}`);
}

/** Шаг 3, в приложении: обменять код на сеанс и ключ переписки. */
export async function finishDesktopPasskeyLogin(code: string): Promise<{ token: string; userId: string; seed: Uint8Array | null }> {
  let saved: { verifier?: string; secret?: string; expires?: number } | null = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? "null"); } catch { /* испорчено */ }
  if (!saved?.verifier || !saved.secret || !saved.expires || saved.expires < Date.now()) {
    throw new Error("Вход устарел — нажмите «Войти по Face ID или отпечатку» ещё раз");
  }
  const result = await passkeysApi.desktopExchange(code, saved.verifier);
  localStorage.removeItem(KEY);
  const seed = result.sealed_seed ? openForApp(result.sealed_seed, fromB64(saved.secret)) : null;
  return { token: result.access_token, userId: result.user_id, seed };
}

/** Шаг 2, в браузере: подтвердить вход и вернуть код в приложение. Возвращает ссылку возврата. */
export async function approveDesktopLogin(challenge: string, box: string): Promise<string> {
  const appKey = fromB64u(box);
  if (!/^[\w-]{43}$/.test(challenge) || appKey.length !== 32) throw new Error("Ссылка повреждена — начните вход в приложении заново");
  const proof = await provePasskey();
  const approved = await passkeysApi.desktopApprove({ challenge_id: proof.challengeId, credential: proof.credential,
    challenge, box_key: toB64(appKey) });
  if (proof.prf && approved.key_backup) {
    const seed = await openSeed(approved.key_backup, proof.prf, approved.user_id);
    if (seed) await passkeysApi.desktopSeed(approved.code, sealForApp(seed, appKey));
  }
  return `${DESKTOP_RETURN}#code=${encodeURIComponent(approved.code)}`;
}
