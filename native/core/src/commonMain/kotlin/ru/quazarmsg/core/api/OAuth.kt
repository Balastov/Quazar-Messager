package ru.quazarmsg.core.api

import ru.quazarmsg.core.crypto.PlatformCrypto
import ru.quazarmsg.core.crypto.toBase64

enum class OAuthProvider(val id: String) { Yandex("yandex"), Bitrix24("bitrix24") }

/**
 * Вход через Яндекс ID или Битрикс24: страница открывается в браузере, сервер возвращает в приложение по
 * quazar://auth/<провайдер>#code=…. Код бесполезен без [verifier], который не покидает приложение: чужая
 * программа, перехватившая адрес, войти не сможет (backend/app/api/oauth.py).
 */
class OAuthLogin(val provider: OAuthProvider, val verifier: String) {
    fun startUrl(server: String, platform: PlatformCrypto): String =
        "$server/api/auth/${provider.id}/start?client=mobile&challenge=${platform.sha256(verifier.encodeToByteArray()).urlBase64()}"

    companion object {
        fun new(provider: OAuthProvider, platform: PlatformCrypto) = OAuthLogin(provider, platform.random(48).urlBase64())

        private fun ByteArray.urlBase64() = toBase64().replace('+', '-').replace('/', '_').trimEnd('=')

        /** Что показать, если вместо кода вернулась ошибка. Тексты — web/src/pages/YandexAuthPage.tsx. */
        fun errorText(provider: OAuthProvider, error: String?): String = when (error) {
            "denied" -> if (provider == OAuthProvider.Yandex) "Вход через Яндекс отменён" else "Вход через Битрикс24 отменён"
            "yandex" -> "Яндекс не ответил. Попробуйте ещё раз через минуту"
            "bitrix24" -> "Битрикс24 не ответил. Попробуйте ещё раз через минуту"
            "not_employee" -> "Через Битрикс24 входят только сотрудники компании. Если вы сотрудник, попросите администратора портала проверить вашу учётную запись"
            else -> "Время входа истекло. Попробуйте ещё раз"
        }
    }
}
