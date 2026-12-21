import axios from "axios";
import { logError } from "../utils/log";
import { wipeDeviceKeys } from "./wipeKeys";

/** Ответ сервера устройству, чей вход завершило «Катапультирование» (backend/app/core/security.py). */
export const EJECTED_DETAIL = "Катапультирование: ключи на устройстве удалены. Войдите снова";

/** 401 от «Катапультирования»: устройство должно стереть ключи, а не просто выйти. */
export function ejectedResponse(err: unknown): boolean {
  return axios.isAxiosError(err) && err.response?.status === 401 &&
    (err.response.data as { detail?: unknown } | undefined)?.detail === EJECTED_DETAIL;
}

/** Владелец токена из его содержимого — когда профиль ещё не загружен. */
export function tokenOwner(token: string | null): string | null {
  try {
    const part = token?.split(".")[1];
    if (!part) return null;
    const sub = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")))?.sub;
    return typeof sub === "string" ? sub : null;
  } catch {
    return null;
  }
}

let wiping: Promise<void> | null = null;

/**
 * Стереть ключи после «Катапультирования» и выйти. Выходим в любом случае — сессии на сервере уже
 * нет; параллельные 401 не стирают по второму разу.
 */
export function wipeAfterEject(userId: string | null, logout: () => void): Promise<void> {
  wiping ??= (async () => {
    try {
      if (userId) await wipeDeviceKeys(userId);
    } catch (err) {
      logError("eject: wipe keys", err);
    } finally {
      logout();
      wiping = null;
    }
  })();
  return wiping;
}
