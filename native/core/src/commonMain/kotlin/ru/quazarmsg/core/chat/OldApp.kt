package ru.quazarmsg.core.chat

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import ru.quazarmsg.core.crypto.AccountKey
import ru.quazarmsg.core.crypto.fromBase64

/** Что оставило на телефоне прежнее приложение, обёртка над сайтом (native/android/src/main/assets/old-app.js). */
@Serializable
data class OldApp(
    val token: String? = null,
    /** Профиль из последнего ответа сервера. */
    val user: JsonElement? = null,
    val keys: List<OldKey> = emptyList(),
    /** Ключей, которые браузер хранит, но не отдаёт: так было до резервных копий. */
    val locked: Int = 0,
    /** Открытые ключи собеседников и отметки «код сверен», как их хранит сайт (web/src/crypto/trust.ts). */
    val trusted: JsonElement? = null,
    /** Адрес прежнего приложения для уведомлений. */
    val pushAddress: String? = null,
    /** Тема сайта на этом телефоне: dark, light или system. */
    val theme: String? = null,
)

/** current — ключ был текущим; account — чей он, если прежнее приложение успело это проверить. */
@Serializable
data class OldKey(val seed: String, val publicKey: String, val account: String? = null, val current: Boolean = false) {
    /** null — запись повреждена. */
    internal fun open(): AccountKey? = seed.fromBase64()?.takeIf { it.size == 32 }?.let(::AccountKey)?.takeIf { it.publicKey == publicKey }
}
