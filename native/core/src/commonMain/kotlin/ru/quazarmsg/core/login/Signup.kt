package ru.quazarmsg.core.login

import ru.quazarmsg.core.api.OAuthProvider

/** Свободен ли никнейм. */
sealed interface NameCheck {
    data object Idle : NameCheck
    data object Checking : NameCheck
    data object Free : NameCheck
    /** Сервер не ответил. */
    data object Failed : NameCheck
    data class Bad(val why: String) : NameCheck
}

/** Анкета нового аккаунта. Шаги и правила — как на сайте (web/src/pages/AuthPage.tsx и YandexAuthPage.tsx). */
data class Signup(
    /** Без @. */
    val nickname: String = "", val check: NameCheck = NameCheck.Idle,
    val firstName: String = "", val lastName: String = "", val email: String = "",
    /** Можно ли найти по номеру; null — ещё не выбрано, готового ответа не подставляем. */
    val discoverable: Boolean? = null,
    /** Через кого пришёл новичок; null — по номеру. */
    val provider: OAuthProvider? = null,
    /** Номер, который уже подтвердил Яндекс. */
    val confirmedPhone: String? = null,
    val phoneTaken: Boolean = false,
)
