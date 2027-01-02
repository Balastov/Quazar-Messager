package ru.quazarmsg.next

import android.Manifest
import android.content.Intent
import android.webkit.MimeTypeMap
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import androidx.test.platform.app.InstrumentationRegistry
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.coroutines.launch
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.rules.TestRule
import org.junit.runner.RunWith
import org.junit.runners.model.Statement
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import ru.quazarmsg.core.SoftLines
import ru.quazarmsg.core.SoftRooms
import ru.quazarmsg.core.call.CallLines
import ru.quazarmsg.core.chat.SecretStore
import ru.quazarmsg.core.room.RoomLines
import java.io.File
import javax.crypto.spec.SecretKeySpec

class LocalApp : QuazarApp() {
    override val lines: CallLines = SoftLines()
    override val roomLines: RoomLines = SoftRooms()
    override fun openStore(): SecretStore = DeviceStore(File(filesDir, "store")) { SecretKeySpec(ByteArray(32) { 3 }, "AES") }
    // Robolectric не сообщает, что приложение вышло на экран.
    override fun onCreate() { super.onCreate(); scope.launch { messenger.wake() } }
}

/** Сценарий без эмулятора: QUAZAR_SERVER=http://127.0.0.1:8000 и запущенный native/tools/test_server.py. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = LocalApp::class, qualifiers = "ru-w411dp-h891dp-420dpi")
class JourneyLocalTest {
    private val compose = createAndroidComposeRule<MainActivity>()
    @get:Rule val rules: RuleChain = RuleChain.outerRule(TestRule { base, _ ->
        object : Statement() { override fun evaluate() { assumeTrue("нужен свой сервер", BuildConfig.SERVER.startsWith("http://")); base.evaluate() } }
    }).around(compose)

    private fun deliver(intent: Intent) = compose.activityRule.scenario.onActivity { InstrumentationRegistry.getInstrumentation().callActivityOnNewIntent(it, intent) }.let {}

    @Test fun journey() {
        // Уведомления Journey приносит сама.
        (InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as QuazarApp).pushes.google.value = true
        shadowOf(RuntimeEnvironment.getApplication()).grantPermissions(Manifest.permission.POST_NOTIFICATIONS, Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA)
        // Android знает тип по расширению, а Robolectric — только подсказанное.
        shadowOf(MimeTypeMap.getSingleton()).addExtensionMimeTypeMapping("jpg", "image/jpeg")
        Journey(compose, ::deliver) { name -> compose.onRoot().captureRoboImage("build/journey/$name.png") }.run()
    }
}
