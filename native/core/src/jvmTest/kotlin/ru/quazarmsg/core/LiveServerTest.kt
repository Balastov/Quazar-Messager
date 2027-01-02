package ru.quazarmsg.core

import io.ktor.client.engine.okhttp.OkHttp
import kotlinx.coroutines.delay
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import ru.quazarmsg.core.guide.BoardItem
import ru.quazarmsg.core.guide.BoardPoint
import ru.quazarmsg.core.guide.Visits
import ru.quazarmsg.core.guide.Visit
import ru.quazarmsg.core.api.*
import ru.quazarmsg.core.call.*
import ru.quazarmsg.core.chat.*
import ru.quazarmsg.core.crypto.*
import ru.quazarmsg.core.room.*
import ru.quazarmsg.core.star.Occupant
import ru.quazarmsg.core.star.RoomKind
import ru.quazarmsg.core.star.StarInvite
import ru.quazarmsg.core.star.StarKind
import ru.quazarmsg.core.star.RoomDays
import ru.quazarmsg.core.guide.QueueDecision
import ru.quazarmsg.core.guide.sameName
import ru.quazarmsg.core.guide.splitNames
import ru.quazarmsg.core.star.Stars
import ru.quazarmsg.core.star.TaskDraft
import java.util.concurrent.ConcurrentHashMap
import kotlin.test.*
import kotlin.time.Clock
import kotlin.time.Duration.Companion.hours

/**
 * Ядро против настоящего сервера (native/tools/test_server.py). Идёт, только если задан
 * QUAZAR_TEST_SERVER, например http://127.0.0.1:8000. Аккаунты общие, поэтому это один сценарий.
 */
class LiveServerTest {
    private val server = System.getenv("QUAZAR_TEST_SERVER")
    private val password = "quazar-test-1"
    private val phones = mapOf("alice" to "+79990000001", "bob" to "+79990000002", "carol" to "+79990000003", "yana" to "+79990000017", "dasha" to "+79990000004", "egor" to "+79990000005", "zoya" to "+79990000006", "galya" to "+79990000007", "fedor" to "+79990000008", "ira" to "+79990000009", "kirill" to "+79990000010", "lena" to "+79990000011", "marta" to "+79990000018", "timur" to "+79990000019")

    private class MemoryStore : SecretStore {
        val files = ConcurrentHashMap<String, ByteArray>()
        override suspend fun read(name: String) = files[name]
        override suspend fun write(name: String, value: ByteArray) { files[name] = value }
        override suspend fun delete(name: String) { files.remove(name) }
        override suspend fun deleteAll(prefix: String) { files.keys.removeIf { it.startsWith(prefix) } }
    }

    private class MemoryBlobs : BlobCache {
        private val files = ConcurrentHashMap<String, ByteArray>()
        override suspend fun read(id: String) = files[id]
        override suspend fun write(id: String, blob: ByteArray) { files[id] = blob }
        override suspend fun clear() = files.clear()
    }

    private inner class Device(val store: MemoryStore = MemoryStore(), awake: Boolean = true) {
        val lines = SoftLines()
        val rooms = SoftRooms()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val messenger = Messenger(OkHttp.create(), server!!, ClientInfo("android-native/test", "QuazarAndroid/test Android"), store, MemoryBlobs(), JvmCrypto, scope, awake, lines, rooms)
        lateinit var token: String
        suspend fun signIn(who: String): Account {
            token = TestLogin.token(server, phones.getValue(who))
            messenger.signIn(token)
            return account()
        }
        fun account() = (messenger.session.value as SessionState.SignedIn).account
        /** Как закрытое приложение: без выхода. */
        suspend fun kill() { scope.coroutineContext[Job]!!.let { scope.cancel(); it.join() } }
    }

    private suspend fun <T> Flow<T>.until(what: String, test: (T) -> Boolean): T =
        try { withTimeout(15_000) { first(test) } } catch (e: kotlinx.coroutines.TimeoutCancellationException) { fail("не дождались: $what") }

    /** Своя линия для телефонов без Google: приложение спит (соединения /ws нет), а сообщения и звонки доходят. */
    @Test fun liveLine() = runBlocking {
        if (server == null) return@runBlocking
        val caller = Device().signIn("marta")
        caller.keys.until("ключ Марты") { it == KeyStatus.Ready }
        val sleeper = Device(awake = false)
        val asleep = sleeper.signIn("timur")
        asleep.syncKeys()
        val chat = caller.openDirect(asleep.myId)
        val got = kotlinx.coroutines.channels.Channel<LivePush>(kotlinx.coroutines.channels.Channel.UNLIMITED)
        suspend fun next(what: String) = withTimeoutOrNull(15_000) { got.receive() } ?: fail("не дождались: $what")
        val address = "live:" + "5e".repeat(16)
        fun line() = asleep.liveLine(address, "4.4.0", System::currentTimeMillis) { got.send(it) }
        val first = line()
        val running = sleeper.scope.launch { first.run() }
        first.connected.until("линия") { it }
        assertFalse(asleep.connected.value)

        caller.sendText(chat.id, "Спишь?")
        val message = next("сообщение")
        assertEquals("message" to chat.id, message.data["kind"] to message.data["chatId"])
        assertEquals("Спишь?", asleep.incoming(chat.id, message.data.getValue("messageId"))!!.payload)

        caller.calls.start(chat.id, asleep.myId)
        assertEquals("call", next("звонок").data["kind"])
        caller.calls.hangUp()
        assertEquals("call_cancel", next("отмена звонка").data["kind"])
        // Сменили сеть: линия поднимается снова, подтверждённое второй раз не приходит.
        first.restart()
        first.connected.until("линия оборвалась") { !it }
        first.connected.until("линия вернулась") { it }
        // Пока телефона не было, сообщение его дождалось.
        running.cancel(); running.join()
        caller.sendText(chat.id, "А теперь?")
        caller.outbox.until("отправлено") { it.isEmpty() }
        delay(500)
        val second = line()
        val resumed = sleeper.scope.launch { second.run() }
        assertEquals("А теперь?", asleep.incoming(chat.id, next("сообщение из ожидания").data.getValue("messageId"))!!.payload)
        assertTrue(asleep.testPush(address).ok)
        assertEquals("general", next("пробное").channel)
        assertTrue(got.tryReceive().isFailure, "лишнее уведомление")
        // Сервер забыл телефон: приложение представится снова само.
        sleeper.messenger.login.unregisterPush(address)
        second.restart()
        second.connected.until("линия оборвалась") { !it }
        second.connected.until("линия после знакомства") { it }
        // Вход завершили с другого устройства: линия закрывается, и приложение узнаёт об этом сразу.
        Device().also { it.signIn("timur"); it.messenger.eject() }
        sleeper.messenger.session.until("выход") { it is SessionState.SignedOut }
        resumed.cancel()
    }

    /** Ключ доступа на настоящем сервере: добавить, войти им на новом телефоне, открыть переписку. */
    @Test fun passkeys() = runBlocking {
        if (server == null) return@runBlocking
        val phone = Device()
        val account = phone.signIn("dasha")
        account.keys.until("ключ Дарьи") { it == KeyStatus.Ready }
        for (atOnce in listOf(true, false)) {
            val finger = SoftPasskeys(atOnce)
            val added = account.addPasskey(finger, "Телефон Дарьи")
            assertNotNull(added.keyBackup, "переписка легла в ключ доступа")
            assertEquals(if (atOnce) 1 else 2, finger.touches)
            assertTrue(account.passkeys().any { it.id == added.id && it.name == "Телефон Дарьи" })

            // Новый телефон: ни звонка, ни второго устройства, и экран «Откройте переписку» не мелькает.
            val fresh = Device()
            fresh.messenger.signIn(finger)
            assertTrue(fresh.store.files.keys.any { it.startsWith("keys/") }, "ключ переписки на месте до первого экрана")
            fresh.account().keys.until("переписка открыта") { it != KeyStatus.Checking }.let { assertEquals(KeyStatus.Ready, it) }

            // Вошли иначе, переписку открыли ключом доступа.
            val other = Device()
            val again = other.signIn("dasha")
            again.keys.until("ключей нет") { it is KeyStatus.NeedsKeys }
            again.openWithPasskey(finger, again.passkeys())
            assertEquals(KeyStatus.Ready, again.keys.value)

            again.removePasskey(added)
            assertFailsWith<ApiException> { Device().messenger.signIn(finger) }.let { assertEquals(401, it.status) }
            fresh.kill(); other.kill()
        }
        phone.kill()
    }

    /** Новое приложение поверх прежнего: вход и ключи на месте, а чужие ключи не уходят на сервер. */
    @Test fun takeOver() = runBlocking {
        if (server == null) return@runBlocking
        val laptop = Device()
        val account = laptop.signIn("egor")
        account.keys.until("ключ Егора") { it == KeyStatus.Ready }
        fun saved(device: Device, id: String) = QuazarJson.parseToJsonElement(device.store.files.getValue("keys/$id").decodeToString()).jsonObject
        val seed = saved(laptop, account.myId).getValue("current").jsonPrimitive.content
        fun key(seed: String, owner: String?, current: Boolean) = OldKey(seed, AccountKey(seed.fromBase64()!!).publicKey, owner, current)
        fun fresh() = JvmCrypto.random(32).toBase64()
        val older = fresh(); val stray = fresh(); val stranger = fresh()

        val profile = buildJsonObject { put("id", account.myId); put("username", "egor"); put("theme", "quazar"); put("is_premium", false) }
        val old = OldApp(laptop.token, profile, listOf(key(seed, account.myId, true), key(older, account.myId, false), key(stray, null, false),
            key(stranger, "somebody", false), key(fresh(), account.myId, false).copy(publicKey = "другой")), trusted = buildJsonObject {
            put("x", 1)
            putJsonObject("somebody") { put("publicKey", "ключ"); put("fingerprint", "1"); put("trustedAt", "2026-01-01T00:00:00Z"); put("verifiedAt", "2026-01-02T00:00:00Z") }
        })
        val phone = Device()
        repeat(2) { phone.messenger.takeOver(old) }
        assertEquals(setOf("session", "keys/${account.myId}", "keys/somebody", "stray-keys", "trust/${account.myId}"), phone.store.files.keys.toSet())
        assertEquals(listOf(older), saved(phone, account.myId).getValue("old").jsonArray.map { it.jsonPrimitive.content })
        phone.messenger.restore()
        val moved = phone.account()
        assertEquals(account.myId, moved.myId)
        assertEquals(mapOf("somebody" to PeerKey("ключ", PeerKey.State.Verified)), moved.peers.value, "сверенное в прежнем приложении остаётся сверенным")
        moved.keys.until("переписка открыта сразу") { it != KeyStatus.Checking }.let { assertEquals(KeyStatus.Ready, it) }

        // Прежний ключ попал в архив аккаунта, ничей — нет.
        val api = QuazarApi(OkHttp.create(), server, ClientInfo("android-native/test", "QuazarAndroid/test Android")).also { it.token = laptop.token }
        val now = AccountKey(seed.fromBase64()!!)
        withTimeout(15_000) {
            while (true) {
                val there = api.keyArchives().filter { it.forKey == now.publicKey }.flatMap { KeyArchive(JvmCrypto).open(it.blob, account.myId, now).orEmpty() }.map { it.seed.toBase64() }
                assertFalse(stray in there)
                if (older in there) break
                kotlinx.coroutines.delay(100)
            }
        }

        // Ключ аккаунта лежал без имени владельца: сверяем с сервером и ставим сами.
        val unsure = Device()
        unsure.messenger.takeOver(OldApp(laptop.token, profile, listOf(key(seed, null, true))))
        unsure.messenger.restore()
        unsure.account().keys.until("ключ узнан") { it != KeyStatus.Checking }.let { assertEquals(KeyStatus.Ready, it) }

        // Свой вход и свой ключ прежнее приложение не заменяет.
        unsure.messenger.takeOver(old.copy(token = "чужой", keys = listOf(key(fresh(), account.myId, true))))
        assertTrue(laptop.token in unsure.store.files.getValue("session").decodeToString())
        assertEquals(seed, saved(unsure, account.myId).getValue("current").jsonPrimitive.content)

        phone.messenger.signOut(forgetKeys = true)
        assertEquals(setOf("keys/somebody"), phone.store.files.keys.toSet())
        listOf(laptop, phone, unsure).forEach { it.kill() }
    }

