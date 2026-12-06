const FRESH_LOGIN = "quazar-fresh-login";

/** Вход только что состоялся — запоминаем на время вкладки (для предложения ключа доступа). */
export function markFreshLogin(): void {
  try { sessionStorage.setItem(FRESH_LOGIN, String(Date.now())); } catch { /* приватный режим */ }
}

export function freshLoginAt(): number | null {
  try { return Number(sessionStorage.getItem(FRESH_LOGIN)) || null; } catch { return null; }
}
