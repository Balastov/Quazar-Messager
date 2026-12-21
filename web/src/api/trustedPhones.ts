import { http } from "./client";

/** bot — код владельцу номера от Quazar_Admin_bot; call — звонок с доверенного номера; telegram — код в Telegram номера. */
export type TrustedMethod = "bot" | "call" | "telegram";

export interface TrustedPhone {
  id: string;
  phone: string;
  method: TrustedMethod;
  created_at: string;
  last_used_at: string | null;
  /** До этого момента номер не пускает в аккаунт: «карантин» 24 часа после добавления. */
  active_from: string;
}

export interface TrustedAttempt {
  method: TrustedMethod;
  token: string;
  /** Доверенный номер, который подтверждаем. */
  phone: string;
  /** Проверочный номер, на который звонят с доверенного (только call). */
  call_phone: string | null;
  expires_at: string;
  resend_at: string;
}

export type TrustedState = "pending" | "verified" | "expired" | "failed";
type Proof = { password?: string; phone_proof?: string; reauth_code?: string };

export const trustedPhonesApi = {
  list: () => http.get<TrustedPhone[]>("/users/me/trusted-phones").then(r => r.data),
  options: (phone: string) => http.post<{ methods: TrustedMethod[] }>("/users/me/trusted-phones/options", { phone }).then(r => r.data.methods),
  start: (phone: string, method: TrustedMethod, proof?: Proof) =>
    http.post<TrustedAttempt>("/users/me/trusted-phones/start", { phone, method, ...proof }).then(r => r.data),
  check: (token: string, code?: string) =>
    http.post<{ state: TrustedState; trusted_phone: TrustedPhone | null }>("/users/me/trusted-phones/check", code ? { token, code } : { token }).then(r => r.data),
  remove: (id: string) => http.delete(`/users/me/trusted-phones/${id}`),
};

export const trustedLoginApi = {
  options: (phone: string, trustedPhone: string) =>
    http.post<{ methods: TrustedMethod[] }>("/auth/trusted-login/options", { phone, trusted_phone: trustedPhone }).then(r => r.data.methods),
  start: (phone: string, trustedPhone: string, method: TrustedMethod) =>
    http.post<TrustedAttempt>("/auth/trusted-login/start", { phone, trusted_phone: trustedPhone, method }).then(r => r.data),
  check: (token: string, code?: string) =>
    http.post<{ state: TrustedState; access_token: string | null }>("/auth/trusted-login/check", code ? { token, code } : { token }).then(r => r.data),
};