    /** Собеседник меняет ключ: не сверенный принимаем с пометкой, сверенный останавливает отправку. */
    @Test fun safetyCodes() = runBlocking {
        if (server == null) return@runBlocking
        val phone = Device()
        val kirill = phone.signIn("kirill")
        kirill.keys.until("ключ Кирилла") { it == KeyStatus.Ready }
        val hers = TestLogin.token(server, phones.getValue("ira"))
        fun key() = AccountKey(JvmCrypto.random(32))
        fun change(key: AccountKey) = TestLogin.changeKey(server, hers, key.publicKey)
        val first = key(); change(first)
        val ira = kirill.search("ira").single { it.username == "ira" }
        val chat = kirill.openDirect(ira.id)
        suspend fun peer(what: String, account: Account = kirill, test: (PeerKey) -> Boolean) = account.peers.until(what) { it[ira.id]?.let(test) == true }.getValue(ira.id)
        val raw = QuazarApi(OkHttp.create(), server, ClientInfo("t", "t")).also { it.token = hers }
        suspend fun sent(text: String, key: AccountKey) = withTimeout(15_000) {
            while (raw.messages(chat.id).none { Envelope.decrypt(it.payload, listOf(key.seed)) == text }) kotlinx.coroutines.delay(50)
        }

        kirill.setActive(chat.id)
        assertEquals(PeerKey(first.publicKey, PeerKey.State.Unverified), peer("ключ Ирины") { true })
        kirill.sendText(chat.id, "раз")
        sent("раз", first)

        val second = key(); change(second)
        val rekeyed = peer("новый ключ принят") { it.state == PeerKey.State.Rekeyed }
        kirill.sendText(chat.id, "два")
        sent("два", second)
        kirill.dismissRekey(ira.id)
        assertEquals(PeerKey.State.Unverified, kirill.peers.value.getValue(ira.id).state)

        // Код у обоих один и тот же; старый код новый ключ не подтверждает.
        val mine = raw.publicKey(kirill.myId)!!
        assertEquals(SafetyCode.of(second.publicKey, mine, JvmCrypto), kirill.safetyCode(rekeyed))
        kirill.verifyPeer(ira.id, second.publicKey)
        assertEquals(PeerKey.State.Verified, kirill.peers.value.getValue(ira.id).state)

        val third = key(); change(third)
        val changed = peer("сверенный ключ сменился") { it.state == PeerKey.State.Changed }
        assertEquals(third.publicKey, changed.publicKey)
        kirill.sendText(chat.id, "три")
        val stuck = kirill.outbox.until("не отправлено") { it.singleOrNull()?.error != null }.single()
        assertTrue("Ключ собеседника изменился" in stuck.error!!)
        assertFailsWith<KeyException> { kirill.sendFile(chat.id, byteArrayOf(1), "a.txt", "text/plain") }
        // Подтвердили код уже устаревшего ключа: отправка по-прежнему стоит.
        kirill.verifyPeer(ira.id, second.publicKey)
        assertEquals(PeerKey.State.Changed, kirill.peers.value.getValue(ira.id).state)

        // Перезапуск ничего не забывает, и ответ из уведомления тоже не уходит.
        phone.kill()
        val later = Device(phone.store, awake = false)
        later.messenger.restore()
        val again = later.account()
        assertTrue("Ключ собеседника изменился" in again.answer(chat.id, "четыре")?.error.orEmpty())
        again.verifyPeer(ira.id, third.publicKey)
        again.retry(stuck.clientId)
        again.flush()
        sent("три", third)
        assertEquals(PeerKey.State.Verified, again.peers.value.getValue(ira.id).state)

        later.messenger.signOut(forgetKeys = false)
        assertTrue("trust/${again.myId}" in later.store.files.keys, "вернётся на этот телефон — сверенное на месте")
        later.kill()
    }

    /** Задачи Звезды: оценка, статус и списанное время. */
    @Test fun taskTime() = runBlocking {
        if (server == null) return@runBlocking
        val phone = Device(); val laptop = Device()
        val fedor = phone.signIn("fedor"); val galya = laptop.signIn("galya")
        listOf(fedor, galya).forEach { it.connected.until("соединение") { on -> on } }
        val starId = fedor.stars.list.until("Звёзды") { it != null }!!.single().id
        val task = fedor.stars.tasks(starId, mine = true).items.single()
        assertEquals(20 to 0, task.estimateHours to task.spentMinutes)
        assertTrue(galya.stars.tasks(starId, mine = true).items.isEmpty())

        val heard = async(start = CoroutineStart.UNDISPATCHED) { withTimeout(10_000) { galya.stars.tasksChanged.first { it == starId } } }
        val request = java.util.UUID.randomUUID().toString()
        val entry = fedor.stars.logTime(task, request, 90, " Собрал слайды ")
        assertEquals(entry.id, fedor.stars.logTime(task, request, 90, "Собрал слайды").id, "повтор не списывает дважды")
        heard.await()
        assertEquals(listOf(Triple(fedor.myId, 90, "Собрал слайды")), galya.stars.taskTime(starId, task.id).map { Triple(it.userId, it.minutes, it.comment) })
        assertEquals(403, assertFailsWith<ApiException> { galya.stars.deleteTime(task, entry) }.status)

        assertEquals("in_progress", fedor.stars.setTaskStatus(task, "in_progress").status)
        assertEquals(null to 90, fedor.stars.setTaskEstimate(task, null).let { it.estimateHours to it.spentMinutes })
        fedor.stars.setTaskEstimate(task, 20); fedor.stars.setTaskStatus(task, "open")
        fedor.stars.deleteTime(task, entry)
        assertEquals(task, fedor.stars.task(starId, task.id))

        // Новая задача: повтор не создаёт вторую, правка не трогает лишнего, пустое очищается.
        val again = java.util.UUID.randomUUID().toString()
        val draft = TaskDraft(" Полить кактус ", galya.myId, "2027-01-15", 3)
        val made = fedor.stars.createTask(starId, again, draft)
        assertEquals(made, fedor.stars.createTask(starId, again, draft))
        assertEquals(listOf<Any?>("Полить кактус", galya.myId, "2027-01-15", 3, fedor.myId), listOf(made.title, made.assigneeId, made.dueOn, made.estimateHours, made.createdBy))
        galya.stars.setTaskStatus(made, "in_progress")
        assertEquals(made.copy(title = "Полить оба", assigneeId = null, dueOn = null, estimateHours = null, status = "in_progress"), fedor.stars.editTask(made, TaskDraft("Полить оба")))
    }

    /** «Созвездие»: этажи, люди в Комнатах, переписка в Спутнике. */
    @Test fun stars() = runBlocking {
        if (server == null) return@runBlocking
        val phone = Device(); val laptop = Device()
        val fedor = phone.signIn("fedor"); val galya = laptop.signIn("galya")
        val info = fedor.stars.list.until("Звёзды Фёдора") { it != null }!!.single()
        assertEquals("Квазар Офис" to 4, info.name to info.memberCount)
        assertEquals(info.id, fedor.stars.current)
        val star = fedor.stars.stars.until("этажи") { it[info.id]?.floors?.size == 2 }.getValue(info.id)
        assertEquals(listOf(listOf("Переговорная", "Кухня", "Дирекция"), listOf("Студия")), star.byFloor().map { (_, rooms) -> rooms.filterNot { it.isLobby }.map { it.name } })
        assertEquals("galya", star.members.first().user.username)

        // Люди в Комнате появляются и исчезают сами.
        val room = star.rooms.first()
        TestLogin.room(server, room.id, galya.myId, true)
        fedor.stars.stars.until("Галина в Комнате") { all -> all.getValue(info.id).let { s -> s.people(s.rooms.first()).map(s::nameOf) == listOf("Галина Ветрова") } }
        TestLogin.room(server, room.id, galya.myId, false)
        fedor.stars.stars.until("Галина вышла") { it.getValue(info.id).voice.isEmpty() }

        // Спутник: чужое — непрочитано, пока не открыли; текст, похожий на служебный, остаётся текстом.
        val talk = star.satellites.first()
        galya.stars.setActive(info.id, talk.id)
        galya.stars.send(info.id, talk.id, "FILE1:{} и @fedor")
        fedor.stars.unread.until("одно новое с упоминанием") { it[talk.id]?.let { u -> u.count >= 1 && u.mentions == 1 } == true }
        fedor.stars.setActive(info.id, talk.id)
        assertTrue(talk.id !in fedor.stars.unread.value)
        val got = fedor.stars.feed(talk.id).value.messages.last()
        assertEquals(Content.Text("FILE1:{} и @fedor"), Payloads.open(got.asMessage().payload).content)

        fedor.stars.react(got, "🔥")
        fedor.stars.send(info.id, talk.id, "Иду", got.asMessage())
        val answer = galya.stars.feed(talk.id).until("ответ с цитатой") { it.messages.last().replyTo?.id == got.id }.messages
        assertEquals("🔥", answer.first { it.id == got.id }.reactions.single().emoji)
        fedor.stars.edit(fedor.stars.feed(talk.id).value.messages.last(), "Бегу")
        galya.stars.feed(talk.id).until("правка") { it.messages.last().text == "Бегу" }
        galya.stars.delete(got)
        fedor.stars.feed(talk.id).until("удаление") { f -> f.messages.none { it.id == got.id } && f.messages.last().replyTo == null }

        // В объявлениях участник не пишет: сообщение остаётся с причиной отказа.
        val news = star.satellites.last()
        fedor.stars.send(info.id, news.id, "Можно?")
        assertTrue("только владелец" in fedor.stars.pending.value.single().error!!)
        fedor.stars.discard(fedor.stars.pending.value.single().clientId)

        // Что смотрели последним, помнит телефон.
        fedor.stars.chooseFloor(info.id, star.floors.last().id)
        eventually("запомнили этаж") { phone.store.files.entries.any { it.key.endsWith("/stars") && star.floors.last().id in it.value.decodeToString().substringAfterLast("place") } }
        phone.kill(); laptop.kill()
    }

