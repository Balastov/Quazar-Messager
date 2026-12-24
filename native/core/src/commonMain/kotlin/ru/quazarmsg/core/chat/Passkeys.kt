package ru.quazarmsg.core.chat

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import ru.quazarmsg.core.api.QuazarJson
import kotlin.io.encoding.Base64

/** Окно телефона «подтвердите отпечатком». Запрос и ответ — WebAuthn JSON, как в браузере. */
interface PasskeyDevice {
    suspend fun create(request: String): String
    suspend fun get(request: String): String
}

/** Человек закрыл окно отпечатка: это не ошибка, сообщать нечего. */
class PasskeyCancelled : Exception()
class PasskeyException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** Ответ телефона. Секрет PRF открывает переписку, поэтому в [json], который уйдёт на сервер, его нет. */
internal class PasskeyAnswer(val json: JsonObject, val id: String, val prf: ByteArray?, val canPrf: Boolean) {
    companion object {
        private val base64 = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT_OPTIONAL)

        suspend fun created(device: PasskeyDevice, options: JsonObject, salt: ByteArray) = read(device.create(request(options, salt)))

        /** allow — только эти ключи; null — любой, какой выберет человек. */
        suspend fun signed(device: PasskeyDevice, options: JsonObject, salt: ByteArray, allow: List<String>? = null): PasskeyAnswer {
            val list = allow?.let { ids -> JsonArray(ids.map { id -> buildJsonObject { put("type", "public-key"); put("id", id) } }) }
            return read(device.get(request(if (list == null) options else JsonObject(options + ("allowCredentials" to list)), salt)))
        }

        private fun request(options: JsonObject, salt: ByteArray): String {
            val prf = buildJsonObject { putJsonObject("eval") { put("first", base64.encode(salt).trimEnd('=')) } }
            return JsonObject(options + ("extensions" to JsonObject((options["extensions"] as? JsonObject).orEmpty() + ("prf" to prf)))).toString()
        }

        internal fun read(answer: String): PasskeyAnswer {
            val json = runCatching { QuazarJson.parseToJsonElement(answer) as JsonObject }.getOrNull()
            val id = json?.let { it.text("rawId") ?: it.text("id") } ?: throw PasskeyException("Телефон ответил непонятно. Попробуйте ещё раз")
            val prf = (json["clientExtensionResults"] as? JsonObject)?.get("prf") as? JsonObject
            val results = prf?.get("results") as? JsonObject
            return PasskeyAnswer(
                JsonObject(json + ("clientExtensionResults" to JsonObject(emptyMap()))), id,
                results?.text("first")?.let { runCatching { base64.decode(it) }.getOrNull() },
                results != null || (prf?.get("enabled") as? JsonPrimitive)?.booleanOrNull == true,
            )
        }

        private fun JsonObject.text(name: String) = (get(name) as? JsonPrimitive)?.contentOrNull
    }
}
