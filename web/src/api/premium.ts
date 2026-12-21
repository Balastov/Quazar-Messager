import { http } from "./client";
import type { PremiumState } from "./types";

export interface PremiumInfo extends PremiumState {
  trial_available: boolean;
  /** Почему пробный месяц недоступен — показываем как есть. */
  trial_unavailable_reason: string | null;
  trial_days: number;
  /** Своё ограничение Звёзд; null — без ограничения. */
  star_limit: number | null;
  owned_stars: number;
  star_limits: { free: number; trial: number; premium: number };
  /** Лимиты «без Premium / с Premium» (backend/app/core/premium.py: LIMITS). */
  limits?: Partial<Record<PremiumLimitName, { free: number; premium: number }>>;
  /** Темы без Premium. */
  free_themes?: string[];
  /** Как оплатить Premium (задаётся в «Чёрной дыре»); null — оплату ещё не настроили. */
  payment?: PremiumPayment | null;
}

export interface PremiumPayment {
  /** Картинка QR-кода для оплаты; null — без картинки. */
  qr_url: string | null;
  /** Подсказка владельца ресурса: цена, что написать в назначении платежа и т. п. */
  note: string;
}

export type PremiumLimitName =
  | "attachment_days"
  | "file_mb"
  | "transcription_minutes"
  | "scheduled"
  | "pinned_chats"
  | "star_members"
  | "gaming_satellites"
  | "gaming_planets"
  | "star_files_gb"
  | "stickers"
  | "emoji"
  | "sounds";

export const premiumApi = {
  get: () => http.get<PremiumInfo>("/premium").then((r) => r.data),
  startTrial: () => http.post<PremiumInfo>("/premium/trial").then((r) => r.data),
};
