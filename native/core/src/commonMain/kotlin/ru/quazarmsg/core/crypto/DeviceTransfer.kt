package ru.quazarmsg.core.crypto

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

@Serializable
data class PairAccount(val id: String, val username: String = "", @SerialName("display_name") val displayName: String = "")

/** Состояние запроса ключей, как его отдаёт сервер (docs/DEVICE-PAIRING.md). */
@Serializable
data class PairView(
    val id: String,
    val kind: String,
    val state: String,
    @SerialName("receiver_public_key") val receiverPublicKey: String? = null,
    @SerialName("approver_public_key") val approverPublicKey: String? = null,
    @SerialName("account_public_key") val accountPublicKey: String? = null,
    val account: PairAccount? = null,
    @SerialName("device_name") val deviceName: String = "",
    @SerialName("expires_at") val expiresAt: String = "",
    val commitment: String? = null,
    @SerialName("approver_nonce") val approverNonce: String? = null,
    @SerialName("receiver_nonce") val receiverNonce: String? = null,
)

@Serializable
data class EncryptedDeviceKeys(val nonce: String, val ciphertext: String)

class TransferredKeys(val current: AccountKey, val archived: List<AccountKey>)

/**
 * Получение ключей переписки с другого своего устройства со сверкой числом.
 * Протокол — web/src/crypto/deviceTransfer.ts и keyNumber.ts.
 */
class DeviceTransfer(private val platform: PlatformCrypto) {
    /** Одноразовые данные одного запроса; живут только в памяти. */
    class Receiver(val keys: AccountKey, val secret: String, val nonce: String)

    @Serializable private data class Entry(@SerialName("public_key") val publicKey: String, val seed: String)
    @Serializable private data class Package(
        val version: Int,
        @SerialName("request_id") val requestId: String,
        @SerialName("user_id") val userId: String,
        val binding: String,
        @SerialName("public_key") val publicKey: String,
        val seed: String,
        val archived: List<Entry>,
    )

    fun newReceiver() = Receiver(
        AccountKey(platform.random(32)),
        platform.random(32).toBase64().replace('+', '-').replace('/', '_').trimEnd('='),
        platform.random(32).toBase64(),
    )

    /** Хэш, которым новое устройство заранее фиксирует своё случайное число. */
    fun commitment(receiver: Receiver): String = hash("quazar-keys-commit-v1:${receiver.keys.publicKey}:${receiver.nonce}").toHex()

    fun binding(flow: PairView): String {
        val account = flow.account
        if (account == null || flow.receiverPublicKey == null || flow.approverPublicKey == null) throw KeyException("Подключение ещё не готово")
        return hash(jsonArray("quazar-device-v1", flow.id, flow.receiverPublicKey, flow.approverPublicKey, account.id,
            flow.accountPublicKey ?: "", flow.deviceName)).toHex()
    }

    /** Число для сверки, 10–99: одинаковое на обоих экранах, только если ключи не подменены. */
    fun number(flow: PairView): Int {
        val receiver = flow.receiverNonce?.takeIf(::validNonce)
        val approver = flow.approverNonce?.takeIf(::validNonce)
        if (receiver == null || approver == null) throw KeyException("Число ещё не готово")
        val digest = hash(jsonArray("quazar-keys-number-v1", binding(flow), receiver, approver))
        val value = (0 until 4).fold(0L) { acc, i -> (acc shl 8) or (digest[i].toLong() and 0xff) }
        return 10 + (value % 90).toInt()
    }

    fun open(box: EncryptedDeviceKeys, flow: PairView, receiver: Receiver): TransferredKeys {
        val approver = flow.approverPublicKey?.fromBase64()
        val account = flow.account
        if (flow.receiverPublicKey != receiver.keys.publicKey || approver?.size != 32 || account == null || flow.accountPublicKey == null) {
            throw KeyException("Запрос изменился. Отправьте его снова")
        }
        val nonce = box.nonce.fromBase64()
        val sealed = box.ciphertext.fromBase64()
        if (nonce?.size != Nacl.NONCE_BYTES || sealed == null || sealed.size > 75_000) throw KeyException("Некорректный пакет ключей")
        val plain = Nacl.boxOpen(sealed, nonce, approver, receiver.keys.seed)
            ?: throw KeyException("Не удалось проверить ключи. Отправьте запрос снова")
        try {
            val body = runCatching { json.decodeFromString<Package>(plain.decodeToString()) }.getOrNull()
            if (body == null || body.version != 1 || body.requestId != flow.id || body.userId != account.id ||
                body.binding != binding(flow) || body.publicKey != flow.accountPublicKey || body.archived.size > 256
            ) throw KeyException("Пакет ключей относится к другому подключению")
            val current = checkedKey(body.seed, flow.accountPublicKey) ?: throw KeyException("Ключ переписки не совпадает с ключом аккаунта")
            return TransferredKeys(current, body.archived.map {
                checkedKey(it.seed, it.publicKey) ?: throw KeyException("Повреждён прежний ключ переписки")
            })
        } finally { plain.fill(0) }
    }

    private fun hash(text: String) = platform.sha256(text.encodeToByteArray())
    private fun validNonce(value: String) = value.fromBase64()?.size == 32
    /** Как JSON.stringify([...]) на сайте: без пробелов. */
    private fun jsonArray(vararg values: String) = JsonArray(values.map(::JsonPrimitive)).toString()

    private companion object {
        val json = Json { ignoreUnknownKeys = true }
        val rank = mapOf("offered" to 0, "pending" to 0, "claimed" to 1, "approved" to 2, "consumed" to 3, "expired" to 4, "rejected" to 4)
    }

    /**
     * Свежий ответ сервера поверх прежнего: наш ключ и участники после начала не меняются,
     * запоздавший старый ответ не откатывает состояние.
     */
    fun checkUpdate(previous: PairView?, next: PairView, receiver: Receiver): PairView {
        if (next.receiverPublicKey != receiver.keys.publicKey) throw KeyException("Ключ подключения изменился. Начните заново")
        if (previous == null) return next
        fun pinned(v: PairView) = listOf(v.id, v.kind, v.receiverPublicKey, v.approverPublicKey, v.account?.id, v.accountPublicKey, v.deviceName)
        if (previous.id != next.id || previous.kind != next.kind) throw KeyException("Запрос изменился. Отправьте его снова")
        if (previous.account != null && previous.approverPublicKey != null && pinned(previous) != pinned(next)) {
            throw KeyException("Данные запроса изменились. Отправьте его снова")
        }
        if (previous.approverNonce != null && previous.approverNonce != next.approverNonce) {
            throw KeyException("Данные запроса изменились. Отправьте его снова")
        }
        return if ((rank[previous.state] ?: 0) > (rank[next.state] ?: 0)) previous else next
    }
}
