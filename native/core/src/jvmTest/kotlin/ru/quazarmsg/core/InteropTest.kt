package ru.quazarmsg.core

import kotlinx.serialization.json.*
import ru.quazarmsg.core.crypto.*
import kotlin.test.*

/** Совместимость с сайтом: эталон выдал web/scripts/native-core-vectors.ts. */
class InteropTest {
    private val v = Json.parseToJsonElement(javaClass.getResource("/web-vectors.json")!!.readText()).jsonObject
    private fun JsonElement.s(name: String) = jsonObject.getValue(name).jsonPrimitive.content
    private fun JsonElement.b(name: String) = s(name).fromBase64()!!
    private fun key(name: String) = AccountKey(v.getValue(name).b("seed"))

    /** Отдаёт заранее известные байты вместо случайных. */
    private class Scripted(private val bytes: ByteArray) : PlatformCrypto by JvmCrypto {
        private var at = 0
        override fun random(size: Int) = bytes.copyOfRange(at, at + size).also { at += size }
    }

    @Test fun boxesMatchTweetnaclByteForByte() {
        for (case in v.getValue("boxes").jsonArray) {
            val message = case.b("message")
            assertEquals(case.s("publicKey"), Nacl.publicKey(case.b("secret")).toBase64())
            val boxed = Nacl.box(message, case.b("nonce"), case.b("theirPublic"), case.b("secret"))
            assertEquals(case.s("boxed"), boxed.toBase64(), "размер ${message.size}")
            assertContentEquals(message, Nacl.boxOpen(boxed, case.b("nonce"), case.b("theirPublic"), case.b("secret")))
        }
    }

    @Test fun messagesAreIdenticalToTheSite() {
        val alice = key("alice"); val bob = key("bob")
        for (case in v.getValue("messages").jsonArray) {
            val text = case.s("text")
            assertEquals(case.s("enc2"), Envelope(Scripted(case.b("random"))).encrypt(text, bob.publicKeyBytes, alice.publicKeyBytes))
            assertEquals(text, Envelope.decrypt(case.s("enc2"), listOf(bob.seed)))
            assertEquals(text, Envelope.decrypt(case.s("enc2"), listOf(key("old").seed, alice.seed)))
            assertEquals(text, Envelope.decrypt(case.s("enc1"), listOf(bob.seed)))
            assertNull(Envelope.decrypt(case.s("enc2"), listOf(key("old").seed)))
        }
    }

    @Test fun damagedMessagesAreRejected() {
        val bob = key("bob")
        val raw = v.getValue("messages").jsonArray[0].s("enc1").removePrefix("ENC1:").fromBase64()!!
        for (i in raw.indices) {
            val bad = raw.copyOf().also { it[i] = (it[i].toInt() xor 1).toByte() }
            assertNull(Envelope.decrypt("ENC1:" + bad.toBase64(), listOf(bob.seed)), "байт $i")
        }
        for (bad in listOf("ENC2:", "ENC2:!!!", "ENC2:AAAAAAAAAAA=", "ENC2://///wAAAAAA", "ENC1:AAAA", "текст")) {
            assertNull(Envelope.decrypt(bad, listOf(bob.seed)))
        }
    }

    @Test fun archiveFromTheSiteOpens() {
        val alice = key("alice")
        val archive = KeyArchive(JvmCrypto)
        assertEquals(listOf(key("old").publicKey), archive.open(v.s("archive"), "alice-id", alice)!!.map { it.publicKey })
        assertNull(archive.open(v.s("archive"), "bob-id", alice))
        assertNull(archive.open(v.s("archive"), "alice-id", key("bob")))
        val mine = archive.seal("alice-id", alice, listOf(key("old"), key("bob")))
        assertEquals(2, archive.open(mine, "alice-id", alice)!!.size)
    }

    @Test fun passkeyCopyFromTheSiteOpens() {
        val site = v.getValue("passkey"); val backup = PasskeyBackup(JvmCrypto); val prf = site.s("prf").fromBase64()!!
        assertEquals(site.s("salt"), backup.salt().toBase64())
        assertEquals(key("alice").publicKey, backup.open(site.s("blob"), prf, site.s("userId"))?.publicKey)
        assertNull(backup.open(site.s("blob"), prf, "bob-id"))
        assertNull(backup.open(site.s("blob"), ByteArray(32), site.s("userId")))
        assertNull(backup.open("PKB1:AAAA", prf, site.s("userId")))
        assertEquals(key("bob").publicKey, backup.open(backup.seal(key("bob"), prf, "bob-id"), prf, "bob-id")?.publicKey)
    }

    @Test fun backupFromTheSiteOpens() {
        val backup = v.getValue("backup")
        assertEquals(key("alice").publicKey, KeyBackup(JvmCrypto).open(backup.s("blob"), backup.s("password")).publicKey)
        assertFailsWith<KeyException> { KeyBackup(JvmCrypto).open(backup.s("blob"), "другой пароль") }
    }

    @Test fun keysFromAnotherDeviceOpen() {
        val t = v.getValue("transfer").jsonObject
        val json = Json { ignoreUnknownKeys = true }
        val flow = json.decodeFromJsonElement<PairView>(t.getValue("flow"))
        val receiver = DeviceTransfer.Receiver(AccountKey(t.b("receiverSeed")), "", t.s("receiverNonce"))
        val transfer = DeviceTransfer(JvmCrypto)
        assertEquals(t.s("binding"), transfer.binding(flow))
        assertEquals(t.s("number").toInt(), transfer.number(flow))
        assertEquals(flow.commitment, transfer.commitment(receiver))
        val box = json.decodeFromJsonElement<EncryptedDeviceKeys>(t.getValue("box"))
        val keys = transfer.open(box, flow, receiver)
        assertEquals(key("alice").publicKey, keys.current.publicKey)
        assertEquals(listOf(key("old").publicKey), keys.archived.map { it.publicKey })
        assertFailsWith<KeyException> { transfer.open(box, flow.copy(deviceName = "Другое"), receiver) }
        assertFailsWith<KeyException> { transfer.checkUpdate(flow, flow.copy(approverNonce = t.s("receiverNonce")), receiver) }
        assertFailsWith<KeyException> { transfer.checkUpdate(flow, flow.copy(approverPublicKey = key("bob").publicKey), receiver) }
        assertEquals(t.s("secretLength").toInt(), transfer.newReceiver().secret.length)
    }

    @Test fun filesFromTheSiteOpen() {
        val file = v.getValue("file"); val blob = file.b("blob")
        assertContentEquals(file.b("plain"), Nacl.secretboxOpen(blob.copyOfRange(24, blob.size), blob.copyOf(24), file.b("key")))
    }

    @Test fun safetyCodeIsTheSameOnBothSides() {
        val alice = v.getValue("alice").s("publicKey"); val bob = v.getValue("bob").s("publicKey")
        val code = SafetyCode.of(alice, bob, JvmCrypto)!!
        assertEquals(v.s("fingerprint"), code.toString())
        assertEquals(code, SafetyCode.of(bob, alice, JvmCrypto))
        assertEquals(code, SafetyCode.parse(" QZV1:${code.digits}\n"))
        assertEquals(12, code.groups.size)
        for (other in listOf("", code.digits, "QZV1:123", "QZV1:${code.digits}0", "QZV1:" + "١".repeat(60), "https://quazar-msg.ru")) assertNull(SafetyCode.parse(other), other)
        assertNull(SafetyCode.of(alice, "не ключ", JvmCrypto))
    }
}
