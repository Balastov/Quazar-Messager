package ru.quazarmsg.next

import android.Manifest
import android.app.UiAutomation
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.Build
import android.os.ParcelFileDescriptor
import android.util.Log
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.printToString
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.livekit.android.LiveKit
import io.livekit.android.util.LKLog
import io.livekit.android.util.LoggingLevel
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import ru.quazarmsg.core.SoftLines
import ru.quazarmsg.core.SoftRooms
import ru.quazarmsg.core.TestLogin
import ru.quazarmsg.core.api.ClientInfo
import ru.quazarmsg.core.chat.Messenger
import ru.quazarmsg.core.chat.SessionState
import ru.quazarmsg.core.crypto.JvmCrypto
import ru.quazarmsg.core.okHttpEngine
import ru.quazarmsg.core.call.CallPhase
import ru.quazarmsg.core.chat.KeyStatus

/** На эмуляторе, с настоящим Android Keystore. Снимки забирает native/tools/emulator.sh. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class JourneyTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test fun journey() {
        allow(Manifest.permission.RECORD_AUDIO)
        allow(Manifest.permission.CAMERA)
        if (Build.VERSION.SDK_INT >= 33) allow(Manifest.permission.POST_NOTIFICATIONS)
        // О чём жалуется LiveKit, видно в журнале сборки: иначе пропавший голос не разобрать.
        LiveKit.loggingLevel = LoggingLevel.INFO
        LiveKit.logger = object : LKLog.Logger { override fun log(priority: LoggingLevel, t: Throwable?, message: String) { Log.w("LiveKit", message, t) } }
        val pushes = (InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as QuazarApp).pushes
        // На старом образе сервисы Google выключены (emulator.sh), а уведомления Journey приносит сама: вторые ей ни к чему.
        pushes.google.value = true
        val before = pushes.asked.get()
        Journey(compose, rotate = ::rotate, sound = true, shot = ::shot).run()
        // Адрес для уведомлений спрашивают при входе, а не по кругу: иначе садится батарея и нагружается сервер.
        val asked = pushes.asked.get() - before
        println("Адрес: у Firebase спросили $asked раз")
        assertTrue("адрес у Firebase спросили $asked раз", asked <= 10)
    }

    /** Настоящий Firebase: настройки верны, и телефон получает адрес. На старом образе сервисы Google слишком старые. */
    @Test fun firebaseGivesAnAddress() = runBlocking {
        assumeTrue(Build.VERSION.SDK_INT >= 35)
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as QuazarApp
        assertTrue("нет настроек Firebase", app.pushes.available)
        // Только что включённый телефон Google узнаёт не сразу и до того отвечает отказом. Повторяем, как и приложение.
        var refused: Exception? = null
        val address = withTimeoutOrNull(120_000) {
            var given: String? = null
            while (given == null) try { given = app.pushes.address() } catch (e: IOException) { refused = e; println("Адрес: Firebase отказал: ${e.cause?.message ?: e.message}"); delay(5_000) }
            given
        } ?: throw AssertionError("Firebase не дал адрес за две минуты", refused)
        assertTrue("адрес: ${address.length} знаков", address.length >= 20)
    }

    /** Телефон без сервисов Google: приложение свёрнуто, соединения с чатами нет, а сообщение и звонок доходят по своей линии. */
    @Test fun withoutGoogle() {
        if (Build.VERSION.SDK_INT >= 33) allow(Manifest.permission.POST_NOTIFICATIONS)
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as QuazarApp
        val manager = NotificationManagerCompat.from(app)
        fun cards() = manager.activeNotifications.map { it.tag ?: "служба:${it.notification.channelId}" }
        fun wait(what: String, block: suspend () -> Unit) = runBlocking { withTimeoutOrNull(60_000) { block(); true } ?: throw AssertionError("не дождались: $what. В шторке: ${cards()}") }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val timur = Messenger(okHttpEngine(), BuildConfig.SERVER, ClientInfo("android-native/test", "QuazarAndroid/test"), Journey.MemoryStore(), Journey.MemoryBlobs(), JvmCrypto, scope, lines = SoftLines(), roomLines = SoftRooms())
        // Вход мог остаться от другой проверки.
        runBlocking { app.signedIn()?.let { app.messenger.signOut(true) }; app.pushes.google.value = false; app.background.turn(true) }
        try {
            runBlocking { app.messenger.signIn(TestLogin.token(BuildConfig.SERVER, "+79990000018")); timur.signIn(TestLogin.token(BuildConfig.SERVER, "+79990000019")) }
            val marta = app.account!!
            val his = (timur.session.value as SessionState.SignedIn).account
            wait("ключ Марты") { marta.keys.first { it == KeyStatus.Ready } }
            wait("линия") { app.background.line.first { it != null }!!.connected.first { it } }
            wait("значок") { while ("служба:line" !in cards()) delay(200) }
            compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
            wait("сон") { app.messenger.sleep(); marta.connected.first { !it } }

            val chat = runBlocking { his.openDirect(marta.myId) }
            runBlocking { his.sendText(chat.id, "Это по своей линии") }
            fun words() = manager.activeNotifications.firstOrNull { it.tag == Place.Chat(chat.id).key }
                ?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it.notification) }?.messages.orEmpty().map { it.text.toString() }
            wait("сообщение") { while (words() != listOf("Это по своей линии")) delay(200) }
            his.calls.start(chat.id, marta.myId)
            wait("звонок") { while (cards().none { it.startsWith("call:") }) delay(200) }
            his.calls.hangUp()
            wait("пропущенный звонок") { while (manager.activeNotifications.none { it.notification.channelId == CallCenter.MISSED }) delay(200) }

            // Выключили: службы нет, сервер адрес забыл, и звонящему сразу говорят правду.
            app.background.turn(false)
            wait("значок убрался") { while ("служба:line" in cards()) delay(200) }
            wait("прежний звонок кончился") { his.calls.now.first { it == null } }
            wait("недоступна") {
                var end: String? = null
                while (end != "Собеседник не в сети") { his.calls.start(chat.id, marta.myId); end = his.calls.now.first { it?.phase == CallPhase.Ended }!!.end; his.calls.now.first { it == null } }
            }
        } finally {
            runBlocking { app.messenger.signOut(true) }
            app.background.turn(true)
            app.pushes.google.value = true
            scope.cancel()
        }
    }

    @Test fun keystoreKeepsRecords() = runBlocking {
        val dir = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "store-test").apply { deleteRecursively() }
        DeviceStore(dir).write("keys/1", ByteArray(300_000) { it.toByte() })
        assertArrayEquals(ByteArray(300_000) { it.toByte() }, DeviceStore(dir).read("keys/1"))
        assertNull(DeviceStore(dir).read("keys/2"))
        dir.deleteRecursively()
        Unit
    }

    /** Звонки с сайтом в настоящем Chrome: он работает рядом с эмулятором (native/tools/site_call.mjs) и подаёт писк вместо микрофона. */
    @Test fun callsWithTheSite() {
        assumeTrue("нужен сайт", InstrumentationRegistry.getArguments().getString("site") == "1")
        allow(Manifest.permission.RECORD_AUDIO)
        allow(Manifest.permission.CAMERA)
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as QuazarApp
        runBlocking { app.messenger.signIn(TestLogin.token(BuildConfig.SERVER, "+79990000001")) }
        val account = app.account!!
        val chat = runBlocking { account.openDirect(account.search("carol").single().id) }
        fun see(text: String) = try { compose.appears(hasText(text, substring = true), 60_000) } catch (e: ComposeTimeoutException) {
            throw AssertionError("Не видно «$text». На экране:\n${compose.onAllNodes(isRoot()).printToString()}", e)
        }
        fun tap(label: String) { compose.appears(hasContentDescription(label), 60_000); compose.onNode(hasContentDescription(label)).performClick() }
        fun talking() {
            compose.appears(hasContentDescription("Выключить микрофон"), 60_000)
            // Пока не соединились, last — ещё прошлый звонок.
            runBlocking { withTimeout(30_000) { account.calls.now.first { it?.phase == CallPhase.Active } } }
            val line = (app.lines as WebRtc).last!!
            // Писк слышен, а не просто приходят пакеты.
            runBlocking { withTimeout(30_000) { line.voices.first { it.peer > 0.06f }; while (line.packets().let { minOf(it.first, it.second) } < 50) delay(200) } }
        }

        // Новому телефону приложение один раз предлагает открыть переписку: закрываем, чтобы потом увидеть чаты.
        if (runBlocking { withTimeout(30_000) { account.keys.first { it != KeyStatus.Checking } } } is KeyStatus.NeedsKeys) {
            see("Личная переписка")
            tap("Назад")
        }
        compose.activityRule.scenario.onActivity { app.center.call(it, account, chat.id, chat.peer(account.myId)!!.id) }
        talking()
        // Сайт включает камеру первым, мы — следом.
        fun watching(what: String, more: Long = 15) {
            compose.appears(hasContentDescription(what), 60_000)
            val line = (app.lines as WebRtc).last!!
            runBlocking { withTimeout(30_000) { val before = line.frames().second; while (line.frames().second < before + more) delay(200) } }
        }
        watching("Видео собеседника")
        tap("Включить камеру")
        runBlocking { withTimeout(30_000) { val line = (app.lines as WebRtc).last!!; while (line.frames().first < 15) delay(200) } }
        shot("site-1-talking")
        Thread.sleep(5_000) // Сайт за это время убеждается, что слышит и видит нас.
        tap("Завершить звонок")
        see("Звонок завершён")
        // Теперь звонит сайт, и он же кладёт трубку.
        tap("Принять")
        talking()
        // Экран почти не меняется, поэтому и кадров в нём немного.
        watching("Экран собеседника", 1)
        shot("site-2-screen")
        see("Звонок завершён")
        shot("site-3-ended")
        // Сайт заходит в Комнату первым — мы видим это над чатами и идём следом.
        see("Вера там")
        compose.onNode(hasText("Вера там", substring = true)).performClick()
        see("Комната, 2 из")
        val her = chat.peer(account.myId)!!.id
        runBlocking { withTimeout(30_000) { account.rooms.voices.first { (it[her] ?: 0f) > 0.06f } } }
        shot("site-4-room")
        Thread.sleep(5_000) // Сайт за это время слышит нас.
        tap("Выйти из Комнаты")
    }

    /** Командой, а не grantRuntimePermission: того на Android 8 ещё нет. */
    private fun allow(permission: String) = InstrumentationRegistry.getInstrumentation().run {
        val output = uiAutomation.executeShellCommand("pm grant ${targetContext.packageName} $permission")
        ParcelFileDescriptor.AutoCloseInputStream(output).use { it.readBytes() }
        check(targetContext.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) { "не разрешено: $permission" }
    }

    private fun rotate() {
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        for (side in listOf(UiAutomation.ROTATION_FREEZE_90, UiAutomation.ROTATION_FREEZE_0)) {
            check(automation.setRotation(side)) { "экран не повернулся" }
            val wide = side == UiAutomation.ROTATION_FREEZE_90
            compose.waitUntil("экран повернулся", 20_000) {
                var turned = false
                compose.activityRule.scenario.onActivity { turned = (it.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE) == wide }
                turned
            }
            compose.waitForIdle()
        }
    }

    private fun shot(name: String) {
        println("Шаг: $name")
        compose.waitForIdle()
        val dir = File(InstrumentationRegistry.getInstrumentation().targetContext.getExternalFilesDir(null), "screens").apply { mkdirs() }
        InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()?.let { image ->
            File(dir, "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
}