    /** Спутник глубже: файлы, ветки и опросы. */
    @Test fun satellite() = runBlocking {
        if (server == null) return@runBlocking
        val phone = Device(); val laptop = Device()
        val fedor = phone.signIn("fedor"); val galya = laptop.signIn("galya")
        listOf(fedor, galya).forEach { it.connected.until("соединение") { on -> on } }
        val star = fedor.stars.stars.until("Звезда") { it.isNotEmpty() }.values.single()
        val talk = star.satellites.first()
        fedor.stars.setActive(star.id, talk.id); galya.stars.setActive(star.id, talk.id)
        val mine = fedor.stars.feed(talk.id); val hers = galya.stars.feed(talk.id)

        // Картинка с подписью, видео с обложкой и обычный файл: доходят байт в байт.
        val jpeg = byteArrayOf(-1, -40, -1) + ByteArray(500) { it.toByte() }
        galya.stars.sendFile(star.id, talk.id, jpeg, "Фото.jpg", "image/jpeg", "Вид из окна")
        val photo = mine.until("картинка") { it.messages.last().file != null }.messages.last()
        val shown = assertIs<Content.Photos>(Payloads.open(photo.asMessage().payload).content)
        assertEquals("Вид из окна", shown.caption)
        assertContentEquals(jpeg, fedor.image(talk.id, shown.images.single()))
        galya.stars.sendFile(star.id, talk.id, ByteArray(900) { 7 }, "Закат & море.mp4", "video/mp4", video = VideoMeta(640.0, 360.0, 12.5), cover = PhotoFile(jpeg, "image/jpeg", 640, 360))
        val film = assertIs<Content.File>(Payloads.open(mine.until("видео") { it.messages.last().file?.video != null }.messages.last().asMessage().payload).content).ref
        assertEquals("Закат & море.mp4" to 12.5, film.name to film.video!!.dur)
        assertContentEquals(jpeg, fedor.image(talk.id, film.video!!.thumb!!))
        assertContentEquals(ByteArray(900) { 7 }, fedor.attachment(talk.id, film.id, film.key))

        // Ветка: ответ виден под корнем как новый, открыли — прочитан.
        galya.stars.send(star.id, talk.id, "Кто дежурит?")
        val root = mine.until("вопрос") { it.messages.last().text == "Кто дежурит?" }.messages.last()
        fedor.stars.openThread(star.id, talk.id, root.id)
        assertEquals(listOf(root.id), fedor.stars.thread(root.id).value.messages.map { it.id })
        fedor.stars.send(star.id, talk.id, "Я", threadId = root.id)
        hers.until("один новый ответ") { f -> f.messages.last().let { it.id == root.id && it.threadCount == 1 && it.threadUnread == 1 } }
        assertTrue(mine.value.messages.last().let { it.id == root.id && it.threadUnread == 0 })
        galya.stars.openThread(star.id, talk.id, root.id)
        assertEquals(listOf("Кто дежурит?", "Я"), galya.stars.thread(root.id).value.messages.map { it.text })
        assertEquals(false, galya.stars.thread(root.id).value.followed)
        assertEquals(0, hers.value.messages.last().threadUnread)
        galya.stars.follow(star.id, talk.id, root.id, true)
        assertEquals(true, galya.stars.thread(root.id).value.followed)
        galya.stars.sendFile(star.id, talk.id, byteArrayOf(1, 2), "график.txt", "text/plain", threadId = root.id)
        val inThread = fedor.stars.thread(root.id).until("файл в ветке") { it.messages.size == 3 }.messages.last()
        fedor.stars.react(inThread, "👍")
        galya.stars.thread(root.id).until("реакция в ветке") { it.messages.last().reactions.size == 1 }
        galya.stars.delete(inThread)
        fedor.stars.thread(root.id).until("ответ удалён") { it.messages.size == 2 }
        mine.until("под корнем снова один") { it.messages.last().threadCount == 1 }

        // Опрос: свой выбор помним, чужие голоса приходят сами.
        fedor.stars.createPoll(star.id, talk.id, "Когда созвон?", listOf("В 15:00", " ", "В 16:00"), multiple = false, anonymous = true, minutes = 60)
        val poll = hers.until("опрос") { it.messages.last().poll != null }.messages.last()
        assertEquals(listOf("В 15:00", "В 16:00"), poll.poll!!.options.map { it.text })
        galya.stars.vote(poll, listOf(1))
        fedor.stars.vote(mine.until("голос Галины") { it.messages.last().poll?.totalVoters == 1 }.messages.last(), listOf(0))
        val both = hers.until("оба голоса") { it.messages.last().poll?.totalVoters == 2 }.messages.last().poll!!
        assertEquals(listOf(1, 1) to listOf(1), both.options.map { it.votes } to both.myVotes)
        fedor.stars.closePoll(poll)
        hers.until("опрос закрыт") { it.messages.last().poll!!.closed }

        galya.stars.delete(root)
        fedor.stars.thread(root.id).until("ветка пропала с корнем") { it.messages.isEmpty() }
        phone.kill(); laptop.kill()
    }

    /** Поиск, прочитанное, ответ из уведомления и о чём уведомлять. */
    @Test fun starNotices() = runBlocking {
        if (server == null) return@runBlocking
        val phone = Device(); val laptop = Device(); val host = Device()
        val fedor = phone.signIn("fedor"); val again = laptop.signIn("fedor"); val galya = host.signIn("galya")
        listOf(fedor, again, galya).forEach { it.connected.until("соединение") { on -> on } }
        val star = fedor.stars.stars.until("Звезда") { it.isNotEmpty() }.values.single()
        val kitchen = star.rooms.first { it.name == "Кухня" }
        val talk = star.satellites.first()

        // Нужное — под страницей свежих, его в ленте ещё нет.
        galya.stars.send(star.id, kitchen.id, "Смета на кофемашину готова")
        repeat(54) { galya.stars.send(star.id, kitchen.id, "Чашка ${it + 1}") }
        assertEquals(emptyList(), galya.stars.pending.value)
        fedor.stars.setActive(star.id, kitchen.id)
        val feed = fedor.stars.feed(kitchen.id)
        val found = fedor.stars.search(star.id, " смету кофемашин ", kitchen.id).single()
        assertTrue(feed.value.messages.none { it.id == found.id })
        assertTrue(fedor.stars.reach(star.id, kitchen.id, found.id))
        assertTrue(feed.value.messages.any { it.id == found.id })
        assertFalse(fedor.stars.reach(star.id, kitchen.id, "нет такого"))
        assertEquals(emptyList(), fedor.stars.search(star.id, "кофемашина", talk.id))
        val page = fedor.stars.search(star.id, "чашка")
        assertEquals(Stars.SEARCH, page.size)
        assertEquals(24, fedor.stars.search(star.id, "чашка", after = page.last()).size)

        // Ответ в ветке находится вместе с корнем, а прочитанное на одном устройстве прочитано и на другом.
        fedor.stars.leave(kitchen.id)
        assertNull(fedor.stars.answer(star.id, kitchen.id, "Несу бариста", found.id))
        assertEquals(found.id, galya.stars.search(star.id, "бариста").single().threadId)
        assertFalse(fedor.stars.isOpen(kitchen.id, null))
        galya.stars.send(star.id, kitchen.id, "Кофе стынет")
        val unread = again.stars.unread.until("новое на втором устройстве") { (it[kitchen.id]?.count ?: 0) > 0 }.getValue(kitchen.id)
        assertEquals(star.id, unread.starId)
        val read = async(start = CoroutineStart.UNDISPATCHED) { again.stars.read.first { kitchen.id in it.ids && !it.others } }
        fedor.stars.markRead(star.id, kitchen.id, null, null)
        withTimeout(10_000) { read.await() }
        assertTrue(kitchen.id !in again.stars.unread.value)
        val news = star.satellites.first { it.announcement }
        assertTrue("только владелец" in fedor.stars.answer(star.id, news.id, "Можно?", null)!!)
        fedor.stars.discard(fedor.stars.pending.value.single().clientId)

        // Уведомления: настройка общая для устройств, тишина Звезды сильнее всего.
        val rules = again.noticeRules.all.until("настройки") { it != null }!!
        assertEquals(NoticeLevel.All, rules.channel(star.id, talk.id, room = false))
        assertEquals(NoticeLevel.Mentions, rules.channel(star.id, kitchen.id, room = true))
        fedor.noticeRules.set(NoticeScope.Channel, talk.id, NoticeLevel.None)
        again.noticeRules.all.until("Спутник молчит") { it!!.channel(star.id, talk.id, false) == NoticeLevel.None }
        fedor.noticeRules.set(NoticeScope.Channel, talk.id, null)
        fedor.noticeRules.set(NoticeScope.Star, star.id, NoticeLevel.Replies, Clock.System.now() + 1.hours)
        val quiet = again.noticeRules.all.until("Звезда молчит") { it!!.channel(star.id, talk.id, false) == NoticeLevel.None }!!
        assertTrue(quiet.getValue(NoticeScope.Star to star.id).muted())
        fedor.noticeRules.set(NoticeScope.Star, star.id, null)
        again.noticeRules.all.until("всё как было") { it!!.isEmpty() }
        phone.kill(); laptop.kill(); host.kill()
    }

