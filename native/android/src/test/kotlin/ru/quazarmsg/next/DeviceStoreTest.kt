package ru.quazarmsg.next

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import ru.quazarmsg.core.crypto.KeyException
import kotlinx.coroutines.runBlocking
import javax.crypto.spec.SecretKeySpec

@RunWith(RobolectricTestRunner::class)
@Config(application = android.app.Application::class)
class DeviceStoreTest {
    @get:Rule val folder = TemporaryFolder()
    private val key = SecretKeySpec(ByteArray(32) { 7 }, "AES")
    private val store by lazy { DeviceStore(folder.root) { key } }

    @Test fun keepsAndReplaces() = runTest {
        assertNull(store.read("keys/1"))
        store.write("keys/1", "первое".encodeToByteArray())
        store.write("keys/1", "второе".encodeToByteArray())
        assertArrayEquals("второе".encodeToByteArray(), store.read("keys/1"))
        assertFalse("на диске открытый текст", folder.root.listFiles()!!.any { "второе" in it.readText() })
    }

    @Test fun deletesOnlyByPrefix() = runTest {
        for (name in listOf("data/1/chats", "data/1/messages/5", "data/12/chats", "keys/1")) store.write(name, byteArrayOf(1))
        store.deleteAll("data/1/")
        assertNull(store.read("data/1/chats"))
        assertNull(store.read("data/1/messages/5"))
        assertArrayEquals(byteArrayOf(1), store.read("data/12/chats"))
        assertArrayEquals(byteArrayOf(1), store.read("keys/1"))
    }

    @Test fun swappedOrDamagedRecordIsAnError() = runTest {
        store.write("a", byteArrayOf(1))
        store.write("b", byteArrayOf(2))
        val files = folder.root.listFiles()!!.associateBy { it.name }
        files.getValue("a").writeBytes(files.getValue("b").readBytes())
        assertThrows(KeyException::class.java) { runBlocking { store.read("a") } }
        files.getValue("b").writeBytes(byteArrayOf(1, 2))
        assertThrows(KeyException::class.java) { runBlocking { store.read("b") } }
    }
}
