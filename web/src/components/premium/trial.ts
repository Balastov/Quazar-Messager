import { premiumApi, type PremiumInfo } from "../../api/premium";
import { usersApi } from "../../api/users";
import { useAuthStore } from "../../store/auth";

/** Включить пробный месяц и сразу обновить свой профиль (значок, темы, лимиты). */
export async function startPremiumTrial(): Promise<PremiumInfo> {
  const info = await premiumApi.startTrial();
  useAuthStore.getState().setUser(await usersApi.me());
  return info;
}

/** Есть ли у меня Quazar Premium (пробный тоже). */
export function usePremiumActive(): boolean {
  return useAuthStore((st) => !!st.user?.premium?.active);
}

export function premiumActiveNow(): boolean {
  return !!useAuthStore.getState().user?.premium?.active;
}