    /** Создать Звезду, позвать в неё ссылкой и построить Комнаты и Спутники. */
    @Test fun newStar() = runBlocking {
        if (server == null) return@runBlocking
        val phone = Device(); val laptop = Device()
        val zoya = phone.signIn("zoya"); val egor = laptop.signIn("egor")
        listOf(zoya, egor).forEach { it.connected.until("соединение") { on -> on } }

        assertFalse(egor.stars.limits().work)
        assertTrue("Premium" in assertFailsWith<ApiException> { egor.stars.create("Контора", StarKind.Work) }.message!!)
        // Premium подключили на сайте: телефон узнаёт сразу, входить заново не нужно.
        TestLogin.trial(server, TestLogin.token(server, phones.getValue("egor")))
        egor.premium.until("Premium") { it?.active == true && it.kind == "trial" }
        assertTrue(egor.stars.limits().work)
        assertTrue(zoya.stars.limits().let { it.work && it.owned == 0 && !it.reached })
        val made = zoya.stars.create(" Обсерватория ", StarKind.Work)
        assertEquals("Обсерватория", made.name)
        assertEquals(made.id, zoya.stars.current)
        assertEquals(1, zoya.stars.limits().owned)
        assertTrue(made.canInvite && made.canBuild && made.floors.size == 1)
        // Перечитали список — Звезда на месте.
        zoya.stars.refresh()
        assertTrue(zoya.stars.list.value!!.any { it.id == made.id })

        val invite = zoya.stars.invite(made.id, hours = 24, uses = 1)
        val code = StarInvite.code("Заходи: ${zoya.stars.link(invite)}\nждём")!!
        assertEquals(invite.code, code)
        assertNull(StarInvite.code("просто слова"))
        assertEquals("Обсерватория" to false, egor.stars.preview(code).let { it.name to it.member })
        val joined = egor.stars.join(code)
        assertEquals(made.id, egor.stars.current)
        assertFalse(joined.canBuild)
        zoya.stars.stars.until("Егор вступил") { it.getValue(made.id).members.size == 2 }
        assertEquals("Приглашение недействительно или истекло", assertFailsWith<ApiException> { egor.stars.preview(code) }.message)
        val spare = zoya.stars.invite(made.id, null, null)
        assertEquals(listOf(spare.code), zoya.stars.invites(made.id).map { it.code })
        zoya.stars.revoke(made.id, spare)
        assertEquals(emptyList(), zoya.stars.invites(made.id))

        val news = zoya.stars.createSatellite(made.id, "новости", announcement = true)
        val dome = zoya.stars.createRoom(made.id, "Купол", RoomKind.Kitchen, byInvite = true, made.floors.single().id)
        assertEquals(6, dome.capacity)
        val seen = egor.stars.stars.until("новое у Егора") { all -> all.getValue(made.id).channels.map { it.id }.containsAll(listOf(news.id, dome.id)) }.getValue(made.id)
        assertTrue(seen.satellites.single { it.id == news.id }.announcement)
        assertEquals("invite" to made.floors.single().id, seen.rooms.single { it.id == dome.id }.let { it.access to it.floorId })
        assertEquals(1, zoya.stars.stars.value.getValue(made.id).channels.count { it.id == dome.id })

        // «Игры» доступны всем: вместо Комнат на этажах — Планеты.
        val game = egor.stars.create("Вечерний рейд", StarKind.Gaming)
        val planet = egor.stars.createRoom(game.id, "Рейд", null, byInvite = false, null)
        assertTrue(!game.isWork && planet.roomKind == null)
        phone.kill(); laptop.kill()
    }

    /** «Путеводная»: ученики приходят по общей ссылке, а учитель решает, кто это, и никто не видит чужого. */
    @Test fun guideStar() = runBlocking {
        if (server == null) return@runBlocking
        val phone = Device()
        val teacher = phone.signIn("lena")
        teacher.connected.until("соединение") { it }
        assertEquals(true, teacher.stars.limits().guide)
        val star = teacher.stars.create("Уроки", StarKind.Guide)
        assertTrue(star.isGuide && star.hasRooms && !star.isWork)
        // Без нашей просьбы сервер такие Звёзды не показывает.
        teacher.stars.refresh()
        assertTrue(teacher.stars.list.value!!.single { it.id == star.id }.isGuide)

        val guides = teacher.guides
        val sonya = guides.add(star.id, splitNames("Соня, Ирина"))
        assertEquals(listOf("Соня", "Ирина"), sonya.people.map { it.name })
        val room = teacher.stars.stars.value.getValue(star.id).rooms.single { it.id == sonya.channelId }
        assertTrue(RoomDays.bookable(teacher.stars.stars.value.getValue(star.id), room))
        fun state() = guides.all.value.getValue(star.id)
        val code = state().code
        assertEquals("$server/visit/$code", guides.link(state()))

        fun come(name: String): String {
            val key = TestLogin.pupil(server, code, "device", """{"name":"$name","other":false}""")
            TestLogin.pupil(server, code, "knock", key)
            return key
        }
        suspend fun waits(name: String) = guides.all.until("$name в Очереди") { all -> all[star.id]?.queue?.any { it.name == name } == true }.getValue(star.id).queue.single { it.name == name }

        // Незнакомое устройство: учитель узнаёт Соню.
        val arrived = async(start = CoroutineStart.UNDISPATCHED) { withTimeout(10_000) { guides.arrived.first() } }
        val phoneOfSonya = come("Соня Петрова")
        val first = waits("Соня Петрова")
        assertEquals("Соня Петрова", arrived.await().name)
        assertTrue(first.offSchedule && !first.known && first.channelId == null)
        val person = state().pupils().single { sameName(it.first.name, first.name) }.first
        assertNull(guides.decide(star.id, first, QueueDecision.Same(person)))
        assertEquals("Соня Петрова", state().room(room.id)!!.people.single { it.name == "Соня" }.devices.single().guestName)
        // Дальше её устройство знаем: ждёт в свою Комнату, а учитель туда входит.
        TestLogin.pupil(server, code, "knock", phoneOfSonya.dropLast(1) + ""","channel_id":"${room.id}"}""")
        val again = guides.all.until("Соня узнана") { all -> all[star.id]?.queue?.any { it.known && it.channelId == room.id } == true }.getValue(star.id)
        assertEquals("Соня", again.next!!.name)
        guides.enter(star.id, room.id)
        assertTrue(state().queue.isEmpty())
        assertTrue("admitted" in TestLogin.pupil(server, code, "state", phoneOfSonya))

        // Новый ученик получает свою пустую Комнату.
        come("Петя")
        guides.decide(star.id, waits("Петя"), QueueDecision.Pupil)
        val petya = state().rooms.single { r -> r.people.any { it.name == "Петя" } }
        assertTrue(petya.channelId != room.id && teacher.stars.stars.value.getValue(star.id).rooms.any { it.id == petya.channelId })
        // Незнакомцу отказали.
        come("Некто")
        guides.decide(star.id, waits("Некто"), QueueDecision.No)
        assertTrue(state().queue.none { it.name == "Некто" })
        guides.end(star.id, room.id)
        eventually("встреча кончилась") { "admitted" !in TestLogin.pupil(server, code, "state", phoneOfSonya) }

        val irina = state().room(room.id)!!.people.single { it.name == "Ирина" }
        guides.rename(star.id, irina, " Ирина Петрова ")
        guides.addPerson(star.id, room.id, "Папа", history = true)
        assertEquals(setOf("Соня", "Ирина Петрова", "Папа"), state().room(room.id)!!.people.map { it.name }.toSet())
        guides.unlink(star.id, state().room(room.id)!!.people.single { it.name == "Соня" }.devices.single())
        assertTrue(state().room(room.id)!!.people.all { it.devices.isEmpty() })
        state().room(petya.channelId)!!.people.forEach { guides.remove(star.id, petya.channelId, it) }
        assertTrue(state().isArchive(petya.channelId))
        guides.replaceLink(star.id)
        assertTrue(state().code != code)
        teacher.stars.rename(star.id, room.id, " Соня и мама ")
        assertEquals("Соня и мама", teacher.stars.stars.value.getValue(star.id).rooms.single { it.id == room.id }.name)
        teacher.stars.delete(star.id, petya.channelId)
        assertEquals(listOf(room.id), teacher.stars.stars.value.getValue(star.id).rooms.map { it.id })
        phone.kill()
    }

