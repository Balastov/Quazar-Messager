package ru.quazarmsg.next

import androidx.test.core.app.ApplicationProvider
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.security.MessageDigest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = android.app.Application::class)
class UpdatesTest {
    private val app = ApplicationProvider.getApplicationContext<android.app.Application>()
    private val apk = ByteArray(200_000) { it.toByte() }
    private val sha = MessageDigest.getInstance("SHA-256").digest(apk).joinToString("") { "%02x".format(it) }
    private var asked = 0
    private var feed = ""
    private val http = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/desktop-updates/android/") { call ->
            val body = if (call.requestURI.path.endsWith("latest.json")) { asked++; feed.encodeToByteArray() } else apk
            call.sendResponseHeaders(200, body.size.toLong()); call.responseBody.use { it.write(body) }
        }
        start()
    }
    private val server = "http://127.0.0.1:${http.address.port}"
    @After fun stop() = http.stop(0)

    private fun offer(code: Int = 40100, url: String = "$server/desktop-updates/android/q.apk", hash: String = sha) {
        feed = """{"version":"4.1.0","versionCode":$code,"url":"$url","sha256":"$hash"}"""
    }
    private fun updates(inside: Pair<String, Long>? = app.packageName to 40100L) = Updates(app, CoroutineScope(Dispatchers.Default), server, 40000) { inside }

    @Test fun offersOnlyWhatIsNewer() = runBlocking {
        val updates = updates()
        offer(30400); updates.check(1)
        assertNull("прежнее приложение в той же ленте — не обновление", updates.available.value)
        offer(); updates.check(2)
        assertEquals("сами — не чаще раза в час", 1, asked)
        updates.check(2 * 60 * 60 * 1000)
        assertEquals(Update("4.1.0"), updates.available.value)
        updates.later(1000)
        assertEquals("«Позже» помним и после перезапуска", Later("4.1.0", 1000), updates().later.value)
        assertEquals("в настройках версия осталась", Update("4.1.0"), updates.available.value)
    }

    @Test fun windowOnceThenStripDaily() {
        val hour = 60 * 60 * 1000L
        assertEquals(Invite.Window, Invite.of("4.1.0", null, 0))
        assertNull(Invite.of("4.1.0", Later("4.1.0", hour), 24 * hour))
        assertEquals(Invite.Strip, Invite.of("4.1.0", Later("4.1.0", hour), 25 * hour))
        assertEquals("о следующей версии — снова окном", Invite.Window, Invite.of("4.2.0", Later("4.1.0", hour), 2 * hour))
    }

    @Test fun failedCheckIsSeenAndRepeated() = runBlocking {
        val updates = updates()
        feed = "<html>"; updates.check(1)
        assertEquals(Lookup.Failed, updates.lookup.value)
        assertTrue(updates.note, "не проверились" in updates.note)
        offer(); updates.check(2)
        assertEquals("после сбоя часа не ждём", Update("4.1.0"), updates.available.value)
        assertEquals(Lookup.Done, updates.lookup.value)
        updates.check(3, asked = true)
        assertEquals("кнопка спрашивает сразу", 3, asked)
    }

    @Test fun takesOnlyTheRightFile() = runBlocking {
        offer(); val good = updates(); good.check()
        assertArrayEquals(apk, good.fetch("4.1.0").readBytes())

        fun refuses(why: String, updates: Updates) = assertTrue(assertThrows(Exception::class.java) { runBlocking { updates.check(); updates.fetch("4.1.0") } }.message!!.contains(why))
        offer(hash = "0".repeat(64)); refuses("повреждён", updates())
        offer(url = "https://example.com/desktop-updates/android/q.apk"); refuses("не на сервере", updates())
        offer(url = "$server/desktop-updates/android/../q.apk"); refuses("не на сервере", updates())
        offer(); refuses("не тот файл", updates("ru.other" to 40100L)); refuses("не тот файл", updates(app.packageName to 40000L)); refuses("не тот файл", updates(null))
    }
}
