import {http} from './client';
import type {TokenResponse} from './types';

export interface RegisterBody {
  username: string;
  phone: string;
  /** Обязательный выбор: можно ли найти по номеру. */
  phone_discoverable: boolean;
  email?: string;
  first_name?: string;
  last_name?: string;
  phone_verification_token?: string;
}

/** Данные из Яндекса для шага «Почти готово» (что не прошло правила сервера — null). */
export interface YandexProfile {
  username: string | null;
  phone: string | null;
  /** Номер подтверждён Яндексом: если его оставить, звонок не нужен. */
  phone_confirmed?: boolean;
  phone_taken?: boolean;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  has_avatar: boolean;
}

export type YandexExchange =
  | {status: 'login'; access_token: string; profile: null}
  | {status: 'register'; access_token: null; profile: YandexProfile};

export const authApi = {
  phoneOptions: (phone: string) => http.post<{password_login_allowed: boolean}>('/auth/phone-login/options', {phone}).then(r => r.data),
  forgotPassword: (login: string) => http.post<{message: string}>('/auth/forgot-password', {login}).then(r => r.data),
  changePassword: (currentPassword: string, newPassword: string, confirmation: string) =>
    http.put<TokenResponse>('/users/me/password', {current_password: currentPassword, new_password: newPassword,
      confirm_password: confirmation}).then(r => r.data),
  /** Какие внешние входы включены на сервере. */
  providers: () => http.get<{yandex: boolean; phone_verification?: boolean}>('/auth/providers').then(r => r.data),

  yandexExchange: (code: string, verifier: string) =>
    http.post<YandexExchange>('/auth/yandex/exchange', {code, verifier}).then(r => r.data),

  yandexComplete: (body: {
    code: string;
    verifier: string;
    username: string;
    phone: string;
    phone_discoverable: boolean;
    phone_verification_token?: string;
    first_name?: string | null;
    last_name?: string | null;
  }) => http.post<TokenResponse>('/auth/yandex/complete', body).then(r => r.data),

  register: (body: RegisterBody) =>
    http.post<TokenResponse>('/auth/register', body).then(r => r.data),

  login: (phone: string, password: string) =>
    http.post<TokenResponse>('/auth/login', {phone, password}).then(r => r.data),

  /** Свободен ли никнейм; reason — почему нельзя. */
  checkUsername: (username: string) =>
    http
      .get<{available: boolean; reason: string | null}>('/auth/username-available', {
        params: {username},
      })
      .then(r => r.data),
};
