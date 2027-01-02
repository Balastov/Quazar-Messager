package ru.quazarmsg.core.chat

import io.ktor.client.engine.HttpClientEngine
import ru.quazarmsg.core.api.ClientInfo
import ru.quazarmsg.core.api.QuazarApi
import ru.quazarmsg.core.api.QuazarJson
import ru.quazarmsg.core.crypto.Envelope
import ru.quazarmsg.core.crypto.PlatformCrypto

/**
 * Одно сообщение для уведомления: отдельная маленькая программа рядом с приложением (Notification Service на iPhone)
 * читает вход и ключи из общего хранилища и ничего в нём не меняет.
 */
class Glimpse(private val engine: HttpClientEngine, private val server: String, private val client: ClientInfo, private val store: SecretStore, private val platform: PlatformCrypto) {
    /** Строка для уведомления; null — показать нечего: не вошли, сообщение удалили или ключа для него здесь нет. */
    suspend fun words(chatId: String, messageId: String): String? {
        val saved = store.read(Messenger.SESSION)?.let { QuazarJson.decodeFromString<Messenger.Saved>(it.decodeToString()) } ?: return null
        val api = QuazarApi(engine, server, client).also { it.token = saved.token }
        val payload = api.messages(chatId, limit = RECENT).firstOrNull { it.id == messageId }?.payload ?: return null
        val open = if (!Envelope.isEncrypted(payload)) payload else Envelope.decrypt(payload, Keyring(saved.user.id, api, store, platform).also { it.load() }.secrets()) ?: return null
        val content = Payloads.open(open).content
        return if (content == Content.Locked) null else content.preview().ifBlank { null }
    }

    private companion object { const val RECENT = 20 }
}