    /** «Путеводная» глазами ученика. Нужен ещё и LiveKit (QUAZAR_LIVEKIT). */
    @Test fun guidePupil() = runBlocking {
        if (server == null) return@runBlocking
        val desk = Device(); val phone = Device()
        val teacher = desk.signIn("lena"); val pupil = phone.signIn("fedor")
        listOf(teacher, pupil).forEach { it.connected.until("соединение") { on -> on } }
        val star = teacher.stars.create("Занятия", StarKind.Guide)
        val guides = teacher.guides
        guides.load(star.id)
        val code = Visits.code(guides.link(guides.all.value.getValue(star.id)))!!
        val visits = pupil.visits
        suspend fun now(what: String, test: (Visit) -> Boolean) = visits.all.until(what) { all -> all[code]?.let(test) == true }.getValue(code)

        val screen = launch { visits.follow(code) }
        assertEquals("Занятия", now("ссылка открылась") { it.info != null }.info!!.starName)
        assertTrue(visits.visit(code).familiar.isEmpty())
        visits.introduce(code, " Соня ", false)
        val waiting = now("в Очереди") { it.state?.waiting == true }
        assertTrue(!waiting.state!!.approved && waiting.state!!.rooms.isEmpty())
        val entry = guides.all.until("Соня в Очереди") { it[star.id]?.queue?.any { q -> q.name == "Соня" } == true }.getValue(star.id).queue.single()

        // Учитель завёл ей Комнату и впустил: приглашение видно, а входим, когда ответили о микрофоне.
        val room = guides.decide(star.id, entry, QueueDecision.Pupil) ?: guides.all.value.getValue(star.id).rooms.single { r -> r.people.any { it.name == "Соня" } }.channelId
        guides.enter(star.id, room)
        assertEquals(code, visits.admitted.until("впустили") { it != null })
        visits.taken(); visits.join(code, true)
        val stay = pupil.rooms.now.until("Соня в Комнате") { it?.phase == StayPhase.Inside || pupil.rooms.notice.value != null }
        assertNotNull(stay, pupil.rooms.notice.value)
        val me = visits.visit(code).me!!
        assertEquals(RoomGuest(code, me.identity, "Соня"), stay.guest)
        assertEquals(room, stay.channelId)
        val line = phone.rooms.opened.single()
        eventually("микрофон включён") { line.speaks == true }
        TestLogin.room(server, room, me.identity, inside = true)
        now("сервер знает, что она внутри") { it.state?.status == "inside" }
        pupil.rooms.deaf(true); pupil.rooms.hand(true)
        teacher.stars.stars.until("учитель видит руку") { all -> all[star.id]?.voice?.get(room)?.any { it.userId == me.identity && it.hand == true && it.soundOff } == true }

        // Чат и файлы.
        teacher.stars.send(star.id, room, "Прочитайте главу")
        val feed = visits.feed(code, room)
        feed.until("письмо учителя") { f -> f.messages.any { it.text == "Прочитайте главу" } }
        assertEquals(1, now("непрочитанное") { it.unread > 0 }.unread)
        visits.reads(code, room, true)
        now("прочитано") { it.unread == 0 }
        visits.send(code, room, "Хорошо")
        assertTrue(visits.pending.value.isEmpty())
        visits.sendFile(code, room, "ответ".encodeToByteArray(), "Ответ.txt", "text/plain", "Готово")
        val mine = feed.value.messages.takeLast(2)
        assertEquals(listOf("Хорошо", "Готово"), mine.map { it.text })
        assertTrue(mine.all { it.sender?.id == me.identity })
        val file = (Payloads.open(mine.last().asMessage().payload).content as Content.File).ref
        assertEquals("ответ", pupil.attachment(room, file.id, file.key)?.decodeToString())

        // Доска: рисует, правит и стирает, а сервер отдаёт то же, что на экране.
        val slate = visits.board(code, room)!!
        val watching = launch { slate.follow() }
        slate.now.until("доска открылась") { it.loaded && it.editable }
        val stroke = BoardItem.new(BoardItem.STROKE, "blue", me.identity).through(BoardPoint(10.0, 10.0)).through(BoardPoint(50.0, 60.0))
        val dot = BoardItem.new(BoardItem.STROKE, "green", me.identity).through(BoardPoint(0.0, 0.0)).finished()
        slate.put(stroke); slate.put(dot)
        slate.now.until("линии сохранены") { now -> now.items.size == 2 && now.items.all { it.revision > 0 } }
        val note = BoardItem.new(BoardItem.NOTE, "amber", me.identity).movedTo(0.0, 0.0).copy(text = "Правило")
        slate.save(note)
        val kept = slate.now.value.items.single { it.id == note.id }
        assertEquals(listOf(0.0, 0.0, "Правило"), listOf(kept.x, kept.y, kept.text))
        slate.save(kept.movedTo(300.0, 9_000.0))
        // Со старой версией поверх новой не записать, и на доске остаётся новая.
        assertEquals(409, assertFailsWith<ApiException> { slate.save(kept.copy(text = "Старое")) }.status)
        assertEquals(580.0, slate.now.value.items.single { it.id == note.id }.y)
        slate.undo(); slate.undo()
        slate.now.until("обе линии убраны") { now -> now.items.map { it.id } == listOf(note.id) && !now.busy(stroke.id) && !now.busy(dot.id) }
        assertNull(slate.now.value.error)
        val raw = TestLogin.pupil(server, code, "board", """{"identity":"${me.identity}","secret":"${me.secret}","channel_id":"$room"}""")
        assertTrue("Правило" in raw && stroke.id !in raw, raw)

        // Учитель закончил: ученица снаружи и сама обратно не просится.
        guides.end(star.id, room)
        eventually("сервер закончил встречу") { "admitted" !in TestLogin.pupil(server, code, "state", """{"identity":"${me.identity}","secret":"${me.secret}"}""") }
        line.events.ended(RoomEnd.Removed)
        pupil.rooms.now.until("встреча кончилась") { it == null }
        assertEquals("Встреча закончилась", pupil.rooms.notice.until("сказали об этом") { it != null })
        TestLogin.room(server, room, me.identity, inside = false)
        now("ждать нечего") { it.state?.status == "idle" }
        assertEquals(1, slate.now.until("после встречи доску только смотрят") { !it.editable }.items.size)
        slate.remove(slate.now.value.items.single())
        slate.now.until("сказали почему") { it.error == "Сначала войдите в Комнату" && it.items.size == 1 }
        watching.cancel()
        assertNull(visits.admitted.value)
        // Просится снова — теперь её знают; передумала.
        visits.enter(code)
        assertTrue(now("снова в Очереди") { it.state?.waiting == true }.state!!.approved)
        visits.giveUp(code)
        now("ушла из Очереди") { it.state?.status == "idle" }

        // «Я не Соня», а потом всё-таки она.
        visits.notMe(code)
        now("не она") { it.me == null }
        assertEquals(listOf("Соня"), visits.visit(code).familiar)
        visits.choose(code, "Соня")
        now("она") { it.me == me && it.state?.approved == true }
        assertEquals(listOf(star.id), visits.saved.value.map { it.starId })
        // Устройство отвязали: знакомимся заново.
        guides.unlink(star.id, guides.all.value.getValue(star.id).room(room)!!.people.single().devices.single())
        now("ключ больше не подходит") { it.me == null && it.profiles.isEmpty() }
        screen.cancel()
        listOf(desk, phone).forEach { it.kill() }
    }

    /** Голос в Комнатах: вход, микрофон, звонок вместо Комнаты и закрытая дверь. Нужен ещё и LiveKit (QUAZAR_LIVEKIT). */
    @Test fun rooms() = runBlocking {
        if (server == null) return@runBlocking
        val guest = Device(); val host = Device()
        val fedor = guest.signIn("fedor"); val galya = host.signIn("galya")
        listOf(fedor, galya).forEach { it.connected.until("соединение") { on -> on } }
        val star = fedor.stars.stars.until("Звезда") { it.isNotEmpty() }.values.single()
        val (talk, kitchen, board) = star.rooms

        fedor.rooms.enter(star.id, talk.id)
        val inside = fedor.rooms.now.until("Фёдор в Комнате") { it?.phase == StayPhase.Inside || fedor.rooms.notice.value != null }
        assertNotNull(inside, fedor.rooms.notice.value)
        assertEquals("Переговорная", inside.name)
        val line = guest.rooms.opened.single()
        eventually("микрофон включён") { line.speaks == true && line.hushed == emptySet<String>() }
        assertTrue(line.ticket!!.url.startsWith("ws"))
        fedor.rooms.deaf(true)
        eventually("ничего не слышно и не видно") { line.deaf && line.speaks == false }
        fedor.rooms.mute(false)
        eventually("снова в разговоре") { !line.deaf && line.speaks == true }

        // Модератор выключил микрофон, потом вернул право: включить его может только сам Фёдор.
        line.events.allowed(false)
        fedor.rooms.now.until("микрофон отобрали") { it!!.silenced && !it.speaks }
        fedor.rooms.mute(false)
        line.events.allowed(true)
        fedor.rooms.now.until("право вернули") { !it!!.silenced && it.muted }
        eventually("но микрофон молчит") { line.speaks == false }

        // Камера: место даёт сервер, а он должен видеть нас внутри.
        fedor.rooms.camera(true)
        assertEquals("Сначала войдите в Комнату", fedor.rooms.notice.until("отказ") { it != null })
        fedor.rooms.noted()
        assertFalse(fedor.rooms.now.value!!.camera || line.films)
        TestLogin.room(server, talk.id, fedor.myId, inside = true)
        fedor.rooms.camera(true)
        eventually("снимаем") { line.films }
        // Экран Комнаты скрыли — камера гаснет, показали — включается снова.
        fedor.rooms.hidden(true)
        eventually("не снимаем") { !line.films }
        assertTrue(fedor.rooms.now.value!!.camera)
        fedor.rooms.hidden(false)
        eventually("снова снимаем") { line.films }
        line.pictures.value = setOf(Picture(fedor.myId), Picture(galya.myId, screen = true))
        fedor.rooms.pictures.until("две картинки") { it.size == 2 }
        // Право отобрали.
        line.events.dark(null)
        assertEquals("Модератор выключил вашу камеру", fedor.rooms.notice.until("камеру выключили") { it != null })
        fedor.rooms.noted()
        eventually("погасла") { !line.films && !fedor.rooms.now.value!!.camera }
        TestLogin.moderate(server, TestLogin.token(server, "+79990000002"), star.id, talk.id, fedor.myId, "camera", """{"blocked":true}""")
        fedor.stars.stars.until("камеру нельзя") { all -> all.getValue(star.id).people(talk).any { it.userId == fedor.myId && it.unfilmed } }
        fedor.rooms.camera(true)
        assertEquals("Камеру здесь сейчас включить нельзя", fedor.rooms.notice.until("отказ") { it != null })
        fedor.rooms.noted()
        TestLogin.room(server, talk.id, fedor.myId, inside = false)

        fedor.rooms.enter(star.id, kitchen.id)
        fedor.rooms.now.until("перешёл на Кухню") { it?.channelId == kitchen.id && it.phase == StayPhase.Inside }
        assertTrue(line.closed)
        val chat = fedor.openDirect(galya.myId)
        fedor.calls.start(chat.id, galya.myId)
        fedor.rooms.now.until("звонок вместо Комнаты") { it == null }
        eventually("Кухня закрыта") { guest.rooms.opened.last().closed }
        fedor.rooms.enter(star.id, kitchen.id)
        assertEquals("Сначала завершите звонок", fedor.rooms.notice.until("отказ") { it != null })
        fedor.rooms.noted()
        fedor.calls.hangUp()
        fedor.calls.now.until("звонок сброшен") { it?.ours != true }

        // Галина в Дирекции, дверь закрыта: стучимся.
        assertTrue(star.opens(board, fedor.myId), "в пустую Дирекцию можно без стука")
        TestLogin.room(server, board.id, galya.myId, inside = true)
        fedor.stars.stars.until("дверь закрылась") { all -> all.getValue(star.id).let { it.people(board).size == 1 && !it.opens(board, fedor.myId) } }
        fedor.rooms.knock(star.id, board.id)
        fedor.rooms.knock.until("стучимся") { it?.room == "Дирекция" }
        val visitor = galya.rooms.visitors.until("стук") { it.isNotEmpty() }.single()
        assertEquals("Фёдор Мельник" to "Дирекция", visitor.name to visitor.room)
        galya.rooms.answer(visitor, KnockReply.Wait)
        assertEquals("Зал ожидания", fedor.stars.stars.until("зал") { all -> all.getValue(star.id).rooms.any { it.isLobby } }.getValue(star.id).rooms.first { it.isLobby }.name)
        fedor.rooms.doors.until("зовут подождать") { d -> d.any { it.kind == DoorKind.Lobby } }
        galya.rooms.answer(galya.rooms.visitors.until("ждёт") { it.single().waiting }.single(), KnockReply.Admit)
        val door = fedor.rooms.doors.until("впустили") { d -> d.any { it.kind == DoorKind.Admitted } }.first { it.kind == DoorKind.Admitted }
        assertNull(fedor.rooms.knock.value)
        galya.rooms.visitors.until("стука больше нет") { it.isEmpty() }
        fedor.rooms.enter(door.starId, door.channelId)
        fedor.rooms.now.until("вошёл") { it?.name == "Дирекция" && it.phase == StayPhase.Inside }
        assertTrue(fedor.rooms.doors.value.none { it.channelId == board.id })

        // Громкость — только для нас, помнится и в следующей Комнате.
        fedor.rooms.volume(galya.myId, 5f)
        eventually("Галину слышно громче") { guest.rooms.opened.last().volumes == mapOf(galya.myId to 2f) }
        fedor.rooms.volume(galya.myId, 0.4f)

        // Галина — владелец и главная в Дирекции: зовёт, выключает, передаёт звание и выводит.
        galya.rooms.enter(star.id, board.id)
        galya.rooms.now.until("Галина вошла") { it?.phase == StayPhase.Inside }
        TestLogin.room(server, board.id, fedor.myId, inside = true)
        suspend fun fedorIs(what: String, ok: (Occupant) -> Boolean) = galya.stars.stars.until(what) { all -> all.getValue(star.id).people(board).any { it.userId == fedor.myId && ok(it) } }.getValue(star.id)
        val seen = fedorIs("Фёдор виден") { true }
        val his = seen.people(board).single { it.userId == fedor.myId }
        assertTrue(seen.hosts(board, galya.myId) && seen.callsInto(board, galya.myId) && seen.moderates(board, his, galya.myId) && seen.stopsScreen(board, his, galya.myId))
        val mine = fedor.stars.stars.until("Фёдор видит обоих") { it.getValue(star.id).people(board).size == 2 }.getValue(star.id)
        assertFalse(mine.callsInto(board, fedor.myId) || mine.people(board).any { mine.moderates(board, it, fedor.myId) || mine.stopsScreen(board, it, fedor.myId) })
        assertTrue(mine.callsInto(kitchen, fedor.myId))
        // Выключил микрофон или звук сам — видно всем.
        fedorIs("всё включено") { it.micOff == false && !it.soundOff }
        fedor.rooms.mute(true)
        fedorIs("сам выключил микрофон") { it.mute && !it.silenced && !it.soundOff }
        fedor.rooms.deaf(true)
        fedorIs("выключил и звук") { it.mute && it.soundOff }
        fedor.rooms.mute(false)
        fedorIs("снова в разговоре") { !it.mute && !it.soundOff }
        // Поднял руку — видно всем; заговорил надолго — опустилась сама.
        fedor.rooms.hand(true)
        fedorIs("поднял руку") { it.hand == true }
        val voice = guest.rooms.opened.last().voices
        voice.value = mapOf(fedor.myId to 0.5f)
        delay(3_000)
        voice.value = emptyMap()
        delay(500)
        assertEquals(true, fedor.rooms.now.value?.hand)
        voice.value = mapOf(fedor.myId to 0.5f)
        fedorIs("рука опустилась") { it.hand == false }
        assertEquals(false, fedor.rooms.now.value?.hand)
        voice.value = emptyMap()
        galya.rooms.silence(fedor.myId, true)
        fedorIs("микрофон выключен") { it.silenced }
        galya.rooms.silence(fedor.myId, false)
        fedorIs("микрофон вернули") { !it.silenced }
        galya.rooms.unfilm(fedor.myId, true)
        fedorIs("камера запрещена") { it.unfilmed }
        galya.rooms.unfilm(fedor.myId, false)
        fedorIs("камера разрешена") { !it.unfilmed }
        fedor.rooms.expel(galya.myId)
        assertEquals("Недостаточно прав", fedor.rooms.notice.until("отказ") { it != null })
        fedor.rooms.noted()
        galya.rooms.callIn(fedor.myId)
        assertEquals("Этот участник уже в комнате", galya.rooms.notice.until("отказ") { it != null })
        assertTrue(galya.rooms.called.value.isEmpty())
        galya.rooms.noted()
        galya.rooms.crown(fedor.myId)
        fedorIs("Фёдор главный") { it.host }
        galya.rooms.expel(fedor.myId)

        // Вывели: связь закрыта, причина названа.
        guest.rooms.opened.last().events.ended(RoomEnd.Removed)
        assertEquals("Вас вывели из Комнаты", fedor.rooms.notice.until("вывели") { it != null })
        assertNull(fedor.rooms.now.value)
        TestLogin.room(server, board.id, fedor.myId, inside = false)
        galya.stars.stars.until("Фёдор вышел") { it.getValue(star.id).people(board).size == 1 }
        // Позвали — входит без стука.
        galya.rooms.callIn(fedor.myId)
        val invited = fedor.rooms.doors.until("зовут") { d -> d.any { it.kind == DoorKind.Invited } }.single { it.kind == DoorKind.Invited }
        assertEquals("Галина Ветрова" to "Дирекция", invited.from to invited.room)
        assertEquals(setOf(fedor.myId), galya.rooms.called.value)
        fedor.rooms.enter(invited.starId, invited.channelId)
        fedor.rooms.now.until("вошёл по приглашению") { it?.name == "Дирекция" && it.phase == StayPhase.Inside }
        eventually("громкость на месте") { guest.rooms.opened.last().volumes == mapOf(galya.myId to 0.4f) }
        fedor.rooms.volume(galya.myId, 1f)
        eventually("громкость как была") { guest.rooms.opened.last().volumes.isEmpty() }
        TestLogin.room(server, board.id, galya.myId, inside = false)
        guest.kill(); host.kill()
    }

