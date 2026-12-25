package ru.quazarmsg.core

import kotlinx.serialization.json.*
import ru.quazarmsg.core.chat.PasskeyDevice
import java.math.BigInteger
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.Base64

/**
 * Отпечаток без пальца: ключи доступа в памяти, ответы — как у Credential Manager настоящего телефона.
 * secretOnCreate — отдавать секрет PRF уже при создании; так умеют не все.
 */
class SoftPasskeys(private val secretOnCreate: Boolean = true) : PasskeyDevice {
    private class Saved(val id: ByteArray, val user: String, val keys: KeyPair, val secret: ByteArray)

    private val saved = mutableListOf<Saved>()
    /** Сколько раз приложили палец. */
    var touches = 0; private set

    override suspend fun create(request: String): String {
        touches++
        val ask = Json.parseToJsonElement(request).jsonObject
        val one = Saved(bytes(32), ask.getValue("user").jsonObject.s("id"), KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair(), bytes(32))
        saved += one
        val at = one.keys.public.let { it as ECPublicKey }.w
        val cose = byteArrayOf(0xa5.toByte(), 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 32) + at.affineX.fixed() + byteArrayOf(0x22, 0x58, 32) + at.affineY.fixed()
        val auth = authData(ask.getValue("rp").jsonObject.s("id"), 0x5d) + ByteArray(16) + byteArrayOf(0, 32) + one.id + cose
        // CBOR: {"fmt": "none", "attStmt": {}, "authData": …}
        val attestation = byteArrayOf(0xa3.toByte(), 0x63) + "fmt".b() + byteArrayOf(0x64) + "none".b() + byteArrayOf(0x67) + "attStmt".b() + byteArrayOf(0xa0.toByte(), 0x68) + "authData".b() +
            byteArrayOf(0x58, auth.size.toByte()) + auth
        return answer(one, ask, secretOnCreate) {
            put("clientDataJSON", client("webauthn.create", ask).b64()); put("attestationObject", attestation.b64())
            putJsonArray("transports") { add("internal"); add("hybrid") }
        }
    }

    override suspend fun get(request: String): String {
        touches++
        val ask = Json.parseToJsonElement(request).jsonObject
        val allow = ask["allowCredentials"]?.jsonArray.orEmpty().map { it.jsonObject.s("id") }
        val one = saved.last { allow.isEmpty() || it.id.b64() in allow }
        val client = client("webauthn.get", ask)
        val auth = authData(ask.s("rpId"), 0x1d)
        val signature = Signature.getInstance("SHA256withECDSA").apply { initSign(one.keys.private); update(auth + sha256(client)) }.sign()
        return answer(one, ask, true) {
            put("clientDataJSON", client.b64()); put("authenticatorData", auth.b64()); put("signature", signature.b64()); put("userHandle", one.user)
        }
    }

    private fun answer(one: Saved, ask: JsonObject, secret: Boolean, response: JsonObjectBuilder.() -> Unit) = buildJsonObject {
        put("id", one.id.b64()); put("rawId", one.id.b64()); put("type", "public-key"); put("authenticatorAttachment", "platform")
        putJsonObject("response", response)
        val salt = ask["extensions"]?.jsonObject?.get("prf")?.jsonObject?.get("eval")?.jsonObject?.s("first")
        if (salt != null) putJsonObject("clientExtensionResults") {
            putJsonObject("prf") {
                put("enabled", true)
                if (secret) putJsonObject("results") { put("first", sha256(one.secret + Base64.getUrlDecoder().decode(salt)).b64()) }
            }
        }
    }.toString()

    /** Биты: есть человек, он подтверждён, ключ синхронизируется; 0x40 — внутри новый ключ. */
    private fun authData(site: String, flags: Int) = sha256(site.b()) + byteArrayOf(flags.toByte(), 0, 0, 0, 0)
    private fun client(type: String, ask: JsonObject) =
        buildJsonObject { put("type", type); put("challenge", ask.s("challenge")); put("origin", ORIGIN); put("androidPackageName", "ru.quazarmsg.app.next") }.toString().b()

    private companion object {
        /** Подпись настоящей сборки: android/signing-certificate.sha256, её ждёт сервер. */
        val ORIGIN = "android:apk-key-hash:" + "a72dfcb0dbf5e73859b95ab50690f9ad53760bbb7db47b5911b179afd6d7c704".chunked(2).map { it.toInt(16).toByte() }.toByteArray().b64()
        fun bytes(size: Int) = ByteArray(size).also(SecureRandom()::nextBytes)
        fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)
        fun String.b() = encodeToByteArray()
        fun ByteArray.b64(): String = Base64.getUrlEncoder().withoutPadding().encodeToString(this)
        fun BigInteger.fixed() = toByteArray().let { if (it.size > 32) it.copyOfRange(it.size - 32, it.size) else ByteArray(32 - it.size) + it }
        fun JsonObject.s(name: String) = getValue(name).jsonPrimitive.content
    }
}
