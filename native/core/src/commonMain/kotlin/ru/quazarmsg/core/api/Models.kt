package ru.quazarmsg.core.api

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/** Ответы сервера. Незнакомые поля пропускаем: сервер обновляется раньше приложения. */
@Serializable
data class User(
    val id: String,
    val username: String,
    @SerialName("display_name") val displayName: String = "",
    val phone: String? = null,
    @SerialName("avatar_url") val avatarUrl: String? = null,
    @SerialName("is_official") val isOfficial: Boolean = false,
    @SerialName("is_premium") val isPremium: Boolean = false,
    /** Только у себя: какой Quazar Premium и до какого времени. */
    val premium: Premium? = null,
) {
    val title: String get() = displayName.ifBlank { username }
}

@Serializable
data class Premium(val active: Boolean = false, val kind: String? = null, val until: String? = null)

@Serializable
data class ChatMember(val user: User, val role: String = "member")

@Serializable
data class Reply(val id: String, @SerialName("sender_id") val senderId: String? = null, val payload: String)

@Serializable
data class Reaction(@SerialName("user_id") val userId: String, val payload: String)

@Serializable
data class Message(
    val id: String,
    @SerialName("chat_id") val chatId: String,
    @SerialName("sender_id") val senderId: String? = null,
    val payload: String,
    val status: String = SENT,
    @SerialName("read_by_me") val readByMe: Boolean = false,
    @SerialName("created_at") val createdAt: String,
    @SerialName("edited_at") val editedAt: String? = null,
    @SerialName("expires_at") val expiresAt: String? = null,
    @SerialName("reply_to") val replyTo: Reply? = null,
    val reactions: List<Reaction> = emptyList(),
) {
    companion object {
        const val SENT = "sent"
        const val DELIVERED = "delivered"
        const val READ = "read"
        fun rank(status: String) = when (status) { SENT -> 0; DELIVERED -> 1; READ -> 2; else -> -1 }
    }
}

@Serializable
data class Chat(
    val id: String,
    /** direct, group, saved («Записная книжка»), support, news. */
    val type: String,
    val name: String? = null,
    @SerialName("created_at") val createdAt: String,
    @SerialName("last_activity_at") val lastActivityAt: String? = null,
    @SerialName("ttl_seconds") val ttlSeconds: Int? = null,
    val members: List<ChatMember> = emptyList(),
    @SerialName("last_message") val lastMessage: Message? = null,
    @SerialName("unread_count") val unreadCount: Int = 0,
) {
    /** Сквозное шифрование — в личных чатах и «Записной книжке»; остальные сервер читает. */
    val isEncrypted: Boolean get() = type == "direct" || type == "saved"
    fun peer(myId: String): User? = if (type == "direct") members.firstOrNull { it.user.id != myId }?.user else null
    fun title(myId: String): String = when (type) {
        "saved" -> "Записная книжка"
        "direct" -> peer(myId)?.title ?: "Удалённый аккаунт"
        "support" -> name ?: "Поддержка Quazar"
        "news" -> name ?: "Новости Quazar"
        else -> name ?: "Группа"
    }
}

@Serializable
data class Token(@SerialName("access_token") val accessToken: String)

/** Проверка номера: звонок (+7) или код в Telegram (другие страны). */
/** heir — кто станет владельцем Звезды; null — других участников нет, и она удалится. */
@Serializable
data class DeletionPlan(val stars: List<Own>) {
    @Serializable
    data class Own(val id: String, val name: String, val heir: String? = null)
}

@Serializable
data class PhoneCheck(
    val state: String,
    val method: String? = null,
    val phone: String,
    @SerialName("call_phone") val callPhone: String? = null,
    @SerialName("expires_at") val expiresAt: String,
    @SerialName("verification_token") val token: String? = null,
)

@Serializable
data class CodeLogin(
    @SerialName("login_token") val token: String,
    @SerialName("expires_at") val expiresAt: String,
    @SerialName("resend_at") val resendAt: String,
)

/** Какие способы входа включены на сервере. */
@Serializable
data class LoginProviders(
    val yandex: Boolean = false,
    val bitrix24: Boolean = false,
    /** Номера других стран подтверждаются кодом в Telegram; нет — звонком. */
    @SerialName("telegram_codes") val telegramCodes: Boolean = false,
)

/** status: login — вот вход; register — аккаунта с этой учётной записью ещё нет. */
@Serializable
data class OAuthResult(val status: String, @SerialName("access_token") val accessToken: String? = null, val profile: OAuthProfile? = null)