    /** «Совместный просмотр»: Фёдор добавляет и включает, у Галины всё меняется само — и наоборот. */
    @Test fun watchTogether() = runBlocking {
        if (server == null) return@runBlocking
        val guest = Device(); val host = Device()
        val fedor = guest.signIn("fedor"); val galya = host.signIn("galya")
        listOf(fedor, galya).forEach { it.connected.until("соединение") { on -> on } }
        val star = fedor.stars.stars.until("Звезда") { it.isNotEmpty() }.values.single()
        val studio = star.rooms.first { it.name == "Студия" }
        listOf(fedor, galya).forEach { who ->
            who.rooms.enter(star.id, studio.id)
            who.rooms.now.until("в Комнате") { it?.phase == StayPhase.Inside }
            TestLogin.room(server, studio.id, who.myId, inside = true)
        }
        val (mine, theirs) = fedor.rooms.watch to galya.rooms.watch
        listOf(mine, theirs).forEach { it.now.until("состояние") { now -> now != null } }

        assertEquals(422, assertFailsWith<ApiException> { mine.add("https://example.com/film") }.status)
        mine.add("https://example.com/one.mp4")
        mine.add("https://example.com/two.webm")
        val first = theirs.now.until("очередь") { it!!.videos.size == 2 }!!
        assertEquals("file" to "https://example.com/one.mp4", first.current!!.link!!.run { provider to ref })
        assertTrue(first.video!!.shared)
        val now = fedor.stars.stars.until("оба внутри") { it.getValue(star.id).people(studio).size == 2 }.getValue(star.id)
        assertFalse(now.leadsWatching(studio, first.copy(video = first.video!!.copy(ownerId = galya.myId)), fedor.myId))
        assertTrue(now.controlsWatching(studio, first, fedor.myId))

        mine.play(true, 10.0)
        theirs.now.until("пошло") { it!!.video!!.playing && it.position() >= 10 }
        theirs.seek(40.0)
        mine.now.until("перемотали") { it!!.position() >= 40 }
        // Оба разом: ни одна просьба не теряется, хотя версия у второго уже старая.
        val pause = async { mine.play(false) }; val seek = async { theirs.seek(5.0) }
        pause.await(); seek.await()
        mine.now.until("пауза на новом месте") { !it!!.video!!.playing && it.video!!.position in 5.0..7.0 }

        // Длительность узнал плеер; без неё к следующему переходят сами участники, и только один раз.
        mine.describe(first.current!!, "Первый", null)
        theirs.now.until("название") { it!!.current!!.name == "Первый" }
        listOf(async { mine.ended(first.current!!.id) }, async { theirs.ended(first.current!!.id) }).forEach { try { it.await() } catch (_: ApiException) {} }
        val second = theirs.now.until("второй") { it!!.current?.id == first.videos.last().id }!!
        theirs.remove(second.current!!)
        mine.now.until("второго нет") { it!!.videos.size == 1 && it.video!!.itemId == null }
        mine.select(first.videos.first().id)
        mine.remove(first.current!!)
        mine.now.until("пусто") { it!!.videos.isEmpty() }

        fedor.rooms.leave()
        mine.now.until("вышли") { it == null }
        listOf(fedor, galya).forEach { TestLogin.room(server, studio.id, it.myId, inside = false) }
        guest.kill(); host.kill()
    }

