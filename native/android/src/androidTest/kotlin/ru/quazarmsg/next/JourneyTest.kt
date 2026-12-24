package ru.quazarmsg.next

import android.Manifest
import android.app.UiAutomation
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.Build
import android.os.ParcelFileDescriptor
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.IOException

/** На эмуляторе, с настоящим Android Keystore. Снимки забирает native/tools/emulator.sh. */
@RunWith(AndroidJUnit4::class)
class JourneyTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test fun journey() {
        allow(Manifest.permission.RECORD_AUDIO)
        allow(Manifest.permission.CAMERA)
        if (Build.VERSION.SDK_INT >= 33) allow(Manifest.permission.POST_NOTIFICATIONS)
        val pushes = (InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as QuazarApp).pushes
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

    @Test fun keystoreKeepsRecords() = runBlocking {
        val dir = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "store-test").apply { deleteRecursively() }
        DeviceStore(dir).write("keys/1", ByteArray(300_000) { it.toByte() })
        assertArrayEquals(ByteArray(300_000) { it.toByte() }, DeviceStore(dir).read("keys/1"))
        assertNull(DeviceStore(dir).read("keys/2"))
        dir.deleteRecursively()
        Unit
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