/** Что о новичке рассказали Яндекс или Битрикс24. */
@Serializable
data class OAuthProfile(
    val username: String? = null,
    val phone: String? = null,
    /** Номер уже подтвердил Яндекс: звонить не нужно, если его оставить. */
    @SerialName("phone_confirmed") val phoneConfirmed: Boolean = false,
    /** С этим номером аккаунт Quazar уже есть. */
    @SerialName("phone_taken") val phoneTaken: Boolean = false,
    val email: String? = null,
    @SerialName("first_name") val firstName: String? = null,
    @SerialName("last_name") val lastName: String? = null,
)

/** Можно ли взять никнейм, а если нет — почему. */
@Serializable
data class NicknameCheck(val available: Boolean, val reason: String? = null)

/** Анкета нового аккаунта. Пустые имя, фамилия и почта — не указаны. */
data class NewAccount(
    val phone: String, val nickname: String, val discoverable: Boolean,
    val firstName: String = "", val lastName: String = "", val email: String = "",
)

@Serializable
data class PublicKey(@SerialName("public_key") val publicKey: String? = null)

@Serializable
data class BackupBlob(val backup: String? = null)

@Serializable
data class ArchiveBlob(@SerialName("for_key") val forKey: String, val blob: String)

@Serializable
data class Uploaded(val id: String)

@Serializable
data class KeyRequest(val request: ru.quazarmsg.core.crypto.PairView, val code: String = "")

@Serializable
data class KeyConsumption(
    val request: ru.quazarmsg.core.crypto.PairView,
    @SerialName("encrypted_keys") val encryptedKeys: ru.quazarmsg.core.crypto.EncryptedDeviceKeys? = null,
)

@Serializable
data class Presence(
    @SerialName("user_id") val userId: String,
    val online: Boolean = false,
    val status: String? = null,
    @SerialName("last_seen") val lastSeen: String? = null,
)

/** Пробное уведомление: ушло ли, а если нет — почему, словами для человека. */
@Serializable
data class PushTest(val ok: Boolean, val error: String? = null)

/** Человек из телефонной книги: name — как он записан в ней. */
@Serializable
data class Contact(val user: User, val name: String = "") { val title: String get() = name.ifBlank { user.title } }

@Serializable
data class Contacts(val contacts: List<Contact> = emptyList())

/** Стикер набора: url — адрес анимации Lottie от корня API, с версией. */
@Serializable
data class StickerInfo(val id: String, val emoji: String = "", val url: String)

@Serializable
data class StickerPack(
    val id: String, val title: String = "", val author: String = "", val license: String = "",
    @SerialName("license_url") val licenseUrl: String = "",
    val stickers: List<StickerInfo> = emptyList(),
)

/** Ключ доступа: вход по отпечатку или лицу. */
@Serializable
data class Passkey(
    val id: String,
    @SerialName("credential_id") val credentialId: String,
    val name: String,
    /** Ключ переписки, зашифрованный секретом этого ключа доступа. */
    @SerialName("key_backup") val keyBackup: String? = null,
    @SerialName("created_at") val createdAt: String = "",
    @SerialName("last_used_at") val lastUsedAt: String? = null,
)

/** Запрос WebAuthn от сервера: телефону передаём как есть. */
@Serializable
data class PasskeyOptions(@SerialName("challenge_id") val challengeId: String, val options: JsonObject)

@Serializable
data class PasskeyLogin(
    @SerialName("access_token") val accessToken: String,
    @SerialName("user_id") val userId: String,
    @SerialName("key_backup") val keyBackup: String? = null,
)

@Serializable
data class CallRecord(
    val id: String,
    @SerialName("chat_id") val chatId: String,
    @SerialName("caller_id") val callerId: String? = null,
    @SerialName("callee_id") val calleeId: String? = null,
    val media: String = "audio",
    /** ringing, active, ended, missed, rejected, busy, failed. */
    val status: String,
    @SerialName("started_at") val startedAt: String,
    @SerialName("duration_sec") val seconds: Int? = null,
) {
    fun outgoing(myId: String) = callerId == myId
    fun peerId(myId: String) = if (outgoing(myId)) calleeId else callerId
    /** Мне звонили, а я не ответил. busy — звонили, пока я говорил с другим. */
    fun missed(myId: String) = !outgoing(myId) && (status == "missed" || status == "busy")
}

/** Кого я заблокировал и в чём. rooms — не слышим друг друга в Комнатах. */
@Serializable
data class Block(val user: User, val full: Boolean = false, val rooms: Boolean = false)