    /** Звонки: сервер настоящий, звук подменный. Люди свои: ключи остальных нужны другим проверкам. */
    @Test fun calls() = runBlocking {
        if (server == null) return@runBlocking
        val phone = Device(); val laptop = Device(); val tablet = Device()
        val egor = phone.signIn("egor"); val zoya = laptop.signIn("zoya"); val again = tablet.signIn("zoya")
        for (a in listOf(egor, zoya, again)) a.connected.until("соединение") { it }
        val chat = egor.openDirect(zoya.myId)
        suspend fun Account.phase(want: CallPhase?) = calls.now.until("${user.username}: $want, а там ${calls.now.value}") { it?.phase == want }
        suspend fun ring() {
            egor.calls.start(chat.id, zoya.myId)
            egor.calls.now.until("гудки") { it?.ringing == true }
            for (a in listOf(zoya, again)) assertEquals(chat.id, a.phase(CallPhase.Incoming)!!.chatId)
        }

        // Разговор: отвечает одно устройство, второе замолкает.
        ring()
        zoya.calls.accept()
        again.phase(null)
        assertNotNull(egor.phase(CallPhase.Active)!!.since)
        zoya.phase(CallPhase.Active)
        val (mine, theirs) = phone.lines.opened.single() to laptop.lines.opened.single()
        eventually("пути доставлены") { mine.heard > 0 && theirs.heard > 0 }
        assertTrue(mine.servers.isNotEmpty() && mine.servers.all { it.urls.isNotEmpty() })
        egor.calls.mute(true)
        eventually("микрофон выключен") { egor.calls.now.value?.muted == true && mine.muted }

        // Видео: камера включена, экран скрыли и вернули, камеру отобрали.
        egor.calls.camera(true)
        zoya.calls.now.until("видно Егора") { it?.peerCamera == true && it.seen }
        eventually("камера включена") { mine.camera }
        egor.calls.hidden(true)
        zoya.calls.now.until("экран Егора скрыт") { it?.peerCamera == false }
        assertTrue(!mine.camera && egor.calls.now.value?.camera == true)
        egor.calls.hidden(false)
        zoya.calls.now.until("Егора снова видно") { it?.peerCamera == true }
        mine.events.blind("Камера занята")
        zoya.calls.now.until("камеру отобрали") { it?.peerCamera == false }
        assertEquals("Камера занята", egor.calls.now.value?.cameraTrouble)

        // Пропал звук: звонивший ищет новый путь и находит.
        mine.events.link(Link.Lost)
        egor.calls.now.until("связь прервалась") { it?.lost == Lost.Unknown && it.lostUntil != null }
        egor.calls.now.until("связь вернулась") { it?.lost == null }
        assertEquals(1, mine.restarts)

        // Пропало и вернулось живое соединение: разговор продолжается на том же телефоне.
        phone.messenger.sleep()
        zoya.calls.now.until("собеседник пропал") { it?.lost == Lost.Peer }
        egor.calls.now.until("сами без связи") { it?.lost == Lost.Me }
        phone.messenger.wake()
        zoya.calls.now.until("собеседник вернулся") { it?.lost == null }
        egor.calls.now.until("вернулись") { it?.phase == CallPhase.Active && it.lost == null }

        zoya.calls.hangUp()
        assertNotNull(egor.phase(CallPhase.Ended)!!.talked)
        eventually("микрофоны отпущены") { mine.closed && theirs.closed }
        egor.calls.history.until("разговор в истории") { it?.firstOrNull()?.status == "ended" }
        egor.calls.dismiss()
        egor.phase(null)

        // Отклонили: гаснет везде.
        ring()
        again.calls.hangUp()
        assertEquals("Звонок отклонён", egor.phase(CallPhase.Ended)!!.end)
        zoya.phase(null)

        // Сбросили, пока звонило: у вызываемого это пропущенный.
        val waiting = async { zoya.calls.unanswered.first() }
        ring()
        val id = egor.calls.now.value!!.id
        egor.calls.hangUp()
        assertEquals(id, withTimeout(15_000) { waiting.await() })
        assertEquals(id, zoya.calls.missed(id)?.id)
        zoya.phase(null); again.phase(null)

        // Телефон спал, звонок пришёл уведомлением: сначала «Принять», потом соединение.
        laptop.messenger.sleep()
        ring2(egor, chat.id, again)
        val call = egor.calls.now.value!!
        zoya.calls.ring(CallPush(call.id, chat.id, egor.myId, "Егор", false, kotlin.time.Clock.System.now() + kotlin.time.Duration.parse("45s"), null))
        assertEquals("Егор", zoya.phase(CallPhase.Incoming)!!.name)
        // Второй телефон только проснулся: сервер подтвердил звонок, и он звонит, пока не ответит первый.
        val pad = Device(); val third = pad.signIn("zoya"); pad.messenger.sleep()
        assertTrue(third.calls.ring(CallPush(call.id, chat.id, egor.myId, "Егор", false, kotlin.time.Clock.System.now() + kotlin.time.Duration.parse("45s"), null), confirm = true))
        pad.messenger.wake()
        third.connected.until("проснулся") { it }
        kotlinx.coroutines.delay(5_000)
        assertEquals(CallPhase.Incoming, third.calls.now.value?.phase)
        zoya.calls.accept()
        laptop.messenger.wake()
        zoya.phase(CallPhase.Active); egor.phase(CallPhase.Active)
        third.phase(null); pad.kill()
        // Выход посреди разговора его заканчивает.
        phone.messenger.signOut(false)
        assertEquals("Звонок завершён", zoya.phase(CallPhase.Ended)!!.end)
        // iPhone об отмене уведомлением не узнаёт: соединившись, он видит, что звонка уже нет, и замолкает сам.
        zoya.calls.dismiss(); zoya.phase(null)
        assertTrue(zoya.calls.ring(CallPush("gone", chat.id, egor.myId, "Егор", false, kotlin.time.Clock.System.now() + kotlin.time.Duration.parse("45s"), null), confirm = true))
        zoya.phase(CallPhase.Incoming); zoya.phase(null)
        // Опоздавшее уведомление не звонит.
        again.calls.ring(CallPush("late", chat.id, egor.myId, "Егор", false, kotlin.time.Clock.System.now(), null))
        assertNull(again.calls.now.value)
        listOf(phone, laptop, tablet).forEach { it.kill() }
    }

    private suspend fun eventually(what: String, test: () -> Boolean) {
        repeat(300) { if (test()) return; kotlinx.coroutines.delay(50) }
        fail("не дождались: $what")
    }

    private suspend fun ring2(from: Account, chatId: String, to: Account) {
        from.calls.start(chatId, to.myId)
        to.calls.now.until("звонит") { it?.phase == CallPhase.Incoming }
    }

    /** Секрет, открывающий переписку, с телефона не уходит. */
    @Test fun passkeySecretStaysOnThePhone() = runBlocking {
        val ask = Json.parseToJsonElement("""{"challenge":"AAAA","rpId":"quazar-msg.ru","allowCredentials":[]}""").jsonObject
        val finger = SoftPasskeys()
        finger.create("""{"challenge":"AAAA","rp":{"id":"quazar-msg.ru"},"user":{"id":"dQ"}}""")
        val answer = PasskeyAnswer.signed(finger, ask, ByteArray(32))
        assertEquals(32, answer.prf?.size)
        assertEquals(JsonObject(emptyMap()), answer.json["clientExtensionResults"])
        // Ищем ключ с кавычками: в случайной подписи буквы prf иногда встречаются сами.
        assertFalse("\"prf\"" in answer.json.toString())
    }

    @Test fun wholeConversation() = runBlocking {
        if (server == null) { println("QUAZAR_TEST_SERVER не задан — пропуск"); return@runBlocking }
        val phone = Device(); val laptop = Device()

        val alice = phone.signIn("alice"); val bob = laptop.signIn("bob")
        alice.keys.until("ключ Алисы") { it == KeyStatus.Ready }
        bob.keys.until("ключ Бориса") { it == KeyStatus.Ready }

        // Текст: на сервере шифротекст, у собеседника — исходный.
        val found = alice.search("bob").single { it.username == "bob" }
        val chat = alice.openDirect(found.id)
        assertEquals("Борис Громов", chat.title(alice.myId))
        alice.setActive(chat.id)
        alice.sendText(chat.id, "Привет, Борис! 👋")
        val got = bob.chats.until("чат у Бориса") { list -> list.any { it.id == chat.id && it.lastMessage?.payload == "Привет, Борис! 👋" } }.single { it.id == chat.id }
        assertEquals(1, got.unreadCount)
        val raw = QuazarApi(OkHttp.create(), server, ClientInfo("t", "t")).also { it.token = phone.token }.messages(chat.id).single()
        assertTrue(raw.payload.startsWith("ENC2:"))
        alice.history(chat.id).until("доставлено") { h -> h.messages.singleOrNull()?.status == Message.DELIVERED }

        // Открыл — прочитано у отправителя.
        bob.setActive(chat.id)
        alice.history(chat.id).until("прочитано") { h -> h.messages.single().status == Message.READ }
        assertEquals(0, bob.chats.value.single { it.id == chat.id }.unreadCount)

        // Ответ, реакция, правка, удаление.
        val first = bob.history(chat.id).value.messages.single()
        bob.sendText(chat.id, "И тебе привет", first)
        val reply = alice.history(chat.id).until("ответ") { it.messages.size == 2 }.messages.last()
        assertEquals("Привет, Борис! 👋", reply.replyTo?.payload)
        alice.react(reply, "🔥")
        bob.history(chat.id).until("реакция") { h -> h.messages.last().reactions.map { it.payload } == listOf("🔥") }
        alice.react(alice.history(chat.id).value.messages.last(), "🔥")
        bob.history(chat.id).until("реакция снята") { h -> h.messages.last().reactions.isEmpty() }
        alice.edit(alice.history(chat.id).value.messages.first(), "Привет, Боря!")
        bob.history(chat.id).until("правка") { h -> h.messages.first().let { it.payload == "Привет, Боря!" && it.editedAt != null } && h.messages.last().replyTo?.payload == "Привет, Боря!" }
        alice.typing(chat.id)
        bob.typing.until("печатает") { alice.myId in it[chat.id].orEmpty() }

        // Фото.
        val picture = JvmCrypto.random(200_000)
        alice.sendPhoto(chat.id, picture, "image/jpeg", 640, 480)
        val photo = bob.history(chat.id).until("фото") { it.messages.size == 3 }.messages.last()
        val ref = (Payloads.open(photo.payload).content as Content.Photos).images.single()
        assertContentEquals(picture, bob.image(chat.id, ref))
        alice.sendFile(chat.id, picture, "../смета\u0000.pdf", "application/pdf")
        val file = (Payloads.open(bob.history(chat.id).until("файл") { it.messages.size == 4 }.messages.last().payload).content as Content.File).ref
        assertEquals("смета.pdf", file.name)
        assertContentEquals(picture, bob.attachment(chat.id, file.id, file.key))
        alice.sendVoice(chat.id, picture, "audio/mp4", 3.4, VoiceRef.wave(listOf(0, 10, 500, 1000)))
        val voice = (Payloads.open(bob.history(chat.id).until("голосовое") { it.messages.size == 5 }.messages.last().payload).content as Content.Voice).ref
        assertEquals(listOf(0.0, 0.0, 16.0, 31.0), voice.wave.filterIndexed { i, _ -> i % 12 == 0 })
        repeat(2) { n -> alice.delete(alice.history(chat.id).until("своё") { it.messages.size == 5 - n }.messages.last()); alice.history(chat.id).until("удалено") { it.messages.size == 4 - n } }
        alice.delete(alice.history(chat.id).value.messages.last())
        bob.history(chat.id).until("удаление") { it.messages.size == 2 }

        // Стикер: в сообщении только имя, рисунок — из каталога.
        alice.loadStickers()
        val pack = alice.stickers.value.single { it.id == "noto" }
        assertTrue(pack.license.isNotEmpty() && pack.licenseUrl.startsWith("https://"))
        assertTrue(alice.stickerFile(pack.stickers.first()).decodeToString().startsWith("{"))
        for (s in pack.stickers) assertEquals(s.emoji.replace("\uFE0F", ""), Content.Sticker(pack.id, s.id).emoji?.replace("\uFE0F", ""))
        alice.sendText(chat.id, Payloads.encodeSticker(pack.id, pack.stickers.first().id))
        val sticker = bob.history(chat.id).until("стикер") { it.messages.size == 3 }.messages.last()
        assertEquals(Content.Sticker(pack.id, pack.stickers.first().id), Payloads.open(sticker.payload).content)
        alice.delete(alice.history(chat.id).until("свой стикер") { it.messages.size == 3 }.messages.last())
        bob.history(chat.id).until("стикер удалён") { it.messages.size == 2 }

        // Альбом с подписью и видео с обложкой.
        val photos = List(3) { PhotoFile(JvmCrypto.random(50_000), "image/jpeg", 640, 480 + it) }
        alice.sendPhotos(chat.id, photos, " Отпуск ")
        val album = Payloads.open(bob.history(chat.id).until("альбом") { it.messages.size == 3 }.messages.last().payload).content as Content.Photos
        assertEquals("Отпуск" to listOf(480.0, 481.0, 482.0), album.caption to album.images.map { it.h })
        album.images.zip(photos).forEach { (ref, sent) -> assertContentEquals(sent.bytes, bob.image(chat.id, ref)) }
        alice.sendVideo(chat.id, picture, "закат.mp4", "video/mp4", VideoMeta(1280.0, 720.0, 4.2), photos[0])
        val video = (Payloads.open(bob.history(chat.id).until("видео") { it.messages.size == 4 }.messages.last().payload).content as Content.File).ref
        assertEquals(4.2, video.video!!.dur)
        assertContentEquals(picture, bob.attachment(chat.id, video.id, video.key))
        assertContentEquals(photos[0].bytes, bob.image(chat.id, video.video!!.thumb!!))
        repeat(2) { n -> alice.delete(alice.history(chat.id).until("своё") { it.messages.size == 4 - n }.messages.last()) }
        bob.history(chat.id).until("убрано") { it.messages.size == 2 }

        // «Записная книжка».
        val saved = alice.openSaved()
        alice.setActive(saved.id)
        alice.sendText(saved.id, "купить хлеб")
        alice.history(saved.id).until("заметка") { it.messages.singleOrNull()?.payload == "купить хлеб" }

        // Закрыли и открыли без сети: вход, чаты, лента и ключи — с устройства; написанное ждёт в очереди.
        alice.setActive(chat.id)
        kotlinx.coroutines.delay(1_000)
        phone.kill()
        val offline = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val dead = Messenger(OkHttp.create(), "http://127.0.0.1:9", ClientInfo("t", "t"), phone.store, MemoryBlobs(), JvmCrypto, offline)
        dead.restore()
        val away = (dead.session.value as SessionState.SignedIn).account
        assertTrue(away.chats.value.any { it.id == chat.id })
        away.setActive(chat.id)
        assertEquals(listOf("Привет, Боря!", "И тебе привет"), away.history(chat.id).value.messages.map { it.payload })
        away.sendText(chat.id, "написано без связи")
        kotlinx.coroutines.delay(500)
        assertNull(away.outbox.value.single().error)
        offline.coroutineContext[Job]!!.let { offline.cancel(); it.join() }

        // Разбудило уведомление: соединения нет, но сообщение читается, а ответ и «прочитано» уходят.
        bob.leave(chat.id)
        bob.sendText(chat.id, "Ты где?")
        val asked = bob.outbox.until("вопрос ушёл") { it.isEmpty() }.let { bob.chats.value.single { it.id == chat.id }.lastMessage!! }
        val asleep = Device(phone.store, awake = false)
        asleep.messenger.restore()
        val pocket = asleep.account()
        assertEquals("Ты где?", pocket.incoming(chat.id, asked.id)?.payload)
        // То же для уведомления на iPhone: расширение видит только общее хранилище и ничего в нём не трогает.
        val files = phone.store.files.keys.toSet()
        fun glimpse(store: SecretStore) = Glimpse(OkHttp.create(), server!!, ClientInfo("ios-native/test", "QuazarIOS/test"), store, JvmCrypto)
        assertEquals("Ты где?", glimpse(phone.store).words(chat.id, asked.id))
        assertNull(glimpse(phone.store).words(chat.id, "нет такого"))
        assertNull(glimpse(MemoryStore()).words(chat.id, asked.id))
        assertEquals(files, phone.store.files.keys.toSet())
        assertNull(pocket.answer(chat.id, "Уже еду"))
        assertTrue(pocket.outbox.value.isEmpty())
        pocket.markRead(chat.id, asked.id)
        bob.setActive(chat.id)
        assertEquals(Message.READ, bob.history(chat.id).until("ответ из шторки") { h -> h.messages.any { it.payload == "Уже еду" } }.messages.single { it.id == asked.id }.status)
        assertEquals("написано без связи", bob.history(chat.id).value.messages.dropLast(1).last().payload)
        assertFalse(pocket.connected.value)
        kotlinx.coroutines.delay(1_000)
        asleep.kill()

        val back = Device(phone.store)
        back.messenger.restore()
        val again = back.account()
        again.outbox.until("очередь пуста") { it.isEmpty() }

        // Новый телефон: переписка закрыта, пока ключи не передали со старого.
        val tablet = Device()
        val second = tablet.signIn("alice")
        assertEquals(KeyStatus.NeedsKeys(false), second.keys.until("нужны ключи") { it != KeyStatus.Checking })
        second.setActive(chat.id)
        assertEquals(Content.Locked, Payloads.open(second.history(chat.id).value.messages.first().payload).content)
        val states = async { second.requestKeys("Планшет \"тест\" · Android").toList() }
        val shown = Approver(phone.token, AccountKey(savedSeed(back.store))).approve()
        val seen = withTimeout(20_000) { states.await() }
        assertEquals(KeyRequestState.Done, seen.last(), seen.toString())
        assertEquals(shown, seen.filterIsInstance<KeyRequestState.Number>().single().value)
        second.history(chat.id).until("открылось") { it.messages.first().payload == "Привет, Боря!" }
        assertEquals(KeyStatus.Ready, second.keys.value)

        // Выход: данные стёрты, ключи — по выбору.
        tablet.messenger.signOut(forgetKeys = true)
        assertTrue(tablet.store.files.isEmpty(), tablet.store.files.keys.toString())
        assertIs<SessionState.SignedOut>(tablet.messenger.session.value)
        back.messenger.signOut(forgetKeys = false)
        assertEquals(setOf("keys/${alice.myId}", "trust/${alice.myId}"), back.store.files.keys.toSet())
        back.kill(); tablet.kill(); laptop.kill()
    }

