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
}
