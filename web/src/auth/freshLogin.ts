const FRESH_LOGIN = "quazar-fresh-login";

/** Вход только что состоялся — запоминаем на время вкладки (для предложения ключа доступа). */
export function markFreshLogin(): void {
  try { sessionStorage.setItem(FRESH_LOGIN, String(Date.now())); } catch { /* приватный режим */ }
}

export function freshLoginAt(): number | null {
  try { return Number(sessionStorage.getItem(FRESH_LOGIN)) || null; } catch { return null; }
}

const FRESH_SIGNUP = "quazar-fresh-signup";
/** Сколько обучение ждёт шага «Входить по Face ID?», если тот так и не появился (нет ключей шифрования и т. п.). */
const SIGNUP_STEP_MS = 2 * 60_000;

/** Аккаунт только что создан: последним шагом регистрации предложим ключ доступа. */
export function markFreshSignup(): void {
  try { sessionStorage.setItem(FRESH_SIGNUP, String(Date.now())); } catch { /* приватный режим */ }
}

/** Шаг «Входить по Face ID?» ещё впереди — обучение и другие предложения подождут. */
export function signupStepPending(now = Date.now()): boolean {
  try {
    const at = Number(sessionStorage.getItem(FRESH_SIGNUP));
    return !!at && now - at < SIGNUP_STEP_MS;
  } catch { return false; }
}

export function finishSignupStep(): void {
  try { sessionStorage.removeItem(FRESH_SIGNUP); } catch { /* приватный режим */ }
}