    @Test fun ejectWipesKeysEverywhere() = runBlocking {
        if (server == null) { println("QUAZAR_TEST_SERVER не задан — пропуск"); return@runBlocking }
        val phone = Device()
        val vera = phone.signIn("carol")
        vera.keys.until("ключ Веры") { it == KeyStatus.Ready }
        assertEquals(emptyList(), vera.contacts())
        assertFalse(vera.hasBackup())
        val key = Keyring.name(vera.myId)
        val tablet = Device(MemoryStore().apply { files[key] = phone.store.files.getValue(key) })
        tablet.signIn("carol").keys.until("ключ на втором устройстве") { it == KeyStatus.Ready }

        tablet.messenger.eject()
        assertEquals(SessionState.SignedOut(), tablet.messenger.session.value)
        // Второе устройство узнаёт от сервера и стирает ключи само.
        val out = phone.messenger.session.until("второе устройство вышло") { it is SessionState.SignedOut } as SessionState.SignedOut
        assertTrue("Катапультирование" in out.notice.orEmpty(), "причина: ${out.notice}")
        for ((name, device) in mapOf("планшет" to tablet, "телефон" to phone)) {
            withTimeout(5_000) { while (device.store.files.containsKey(key)) kotlinx.coroutines.delay(50) }
            assertTrue(device.store.files.isEmpty(), "$name: остались ${device.store.files.keys}")
            device.kill()
        }
    }

    @Test fun deletedAccountIsGoneEverywhere() = runBlocking {
        if (server == null) { println("QUAZAR_TEST_SERVER не задан — пропуск"); return@runBlocking }
        val phone = Device(); val tablet = Device()
        val yana = phone.signIn("yana")
        tablet.signIn("yana")
        assertEquals(emptyList(), yana.deletionPlan().stars)
        phone.messenger.deleteAccount(null)
        assertEquals(SessionState.SignedOut(), phone.messenger.session.value)
        assertTrue(phone.store.files.isEmpty(), "остались ${phone.store.files.keys}")
        tablet.messenger.session.until("второе устройство вышло") { it is SessionState.SignedOut }
        assertTrue(runCatching { Device().signIn("yana") }.isFailure, "вход в удалённый аккаунт")
        phone.kill(); tablet.kill()
    }

    private fun savedSeed(store: MemoryStore) =
        Json.parseToJsonElement(store.files.entries.single { it.key.startsWith("keys/") }.value.decodeToString()).jsonObject.getValue("current").jsonPrimitive.content.fromBase64()!!

    /** Второе устройство, которое отдаёт ключи: шаги сайта (KeyNumberApproval.tsx, deviceTransfer.ts). */
    private inner class Approver(private val token: String, private val account: AccountKey) {
        private val http = OkHttpClient()
        private val transfer = DeviceTransfer(JvmCrypto)
        private val json = Json { ignoreUnknownKeys = true }

        private fun call(method: String, path: String, body: JsonObject? = null): String {
            val request = Request.Builder().url("$server/api/auth/device-pairing$path").header("Authorization", "Bearer $token")
                .method(method, body?.toString()?.toRequestBody("application/json".toMediaType())).build()
            return http.newCall(request).execute().use { r -> r.body.string().also { check(r.isSuccessful) { "$path: ${r.code} $it" } } }
        }

        suspend fun approve(): Int {
            var id: String? = null; var key = ""; var commitment = ""
            while (id == null) {
                kotlinx.coroutines.delay(300)
                (json.parseToJsonElement(call("GET", "/key-requests/pending")) as JsonArray).firstOrNull()?.jsonObject?.let {
                    id = it.getValue("id").jsonPrimitive.content; key = it.getValue("receiver_public_key").jsonPrimitive.content; commitment = it.getValue("commitment").jsonPrimitive.content
                }
            }
            val mine = AccountKey(JvmCrypto.random(32))
            call("POST", "/claim", buildJsonObject { put("public_key", mine.publicKey); put("request_id", id); put("expected_key", key) })
            call("POST", "/owned/$id/nonce", buildJsonObject { put("nonce", JvmCrypto.random(32).toBase64()) })
            var flow: PairView
            do { kotlinx.coroutines.delay(300); flow = json.decodeFromString(call("GET", "/owned/$id")) } while (flow.receiverNonce == null)
            assertEquals(commitment, JvmCrypto.sha256("quazar-keys-commit-v1:$key:${flow.receiverNonce}".encodeToByteArray()).toHex())
            val nonce = JvmCrypto.random(24)
            val plain = buildJsonObject {
                put("version", 1); put("request_id", id); put("user_id", flow.account!!.id); put("binding", transfer.binding(flow))
                put("public_key", account.publicKey); put("seed", account.seed.toBase64()); putJsonArray("archived") {}
            }.toString().encodeToByteArray()
            call("POST", "/requests/$id/approve", buildJsonObject {
                put("confirmed", true); put("binding", transfer.binding(flow)); put("allow_without_keys", false)
                putJsonObject("encrypted_keys") { put("nonce", nonce.toBase64()); put("ciphertext", Nacl.box(plain, nonce, key.fromBase64()!!, mine.seed).toBase64()) }
            })
            return transfer.number(flow)
        }
    }
}
