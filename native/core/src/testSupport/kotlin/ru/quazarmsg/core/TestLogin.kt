package ru.quazarmsg.core

import java.net.HttpURLConnection
import java.net.URI

/** Вход людей проверочного сервера (native/tools/test_server.py). Паролем: приложения так не входят, а проверкам быстрее. */
object TestLogin {
    fun token(server: String, phone: String): String {
        val call = URI("$server/api/auth/login").toURL().openConnection() as HttpURLConnection
        call.requestMethod = "POST"
        call.doOutput = true
        call.setRequestProperty("Content-Type", "application/json")
        call.outputStream.use { it.write("""{"phone":"$phone","password":"quazar-test-1"}""".encodeToByteArray()) }
        check(call.responseCode == 200) { "Вход проверочного аккаунта: ${call.responseCode}" }
        return Regex(""""access_token":\s*"([^"]+)"""").find(call.inputStream.reader().readText())!!.groupValues[1]
    }

    /** Ученик на странице «Путеводной»: /api/person/<код>/<what>. */
    fun pupil(server: String, code: String, what: String, body: String): String {
        val call = URI("$server/api/person/$code/$what").toURL().openConnection() as HttpURLConnection
        call.requestMethod = "POST"
        call.doOutput = true
        call.setRequestProperty("Content-Type", "application/json")
        call.outputStream.use { it.write(body.encodeToByteArray()) }
        check(call.responseCode in 200..299) { "Ученик, $what: ${call.responseCode}" }
        return call.inputStream?.reader()?.readText().orEmpty()
    }

    /** Человек вошёл в Комнату или вышел из неё, а голоса у него нет. */
    fun room(server: String, roomId: String, userId: String, inside: Boolean) {
        val call = URI("$server/test/rooms/${if (inside) "joined" else "left"}/$roomId/$userId").toURL().openConnection() as HttpURLConnection
        check(call.responseCode == 204) { "Комната: ${call.responseCode}" }
    }

    /** Человек сменил ключ переписки на другом своём устройстве. */
    fun changeKey(server: String, token: String, publicKey: String) {
        val call = URI("$server/api/users/me/key/rotate").toURL().openConnection() as HttpURLConnection
        call.requestMethod = "POST"
        call.doOutput = true
        call.setRequestProperty("Content-Type", "application/json")
        call.setRequestProperty("Authorization", "Bearer $token")
        call.outputStream.use { it.write("""{"public_key":"$publicKey","password":"quazar-test-1"}""".encodeToByteArray()) }
        check(call.responseCode == 200) { "Смена ключа: ${call.responseCode}" }
    }

    /** Человек подключил пробный Premium на другом устройстве. */
    fun trial(server: String, token: String) {
        val call = URI("$server/api/premium/trial").toURL().openConnection() as HttpURLConnection
        call.requestMethod = "POST"
        call.setRequestProperty("Authorization", "Bearer $token")
        check(call.responseCode == 200) { "Пробный Premium: ${call.responseCode}" }
    }

    /** Модератор: mute — выключить или вернуть микрофон, remove — вывести из Комнаты. */
    fun moderate(server: String, token: String, starId: String, roomId: String, userId: String, what: String, body: String = "") {
        val call = URI("$server/api/stars/$starId/planets/$roomId/voice/$userId/$what").toURL().openConnection() as HttpURLConnection
        call.requestMethod = "POST"
        call.doOutput = true
        call.setRequestProperty("Content-Type", "application/json")
        call.setRequestProperty("Authorization", "Bearer $token")
        call.outputStream.use { it.write(body.encodeToByteArray()) }
        check(call.responseCode in 200..299) { "Модератор, $what: ${call.responseCode}" }
    }
}
