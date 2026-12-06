import axios from "axios";
import { http } from "./client";
import { clientName } from "../platform/clientName";

const anonymous = axios.create({ baseURL: "/api", headers: { "X-Quazar-Client": clientName() } });

export interface Passkey {
  id: string;
  credential_id: string;
  name: string;
  /** Синхронизируется между устройствами (iCloud, Google) — переживёт потерю телефона. */
  backed_up: boolean;
  /** Ключ переписки, зашифрованный секретом этого ключа доступа (PKB1:…). */
  key_backup: string | null;
  created_at: string;
  last_used_at: string | null;
}

export interface PasskeyOptions {
  challenge_id: string;
  options: Record<string, unknown>;
}

export interface PasskeyLogin {
  access_token: string;
  user_id: string;
  passkey_id: string;
  key_backup: string | null;
}

export type ProofBody = { password?: string; reauth_code?: string; phone_proof?: string };

export const passkeysApi = {
  list: () => http.get<Passkey[]>("/auth/passkeys").then((r) => r.data),
  registerOptions: (proof: ProofBody = {}) =>
    http.post<PasskeyOptions>("/auth/passkeys/register/options", proof).then((r) => r.data),
  register: (body: { challenge_id: string; credential: unknown; name: string; key_backup: string | null }) =>
    http.post<Passkey>("/auth/passkeys/register", body).then((r) => r.data),
  loginOptions: () => anonymous.post<PasskeyOptions>("/auth/passkeys/login/options").then((r) => r.data),
  login: (body: { challenge_id: string; credential: unknown }) =>
    anonymous.post<PasskeyLogin>("/auth/passkeys/login", body).then((r) => r.data),
  // Приложение для компьютера входит через системный браузер (auth/desktopPasskey.ts).
  desktopApprove: (body: { challenge_id: string; credential: unknown; challenge: string; box_key: string }) =>
    anonymous.post<{ code: string; user_id: string; key_backup: string | null }>("/auth/passkeys/desktop/approve", body).then((r) => r.data),
  desktopSeed: (code: string, sealedSeed: string) =>
    anonymous.post("/auth/passkeys/desktop/seed", { code, sealed_seed: sealedSeed }),
  desktopExchange: (code: string, verifier: string) =>
    anonymous.post<{ access_token: string; user_id: string; sealed_seed: string | null }>("/auth/passkeys/desktop/exchange", { code, verifier }).then((r) => r.data),
  saveKeyBackup: (id: string, keyBackup: string | null) =>
    http.put<Passkey>(`/auth/passkeys/${id}/key-backup`, { key_backup: keyBackup }).then((r) => r.data),
  remove: (id: string) => http.delete(`/auth/passkeys/${id}`),
};
