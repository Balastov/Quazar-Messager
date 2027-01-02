package ru.quazarmsg.next

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsNodeInteractionCollection
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.AndroidComposeTestRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.printToString
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performFirstLinkClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.doubleClick
import androidx.compose.ui.test.pinch
import androidx.compose.ui.test.swipe
import androidx.compose.ui.test.swipeRight
import android.app.Activity
import android.app.Instrumentation
import android.content.ClipData
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.net.toUri
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import ru.quazarmsg.core.star.StarKind
import ru.quazarmsg.core.api.ClientInfo
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.call.CallLines
import ru.quazarmsg.core.call.CallPhase
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.BlobCache
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.KeyStatus
import ru.quazarmsg.core.chat.Messenger
import ru.quazarmsg.core.chat.NoticeLevel
import ru.quazarmsg.core.chat.NoticeScope
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.chat.PhotoFile
import ru.quazarmsg.core.chat.SecretStore
import ru.quazarmsg.core.chat.SessionState
import ru.quazarmsg.core.crypto.AccountKey
import ru.quazarmsg.core.crypto.Envelope
import ru.quazarmsg.core.crypto.JvmCrypto
import ru.quazarmsg.core.okHttpEngine
import ru.quazarmsg.core.room.KnockReply
import ru.quazarmsg.core.room.RoomLines
import ru.quazarmsg.core.room.Picture
import ru.quazarmsg.core.room.StayPhase
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.StarInvite
import ru.quazarmsg.core.star.StarMessage
import ru.quazarmsg.next.ui.Outgoing
import ru.quazarmsg.next.ui.StarTalk
import ru.quazarmsg.core.SoftLines
import ru.quazarmsg.core.SoftPasskeys
import livekit.org.webrtc.VideoSink
import ru.quazarmsg.core.SoftRooms
import ru.quazarmsg.core.TestLogin
import ru.quazarmsg.core.api.QuazarApi
import java.net.HttpURLConnection
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/**
 * Весь первый этап руками человека на настоящем сервере (native/tools/test_server.py): вход, поиск,
 * переписка со вторым человеком, ответ, реакция, правка, удаление, поворот экрана, выход.
 */
@OptIn(ExperimentalTestApi::class)
class Journey(
    private val ui: AndroidComposeTestRule<*, MainActivity>,
    /** Robolectric сам не доставляет ссылку уже открытому экрану. */
    private val open: (Intent) -> Unit = { InstrumentationRegistry.getInstrumentation().targetContext.startActivity(it) },
    /** Поворот: на эмуляторе — настоящий, туда и обратно. */
    private val rotate: () -> Unit = { ui.activityRule.scenario().recreate() },
    /** Есть ли настоящие микрофон, звук и видео: на компьютере их нет. */
    private val sound: Boolean = false,
    private val shot: (String) -> Unit,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val borisLines: CallLines = if (sound) WebRtc(InstrumentationRegistry.getInstrumentation().targetContext, microphone = false) else SoftLines()
    private val borisRooms: RoomLines = if (sound) LiveKitRooms(InstrumentationRegistry.getInstrumentation().targetContext) else SoftRooms()

    /** Приглашение в «Гараж». */
    private var garage = ""

    fun run() {
        claims()
        val boris = signInBoris()
        try {
            tap(hasText("Номер телефона") and hasSetTextAction(), type = "9990000001")
            shot("1-login")
            val oldDevice = QuazarApi(okHttpEngine(), BuildConfig.SERVER, ClientInfo("web/test", "Mozilla/5.0 (Windows NT 10.0) Chrome/140")).apply { token = TestLogin.token(BuildConfig.SERVER, "+79990000001") }
            runBlocking { oldDevice.me() }
            tap(hasText("Получить код в Quazar"))
            tap(hasText("Код из сообщения") and hasSetTextAction(), type = loginCode(oldDevice))

            tap(hasText("Написать"))
            tap(hasText("Имя, никнейм или номер") and hasSetTextAction(), type = "bob")
            tap(hasText("Борис Громов"))
            see("Чат зашифрован")

            send("Привет, **Борис**!")
            val chat = wait("чат у собеседника") { boris.chats.first { it.isNotEmpty() }.first() }
            runBlocking { boris.setActive(chat.id) }
            val first = received(boris, chat.id) { it == "Привет, **Борис**!" }
            see("Привет, Борис!")
            wait("прочитано") { ui.appears(hasContentDescription("Прочитано"), LONG) }

            runBlocking { boris.sendText(chat.id, "Привет! Идём?", first) }
            see("Привет! Идём?")
            runBlocking { boris.react(first, "🔥") }
            see("🔥")
            shot("2-chat")

            menu("Привет! Идём?")
            shot("3-menu")
            tap(hasText("Ответить"))
            send("Идём в семь")
            val answer = received(boris, chat.id) { it == "Идём в семь" }
            check(answer.replyTo?.payload == "Привет! Идём?") { "ответ потерял цитату: ${answer.replyTo}" }

            menu("Идём в семь")
            tap(hasText("Изменить"))
            ui.onNode(composer).performTextReplacement("Идём в восемь")
            submit("Сохранить", "Идём в восемь")
            received(boris, chat.id) { it == "Идём в восемь" }
            see("изменено")

            menu("Идём в восемь")
            tap(hasText("👍"))
            wait("реакция у собеседника") { boris.history(chat.id).first { h -> h.messages.any { m -> m.reactions.any { it.payload == "👍" } } } }

            runBlocking { boris.sendPhoto(chat.id, photo(), "image/jpeg", 480, 360) }
            ui.appears(hasContentDescription("Фото"), LONG)
            ui.waitUntil("фото расшифровалось", LONG) { ui.onAllNodes(hasText("Не загрузилось", substring = true)).fetchSemanticsNodes().isEmpty() }

            files(boris, chat.id)
            if (sound) voices(boris, chat.id)

            findInChat()

            // Поворот: экран создаётся заново, чат и черновик остаются.
            ui.onNode(composer).performTextInput("черновик")
            rotate()
            see("Идём в восемь")
            ui.waitUntil("после поворота экран снова от края до края", LONG) { ui.onAllNodes(isRoot())[0].fetchSemanticsNode().boundsInWindow.top == 0f }
            see("черновик")
            shot("4-recreated")
            ui.onNode(composer).performTextReplacement("")

            menu("Идём в восемь")
            tap(hasText("Удалить у всех"))
            tap(hasText("Удалить"))
            wait("удалено у собеседника") { boris.history(chat.id).first { h -> h.messages.none { it.payload == "Идём в восемь" } } }

            stickers(boris, chat.id)
            album(boris, chat.id)
            if (sound) { videos(boris, chat.id); rounds(boris, chat.id) }

            tap(hasContentDescription("Назад"))
            see("Чаты")
            shot("5-chats")
            // Клавиатура от закрытого чата не должна сжимать следующие экраны. Бывало через раз, поэтому не единожды.
            repeat(4) {
                tap(hasText("Борис Громов"))
                tap(composer)
                ui.waitForIdle()
                tap(hasContentDescription("Назад"))
                noKeyboard()
            }
            notices(boris, chat.id)
            share(boris, chat.id)
            calls(boris, chat.id)
            constellation(boris)
            safety()
            // Поиск прямо в списке: свои чаты и новые люди.
            tap(hasText("Поиск в Quazar"))
            tap(hasSetTextAction(), type = "carol")
            see("Вера Седова")
            shot("5-search")
            tap(hasContentDescription("Закрыть поиск"))
            see("Непрочитанные")
            noKeyboard()
            tap(hasText("Настройки"))
            noKeyboard()
            shot("6-settings")

            // Ключ доступа: палец подменяем, остальное настоящее. Добавить, выйти и войти одним касанием.
            val finger = SoftPasskeys()
            app.passkeys = { finger }
            tap(hasText("Вход по отпечатку или лицу"))
            see("Ключей доступа пока нет.")
            tap(hasText("Добавить ключ доступа"))
            see("Готово. На новом телефоне войдёте одним касанием, и переписка откроется сама.")
            shot("6-passkey")
            tap(hasContentDescription("Назад"))
            signOut()
            tap(hasText("Войти по отпечатку или лицу"))
            see("Чаты")
            see("Борис Громов")
            tap(hasText("Настройки"))
            signOut()

            // Яндекс: браузер подменяем, остальное настоящее — сервер, возврат по quazar://, обмен кода.
            val link = AtomicReference<String>()
            app.openPage = { _, url, _ -> thread { link.set(redirects(url)) } }
            // Без входа ссылку учителя отдаём сайту, а приглашение дождётся входа.
            val site = AtomicReference<String>()
            app.openInBrowser = { _, url -> site.set(url); true }
            siteLink("${BuildConfig.SERVER}/visit/abc123")
            ui.waitUntil(LONG) { site.get() == "${BuildConfig.SERVER}/visit/abc123" }
            siteLink(garage)
            tap(hasText("Яндекс ID"))
            ui.waitUntil(20_000) { link.get() != null }
            comeBack(link.get())
            see("Открыть Звезду")
            see("Гараж")
            shot("7-link")
            tap(hasContentDescription("Назад"))
            see("Чаты")
            see("Борис Громов")
            shot("7-yandex")

            tap(hasText("Настройки"))
            tap(hasText("Катапультирование"))
            see("Вы действительно хотите выйти на всех устройствах")
            shot("8-eject")
            tap(hasText("Да"))
            see("Войти по звонку")
            signUp()
        } catch (e: Throwable) {
            // Снимок из CI не всегда под рукой; что было на экране, говорит и само сообщение.
            val screen = runCatching { ui.onAllNodes(isRoot()).printToString(Int.MAX_VALUE) }.getOrElse { "экран не прочитан: $it" }
            runCatching { shot("failure") }
            throw AssertionError("${e.message}\nНа экране:\n$screen", e)
        } finally { scope.cancel() }
    }

    /** Два новых человека: один по номеру, другой через Яндекс. Звонок сервер считает состоявшимся. */
    private fun signUp() {
        // Анкета выше экрана.
        fun reach(what: SemanticsMatcher) { ui.appears(what, LONG); ui.onNode(what).performScrollTo() }
        fun fill(label: String, text: String) { val field = hasText(label) and hasSetTextAction(); reach(field); ui.onNode(field).performTextReplacement(text) }
        fun finish(answer: String) {
            reach(hasText("Никнейм свободен"))
            // Пока клавиатура движется, анкета едет вместе с ней, и нажатие на ответ пролетает мимо.
            noKeyboard(hide = true)
            reach(hasText(answer))
            tap(hasText(answer))
            reach(hasText("Создать аккаунт"))
            tap(hasText("Создать аккаунт"))
            see("Чаты")
        }

        reach(hasText("Создать аккаунт"))
        tap(hasText("Создать аккаунт"))
        val phone = hasText("Номер телефона") and hasSetTextAction()
        ui.appears(phone, LONG)
        ui.onNode(phone).performTextReplacement("9990000001")
        tap(hasText("Подтвердить звонком"))
        see("Этот номер уже зарегистрирован")
        ui.onNode(phone).performTextReplacement("9990000020")
        tap(hasText("Подтвердить звонком"))
        fill("Никнейм, обязательно", "alice")
        see("Этот никнейм уже занят")
        shot("9-signup")
        fill("Никнейм, обязательно", "ninel")
        fill("Имя", "Нина")
        finish("Нет")
        val nina = (app.messenger.session.value as SessionState.SignedIn).account
        check(nina.user.let { it.username == "ninel" && it.displayName == "Нина" }) { "анкета: ${nina.user}" }
        wait("ключ переписки нового аккаунта") { nina.keys.first { it == KeyStatus.Ready } }
        tap(hasText("Настройки"))
        signOut()

        val link = AtomicReference<String>()
        app.openPage = { _, url, _ -> thread { link.set(redirects(url) { it.replace("code=ya-alice", "code=ya-new") }) } }
        tap(hasText("Яндекс ID"))
        ui.waitUntil(20_000) { link.get() != null }
        comeBack(link.get())
        see("подтверждён в Яндекс ID")
        finish("Да")
        check((app.messenger.session.value as SessionState.SignedIn).account.user.displayName == "Лев Новиков")
        // Следующая проверка на эмуляторе входит Алисой в это же приложение, а поверх чужого входа не войти.
        tap(hasText("Настройки"))
        signOut()
    }

    private fun signOut() {
        tap(hasText("Выйти"))
        see("Выйти из аккаунта?")
        ui.onAllNodesWithText("Выйти").let { all -> all[all.fetchSemanticsNodes().lastIndex].performClick() }
        see("Войти по звонку")
    }

    private fun album(boris: Account, chatId: String) {
        runBlocking { boris.sendPhotos(chatId, List(3) { PhotoFile(photo(), "image/jpeg", 480, 360) }, "Отпуск") }
        see("Отпуск")
        // Первым в чате уже есть одиночное фото.
        val tiles = ui.onAllNodes(hasContentDescription("Фото"))
        ui.waitUntil("альбом на экране", LONG) { tiles.fetchSemanticsNodes().size >= 3 }
        ui.waitForIdle()
        // Последнее фото альбома — ниже всех. Пока оно расшифровывается, нажатие ничего не открывает.
        ui.waitUntil("альбом открылся", LONG) {
            if (ui.onAllNodesWithText("3 из 3").fetchSemanticsNodes().isNotEmpty()) return@waitUntil true
            tiles[tiles.fetchSemanticsNodes().withIndex().maxBy { it.value.boundsInRoot.bottom }.index].performClick()
            ui.waitForIdle()
            false
        }
        ui.onAllNodes(isRoot()).let { it[it.fetchSemanticsNodes().lastIndex] }.performTouchInput { swipeRight() }
        see("2 из 3")
        // Щипок увеличивает, а не листает; увеличенное двигается пальцем, двойное касание возвращает целое.
        val full = ui.onAllNodes(hasContentDescription("Фото")).let { all -> all[all.fetchSemanticsNodes().withIndex().maxBy { it.value.size.height }.index] }
        fun left() = full.fetchSemanticsNode().positionInRoot.x
        val whole = left()
        val screen = ui.onAllNodes(isRoot()).let { it[it.fetchSemanticsNodes().lastIndex] }
        screen.performTouchInput { pinch(center - Offset(60f, 0f), center - Offset(width * 0.4f, 0f), center + Offset(60f, 0f), center + Offset(width * 0.4f, 0f)) }
        ui.waitUntil("щипок увеличил фото", LONG) { left() < whole - 100 }
        see("2 из 3")
        shot("2-zoom")
        val zoomed = left()
        screen.performTouchInput { swipe(center, center + Offset(120f, 0f)) }
        ui.waitUntil("увеличенное фото сдвинулось", LONG) { left() > zoomed + 40 }
        see("2 из 3")
        screen.performTouchInput { doubleClick() }
        ui.waitUntil("фото снова целиком", LONG) { left() == whole }
        shot("2-album")
        tap(hasContentDescription("Закрыть"))
        ui.waitUntil("альбом закрылся", LONG) { ui.onAllNodesWithText("2 из 3").fetchSemanticsNodes().isEmpty() }
    }

    /** Видео: посмотреть чужое, затем выбрать и отправить два фото и ролик одним заходом. */
    private fun videos(boris: Account, chatId: String) {
        val clip = Journey::class.java.getResourceAsStream("/clip.mp4")!!.use { it.readBytes() }
        fun arrives(name: String, bytes: ByteArray): Uri {
            runBlocking { boris.sendFile(chatId, bytes, name, "") }
            see(name)
            val mine = (app.messenger.session.value as SessionState.SignedIn).account
            val ref = mine.history(chatId).value.messages.mapNotNull { (Payloads.open(it.payload).content as? Content.File)?.ref }.last { it.name == name }
            return wait("файл готов") { app.files.prepare(mine, chatId, ref) }
        }
        val chosen = listOf(arrives("снимок.jpg", photo()), arrives("дача.jpg", photo()), arrives("закат.mp4", clip))

        tap(hasText("закат.mp4"))
        ui.appears(hasContentDescription("Остановить видео"), LONG)
        shot("3-video")
        ui.appears(hasContentDescription("Продолжить видео"), LONG)
        tap(hasContentDescription("Закрыть"))

        // Системный выбор фото подменяем: отвечаем за него сразу, как Espresso Intents.
        val picker = object : Instrumentation.ActivityMonitor() {
            override fun onStartActivity(intent: Intent): Instrumentation.ActivityResult? {
                if (intent.component?.packageName == app.packageName) return null
                val clips = ClipData.newRawUri("", chosen[0]).apply { chosen.drop(1).forEach { addItem(ClipData.Item(it)) } }
                return Instrumentation.ActivityResult(Activity.RESULT_OK, Intent().apply { clipData = clips })
            }
        }
        InstrumentationRegistry.getInstrumentation().addMonitor(picker)
        try {
            tap(hasContentDescription("Прикрепить"))
            tap(hasText("Фото или видео"))
            see("Отправить фото и видео?")
        } finally { InstrumentationRegistry.getInstrumentation().removeMonitor(picker) }
        tap(hasText("Подпись") and hasSetTextAction(), type = "С дачи")
        shot("3-picked")
        tap(hasText("Отправить"))
        val from = System.nanoTime()
        // Три шифрования и загрузки подряд: виртуальному Android 8 двадцати секунд хватает не всегда.
        val got = wait("фото и видео у собеседника", 60_000) {
            boris.history(chatId).first { h -> h.messages.any { "\"video\"" in it.payload } }.messages.takeLast(2).map { Payloads.open(it.payload).content }
        }
        println("Фото и видео ушли за ${(System.nanoTime() - from) / 1_000_000} мс")
        val photos = got[0] as Content.Photos
        check(photos.images.size == 2 && photos.caption == "С дачи") { "альбом: ${photos.images.size}, ${photos.caption}" }
        val video = (got[1] as Content.File).ref
        val meta = video.video!!
        check(meta.w == 320.0 && meta.h == 180.0 && meta.dur in 3.5..4.5 && meta.thumb != null) { "видео: ${meta.copy(thumb = null)}" }
        check(wait("видео скачано") { boris.attachment(chatId, video.id, video.key) }.contentEquals(clip)) { "видео испортилось по дороге" }
        check(wait("обложка скачана") { boris.image(chatId, meta.thumb!!) }!!.let { BitmapFactory.decodeByteArray(it, 0, it.size) }.width == 320) { "обложка не читается" }
        ui.appears(hasContentDescription("Видео закат.mp4"), LONG)
        shot("3-sent")
    }

    /** Кружок с камеры эмулятора: записать, отправить, посмотреть в ленте. */
    private fun rounds(boris: Account, chatId: String) {
        tap(hasContentDescription("Прикрепить"))
        tap(hasText("Кружок"))
        ui.appears(hasContentDescription("Записать кружок"), 60_000)
        tap(hasContentDescription("Записать кружок"))
        see("Идёт запись")
        ui.appears(twoSeconds, 60_000)
        shot("3-round-recording")
        tap(hasContentDescription("Отправить кружок"))
        val sent = wait("кружок у собеседника", 60_000) { boris.history(chatId).first { h -> h.messages.any { "\"round\":true" in it.payload } }.messages.last { "\"round\":true" in it.payload } }
        val ref = (Payloads.open(sent.payload).content as Content.File).ref
        val meta = ref.video!!
        check(meta.w == meta.h && meta.dur in 1.0..61.0 && meta.thumb != null) { "кружок: ${meta.copy(thumb = null)}" }
        val bytes = wait("кружок скачан") { boris.attachment(chatId, ref.id, ref.key) }!!
        check(String(bytes, 4, 4, Charsets.US_ASCII) == "ftyp") { "кружок не MP4" }
        println("Кружок: ${meta.w}x${meta.h}, ${meta.dur} с, ${bytes.size / 1024} КБ")
        tap(hasContentDescription("Смотреть кружок"))
        ui.appears(hasContentDescription("Остановить кружок"), LONG)
        shot("3-round")
        ui.appears(hasContentDescription("Смотреть кружок"), 70_000)
        check(app.cacheDir.listFiles()!!.none { it.name.startsWith("round") }) { "запись кружка осталась на диске" }
    }

    private fun stickers(boris: Account, chatId: String) {
        tap(hasContentDescription("Стикеры"))
        val any = SemanticsMatcher("стикер в панели") { node -> node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty().any { it.startsWith("Стикер ") } }
        ui.waitUntil("стикеры в панели", LONG) { ui.onAllNodes(any).fetchSemanticsNodes().size >= 8 }
        // Панель ещё выезжает: нажатие по движущемуся стикеру могло бы уйти мимо.
        still(ui.onAllNodes(any))
        shot("2-stickers")
        ui.onAllNodes(any)[2].performClick()
        val sent = wait("стикер у собеседника") { boris.history(chatId).first { h -> h.messages.any { it.payload.startsWith("STK1:") } }.messages.last { it.payload.startsWith("STK1:") } }
        val sticker = Payloads.open(sent.payload).content as Content.Sticker
        ui.appears(hasContentDescription(sticker.preview()), LONG)
        ui.waitUntil("анимация стикера", LONG) { app.stickers.cached(sticker) != null }
        runBlocking { boris.sendText(chatId, Payloads.encodeSticker("noto", "1f525")) }
        ui.appears(hasContentDescription("Стикер 🔥"), LONG)
        ui.waitUntil("анимация чужого стикера", LONG) { app.stickers.cached(Content.Sticker("noto", "1f525")) != null }
        shot("2-sticker-sent")
    }

    private fun findInChat() {
        tap(hasContentDescription("Поиск в чате"))
        tap(hasSetTextAction(), type = "восемь идем")
        see("Найдено: 1")
        shot("2-search")
        tap(hasText("Идём в восемь"))
        ui.waitUntil("поиск закрылся", LONG) { ui.onAllNodes(hasText("Найдено", substring = true)).fetchSemanticsNodes().isEmpty() }
        see("Идём в восемь")
        ui.appears(hasContentDescription("Стикеры"), LONG)
    }

    /** «Поделиться» из другого приложения: сначала фото с подписью, затем просто ссылка. */
    private fun share(boris: Account, chatId: String) {
        runBlocking { boris.sendFile(chatId, photo(), "маршрут.jpg", "") }
        val mine = (app.messenger.session.value as SessionState.SignedIn).account
        val ref = wait("файл с фото") { mine.chats.first { c -> c.any { it.id == chatId && "маршрут.jpg" in it.lastMessage?.payload.orEmpty() } }.first { it.id == chatId } }
            .let { (Payloads.open(it.lastMessage!!.payload).content as Content.File).ref }
        val uri = wait("файл готов") { app.files.prepare(mine, chatId, ref) }
        fun give(intent: Intent) = open(intent.setClass(app, MainActivity::class.java).setAction(Intent.ACTION_SEND).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))

        // Адресом file:// чужое приложение могло бы указать на наши собственные файлы.
        check(Shared.of(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, Uri.fromFile(app.filesDir))) == null) { "принят адрес file://" }
        // На компьютере окно с полем ввода Robolectric раскладывает без конца, и проверка не дождалась бы покоя.
        if (sound) {
            give(Intent().setType("image/jpeg").putExtra(Intent.EXTRA_STREAM, uri).putExtra(Intent.EXTRA_TEXT, "Маршрут"))
            see("Кому отправить?")
            shot("5-share")
            tap(hasText("Борис Громов"))
            see("Отправить фото?")
            tap(hasText("Отправить"))
            val got = wait("фото из другого приложения", 60_000) { boris.history(chatId).first { h -> h.messages.any { "Маршрут" in it.payload && it.payload.startsWith("IMG2:") } }.messages.last { it.payload.startsWith("IMG2:") } }
            check((Payloads.open(got.payload).content as Content.Photos).caption == "Маршрут") { "подпись: ${got.payload.take(40)}" }
        }

        give(Intent().setType("text/plain").putExtra(Intent.EXTRA_TEXT, "https://example.com/route"))
        see("Кому отправить?")
        tap(hasText("Борис Громов"))
        ui.appears(composer and hasText("https://example.com/route"), LONG)
        tap(hasContentDescription("Отправить"))
        received(boris, chatId) { it == "https://example.com/route" }

        give(Intent().setType("text/plain").putExtra(Intent.EXTRA_TEXT, "передумал"))
        see("Кому отправить?")
        tap(hasContentDescription("Не отправлять"))
        ui.appears(composer, LONG)
        tap(hasContentDescription("Назад"))
        see("Чаты")
    }

    private fun files(boris: Account, chatId: String) {
        val bytes = ByteArray(300_000) { (it * 31).toByte() }
        runBlocking { boris.sendFile(chatId, bytes, "смета.xlsx", "") }
        see("смета.xlsx")
        val mine = (app.messenger.session.value as SessionState.SignedIn).account
        val got = (Payloads.open(mine.history(chatId).value.messages.last().payload).content as Content.File).ref
        // Другая программа получит ровно то, что отправили.
        val uri = wait("файл готов") { app.files.prepare(mine, chatId, got) }
        check(app.contentResolver.openInputStream(uri)!!.use { it.readBytes() }.contentEquals(bytes)) { "файл испортился" }

        // Отправка: системный выбор файла не трогаем, начинаем с выбранного.
        val picked = wait("файл выбран") { PickedFile.of(app.contentResolver, uri) }
        check(picked.name == "смета.xlsx" && picked.size == 300_000L) { "выбран ${picked.name}, ${picked.size}" }
        runBlocking { mine.sendFile(chatId, picked.read(), "ответ.xlsx", picked.mime) }
        val sent = wait("файл у собеседника") { boris.history(chatId).first { h -> h.messages.any { "ответ.xlsx" in it.payload } }.messages.last { "ответ.xlsx" in it.payload } }
        val ref = (Payloads.open(sent.payload).content as Content.File).ref
        check(wait("файл скачан") { boris.attachment(chatId, ref.id, ref.key) }.contentEquals(bytes)) { "файл испортился по дороге" }
        see("ответ.xlsx")
    }

    private fun voices(boris: Account, chatId: String) {
        tap(hasContentDescription("Записать голосовое"))
        see("Идёт запись")
        ui.appears(twoSeconds, LONG)
        shot("3-recording")
        tap(hasContentDescription("Отправить голосовое"))
        val sent = wait("голосовое у собеседника") { boris.history(chatId).first { h -> h.messages.any { it.payload.startsWith("VOC1:") } }.messages.last { it.payload.startsWith("VOC1:") } }
        val ref = (Payloads.open(sent.payload).content as Content.Voice).ref
        val bytes = wait("голосовое скачано") { boris.attachment(chatId, ref.id, ref.key) }!!
        // Сайт узнаёт MP4 по этой подписи (web/src/attachments/voice.ts, detectVoiceMime).
        check(String(bytes, 4, 4, Charsets.US_ASCII) == "ftyp" && ref.dur in 1.5..60.0 && ref.wave.size == 48) { "голосовое: ${ref.copy(key = "")}" }
        tap(hasContentDescription("Слушать голосовое", substring = true))
        ui.appears(hasContentDescription("Пауза", substring = true), LONG)
        ui.waitUntil("доиграло до конца", LONG) { app.voices.now.value == null }
    }

    /** Карточка в шторке. */
    private inner class Card(private val place: Place) {
        fun now() = NotificationManagerCompat.from(app).activeNotifications.firstOrNull { it.tag == place.key }?.notification
        fun style() = now()?.let(NotificationCompat.MessagingStyle::extractMessagingStyleFromNotification)
        fun lines() = style()?.messages.orEmpty().map { it.text.toString() }
        // Система показывает карточку не сразу.
        fun shows(what: String, test: (List<String>) -> Boolean) =
            try { ui.waitUntil(what, LONG) { test(lines()) } } catch (e: Throwable) { throw AssertionError("$what, а там ${lines()}", e) }
        fun shows(vararg texts: String) = shows("в карточке ${texts.toList()}") { it == texts.toList() }
        fun press(title: String, text: String? = null) {
            val action = (0 until 2).map { NotificationCompat.getAction(now()!!, it)!! }.single { it.title == title }
            val intent = Intent()
            if (text != null) RemoteInput.addResultsToIntent(action.remoteInputs!!, intent, Bundle().apply { putCharSequence(action.remoteInputs!!.single().resultKey, text) })
            action.actionIntent!!.send(app, 0, intent)
            InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        }
        fun gone() = ui.waitUntil("карточка убралась", LONG) { now() == null }
    }

    /** Уведомления — без Firebase: то же, что пришло бы от сервера, отдаём приложению сами. */
    private fun notices(boris: Account, chatId: String) {
        val card = Card(Place.Chat(chatId))
        fun arrives(text: String): Message {
            runBlocking { boris.sendText(chatId, text) }
            val message = received(boris, chatId) { it == text }
            unhurried("уведомление", 3_000) {
                app.notices.receive(mapOf("kind" to "message", "chatId" to chatId, "messageId" to message.id, "chatType" to "direct",
                    "senderId" to boris.myId, "sender" to "Борис Громов", "body" to "Новое сообщение", "sentAt" to message.createdAt))
            }
            return message
        }
        fun wasRead(message: Message) = wait("прочитано из шторки") { boris.history(chatId).first { h -> h.messages.any { it.id == message.id && it.status == Message.READ } } }

        see("Чаты")
        arrives("Ты где?")
        val asked = arrives("Мы уже **сели**")
        card.shows("Ты где?", "Мы уже сели")
        card.press("Ответить", "Паркуюсь")
        received(boris, chatId) { it == "Паркуюсь" }
        wasRead(asked)
        // Новое сообщение сразу после ответа: карточка с ответом уходит, а новое остаётся.
        val second = arrives("Ждём")
        card.shows("новое сообщение в карточке") { it.lastOrNull() == "Ждём" }
        Thread.sleep(2_500)
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        check(card.lines().lastOrNull() == "Ждём") { "новое сообщение пропало вместе с ответом: ${card.lines()}" }
        card.press("Прочитано")
        wasRead(second)
        card.gone()

        arrives("Столик у окна")
        card.shows("Столик у окна")
        open(app.notices.openIntent(Place.Chat(chatId)))
        ui.appears(composer, LONG)
        see("Столик у окна")
        // Открыли чат — карточка о нём больше не нужна, и новая при открытом чате не появляется.
        card.gone()
        arrives("Вижу тебя")
        check(card.now() == null) { "карточка при открытом чате" }
        tap(hasContentDescription("Назад"))
        see("Чаты")
    }

    /** Звонки в обе стороны. На эмуляторе голос идёт по-настоящему, на компьютере звук подменён. */
    private fun calls(boris: Account, chatId: String) {
        val manager = NotificationManagerCompat.from(app)
        fun card(tag: String, id: Int) = manager.activeNotifications.firstOrNull { it.tag == tag && it.id == id }?.notification
        fun phase(what: CallPhase) = wait("у собеседника $what") { boris.calls.now.first { it?.phase == what } }!!
        fun description(text: String) = ui.appears(hasContentDescription(text), LONG)
        fun gone(text: String) = ui.vanishes(hasContentDescription(text), LONG)
        /** Robolectric чужой экран не открывает: делаем это за него. */
        fun screen(): AutoCloseable = if (sound) AutoCloseable {} else ActivityScenario.launch(CallActivity::class.java)
        fun talking() {
            phase(CallPhase.Active)
            description("Выключить микрофон")
            see("0:0")
            if (!sound) return
            val mine = (app.lines as WebRtc).last!!
            val his = (borisLines as WebRtc).last!!
            wait("голос доходит") { while (mine.packets().first < 50 || his.packets().second < 50) delay(200) }
        }

        // Звоним сами, сворачиваем разговор и завершаем его с полоски.
        tap(hasText("Борис Громов"))
        tap(hasContentDescription("Позвонить"))
        screen().use {
            phase(CallPhase.Incoming)
            see("Звоним…")
            boris.calls.accept()
            talking()
            shot("9-call")
            tap(hasContentDescription("Выключить микрофон"))
            description("Включить микрофон")
            // Камера: собеседник видит нас, пока мы на экране звонка.
            tap(hasContentDescription("Включить камеру"))
            wait("собеседник знает о камере") { boris.calls.now.first { it?.seen == true } }
            description("Сменить камеру")
            if (sound) {
                val mine = (app.lines as WebRtc).last!!
                val his = (borisLines as WebRtc).last!!
                wait("собеседник видит нас") { while (his.frames().second < 15) delay(200) }
                tap(hasContentDescription("Сменить камеру"))
                wait("камера сменилась") { mine.mirror.first { !it } }
                val before = wait("кадры сосчитаны") { his.frames() }!!.second
                wait("видно и со второй камеры") { while (his.frames().second < before + 15) delay(200) }
            }
            shot("9-camera")
            tap(hasContentDescription("Свернуть звонок"))
        }
        wait("свернули, и камера выключилась") { boris.calls.now.first { it?.seen == false } }
        gone("Свернуть звонок")
        description("Завершить звонок")
        ui.appears(composer, LONG)
        shot("9-capsule")
        tap(hasContentDescription("Завершить звонок"))
        check(phase(CallPhase.Ended).end == "Звонок завершён") { "собеседнику сказали: ${boris.calls.now.value?.end}" }
        gone("Завершить звонок")
        wait("звонок убран") { boris.calls.now.first { it == null } }
        wait("звонок убран и здесь") { app.account!!.calls.now.first { it == null } }

        // Звонят нам.
        boris.calls.start(chatId, app.account!!.myId)
        screen().use {
            see("Входящий звонок")
            shot("9-incoming")
            tap(hasContentDescription("Принять"))
            talking()
            boris.calls.camera(true)
            description("Видео собеседника")
            if (sound) wait("мы видим собеседника") { val mine = (app.lines as WebRtc).last!!; while (mine.frames().second < 15) delay(200) }
            shot("9-video")
            boris.calls.camera(false)
            gone("Видео собеседника")
            boris.calls.hangUp()
            see("Перезвонить")
            shot("9-ended")
            tap(hasContentDescription("Закрыть"))
        }
        ui.vanishes(hasText("Перезвонить"), LONG)
        boris.calls.dismiss()

        // Quazar свёрнут: звонит уведомление. Отклоняем прямо в нём.
        away {
            boris.calls.start(chatId, app.account!!.myId)
            val call = wait("звонок пришёл") { app.account!!.calls.now.first { it?.phase == CallPhase.Incoming } }!!
            val tag = CallCenter.tag(call.id)
            idle("уведомление звонит") { card(tag, CallCenter.RING_ID) != null }
            val ring = card(tag, CallCenter.RING_ID)!!
            check(ring.category == NotificationCompat.CATEGORY_CALL && ring.fullScreenIntent != null) { "не похоже на звонок: $ring" }
            NotificationCompat.getAction(ring, 0)!!.actionIntent!!.send()
            InstrumentationRegistry.getInstrumentation().waitForIdleSync()
            phase(CallPhase.Ended)
            idle("уведомление замолчало") { card(tag, CallCenter.RING_ID) == null }
            boris.calls.dismiss()

            // Не дождались ответа: остаётся «Пропущенный».
            boris.calls.start(chatId, app.account!!.myId)
            val missed = CallCenter.tag(wait("звонок пришёл") { app.account!!.calls.now.first { it?.phase == CallPhase.Incoming } }!!.id)
            boris.calls.hangUp()
            idle("пропущенный в шторке") { card(missed, CallCenter.MISSED_ID) != null }
            check(card(missed, CallCenter.RING_ID) == null) { "звонок кончился, а уведомление звонит" }
        }

        tap(hasContentDescription("Назад"))
        tap(hasText("Звонки"))
        see("Пропущенный")
        see("Вы отклонили")
        see("Исходящий, ")
        see("Входящий, ")
        shot("9-calls")
        tap(hasText("Пропущенные"))
        ui.waitUntil("остались одни пропущенные", LONG) { ui.onAllNodes(hasText("Исходящий", substring = true)).fetchSemanticsNodes().isEmpty() }
        tap(chatsTab)
        see("Непрочитанные")
    }

    /** Ждать, когда на экране нет Quazar: главный поток на компьютере тогда сам не крутится. */
    private fun idle(what: String, done: () -> Boolean) = ui.waitUntil(what, LONG) { InstrumentationRegistry.getInstrumentation().waitForIdleSync(); done() }

    /** Свернуть Quazar на время. */
    private fun away(block: () -> Unit) {
        val scenario = ui.activityRule.scenario()
        val shown = { ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) }
        if (sound) scenario.onActivity { it.moveTaskToBack(true) } else scenario.moveToState(Lifecycle.State.CREATED)
        idle("Quazar свернулся") { !shown() }
        block()
        if (sound) open(Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        else scenario.moveToState(Lifecycle.State.RESUMED)
        if (sound) ui.waitUntil("Quazar снова на экране", LONG) { shown() }
    }

    /** «Созвездие»: люди в Комнатах, этажи и переписка в Спутнике. */
    private fun constellation(boris: Account) {
        val office = wait("Звезда у собеседника") { boris.stars.stars.first { all -> all.values.any { it.floors.size == 2 } } }.values.first()
        val meeting = office.rooms.first { it.name == "Переговорная" }
        val studio = office.rooms.first { it.name == "Студия" }
        val talk = office.satellites.first { it.name == "общий" }
        tap(hasText("Созвездие"))
        see("Квазар Офис")
        see("4 участника")
        see("0 из ${meeting.capacity}")
        tasks(boris, office)

        TestLogin.room(BuildConfig.SERVER, meeting.id, boris.myId, true)
        see("1 из ${meeting.capacity}")
        shot("4-stars")
        tapRow("Переговорная")
        see("Борис Громов")
        see("Чат Комнаты")
        shot("4-room")
        tap(hasText("Чат Комнаты"))
        send("Есть кто?")
        val roomTalk = boris.stars.feed(meeting.id)
        runBlocking { boris.stars.setActive(office.id, meeting.id) }
        wait("сообщение в чате Комнаты") { roomTalk.first { f -> f.messages.any { it.text == "Есть кто?" } } }
        tap(hasContentDescription("Назад"))
        noKeyboard()
        TestLogin.room(BuildConfig.SERVER, meeting.id, boris.myId, false)
        see("0 из ${meeting.capacity}")
        rooms(boris, office)
        tap(hasText("Созвездие"))

        TestLogin.room(BuildConfig.SERVER, studio.id, boris.myId, true)
        see("1 из ${studio.capacity}")
        see("1 этаж")
        see("Кухня")
        shot("4-floors")
        // Свёрнутый этаж прячет свои Комнаты и помнится после ухода с экрана.
        tapRow("1 этаж")
        ui.waitUntil("этаж свёрнут", LONG) { ui.onAllNodes(hasText("Кухня")).fetchSemanticsNodes().isEmpty() }
        tap(chatsTab)
        tap(hasText("Созвездие"))
        see("Студия")
        ui.onNode(hasText("Кухня")).assertDoesNotExist()
        tapRow("1 этаж")
        see("Кухня")
        TestLogin.room(BuildConfig.SERVER, studio.id, boris.myId, false)

        runBlocking { boris.stars.setActive(office.id, talk.id) }
        tapRow("общий")
        see("Созвон сегодня в 15:00")
        send("Всем привет из Quazar Next")
        val mine = wait("сообщение в Спутнике") { boris.stars.feed(talk.id).first { f -> f.messages.any { it.text == "Всем привет из Quazar Next" } } }.messages.last()
        runBlocking { boris.stars.react(mine, "🎉"); boris.stars.send(office.id, talk.id, "И тебе не хворать") }
        see("🎉")
        see("И тебе не хворать")
        shot("4-satellite")
        menu("Всем привет из Quazar Next")
        tap(hasText("Изменить"))
        ui.onNode(composer).performTextReplacement("Всем доброе утро")
        submit("Сохранить", "Всем доброе утро")
        wait("правка в Спутнике") { boris.stars.feed(talk.id).first { f -> f.messages.any { it.text == "Всем доброе утро" } } }
        menu("Всем доброе утро")
        tap(hasText("Удалить у всех"))
        tap(hasText("Удалить"))
        wait("удаление в Спутнике") { boris.stars.feed(talk.id).first { f -> f.messages.none { it.id == mine.id } } }
        satellite(boris, office, talk)
        tap(hasContentDescription("Назад"))
        noKeyboard()
        starNotices(boris, office, talk)
        starSearch(boris, office, talk)
        ownStar(boris)

        tap(hasText("объявления"))
        see("Здесь пишут только владелец и админы")
        tap(hasContentDescription("Назад"))
        tap(chatsTab)
    }

    /** В открытом Спутнике: картинка, ветка под чужим сообщением и опрос. */
    /** Раздел «Задачи»: списать время, увидеть чужое, убрать своё. */
    private fun tasks(boris: Account, office: Star) {
        tapRow("Задачи")
        tapRow("Подготовить презентацию")
        see("Списано 0 мин")
        val task = wait("задача у собеседника") { boris.stars.tasks(office.id, false) }.items.first { it.title == "Подготовить презентацию" }
        ui.onNode(hasText("Минуты") and hasSetTextAction()).performScrollTo().performTextInput("45")
        ui.onNode(hasText("Что сделано") and hasSetTextAction()).performScrollTo().performTextInput("Нашли картинки")
        noKeyboard(hide = true)
        tapRow("Списать")
        see("Списано 45 мин")
        wait("запись у собеседника") { boris.stars.taskTime(office.id, task.id) }.single().let { check(it.minutes == 45 && it.comment == "Нашли картинки") { "Списалось не то: $it" } }
        wait("Борис списал") { boris.stars.logTime(task, java.util.UUID.randomUUID().toString(), 60, "Проверка") }
        see("Списано 1 ч 45 мин")
        shot("4-task")
        ui.onNode(hasContentDescription("Удалить запись")).performScrollTo().performClick()
        tapRow("Удалить")
        see("Списано 1 ч")
        ui.waitUntil("запись убрана", LONG) { ui.onAllNodes(hasText("Нашли картинки")).fetchSemanticsNodes().isEmpty() }
        tap(hasContentDescription("Назад"))
        see("Назначены мне")

        // Своя задача: создать, поручить Борису, переименовать.
        tap(hasContentDescription("Новая задача"))
        ui.onNode(hasText("Название") and hasSetTextAction()).performTextInput("Заказать пиццу")
        noKeyboard(hide = true)
        tapRow("Без исполнителя")
        tapRow("Борис Громов")
        ui.onNode(hasText("Часы") and hasSetTextAction()).performScrollTo().performTextInput("2")
        noKeyboard(hide = true)
        // Календарь открывается на сегодняшнем дне.
        tapRow("Без срока")
        tap(hasText("Выбрать"))
        ui.appears(hasContentDescription("Убрать срок"), LONG)
        tap(hasText("Создать задачу"))
        see("Списано 0 мин")
        val pizza = wait("задача у Бориса") { boris.stars.tasks(office.id, true) }.items.single()
        check(pizza.title == "Заказать пиццу" && pizza.assigneeId == boris.myId && pizza.estimateHours == 2 && pizza.dueOn == java.time.LocalDate.now().toString()) { "Создалось не то: $pizza" }
        tap(hasContentDescription("Изменить задачу"))
        see("Борис Громов")
        ui.onNode(hasText("Название") and hasSetTextAction()).performTextReplacement("Заказать две пиццы")
        noKeyboard(hide = true)
        tap(hasText("Сохранить"))
        see("Списано 0 мин")
        see("Заказать две пиццы")
        wait("правка у Бориса") { boris.stars.task(office.id, pizza.id) }.let { check(it == pizza.copy(title = "Заказать две пиццы")) { "Изменилось лишнее: $it" } }
        tap(hasContentDescription("Назад"))
        see("Назначены мне")
        tap(hasContentDescription("Назад"))
        see("Квазар Офис")
    }

    private fun satellite(boris: Account, office: Star, talk: Channel) {
        val feed = boris.stars.feed(talk.id)
        val picture = PhotoFile(photo(), "image/jpeg", 480, 360)
        runBlocking { boris.stars.sendFile(office.id, talk.id, picture.bytes, "Вид.jpg", picture.mime, "Вид из офиса") }
        see("Вид из офиса")
        ui.waitUntil("картинка в Спутнике", LONG) { ui.onAllNodes(hasContentDescription("Фото")).fetchSemanticsNodes().isNotEmpty() }
        // Системный выбор фото не трогаем, начинаем с выбранного.
        wait("наше фото у Бориса") {
            StarTalk(app.account!!, office.id, talk.id, null).attach(Outgoing.Photos(listOf(picture), "А это наш"), null)
            feed.first { f -> f.messages.any { it.file != null && it.text == "А это наш" } }
        }
        see("А это наш")

        menu("И тебе не хворать")
        tap(hasText("Ответить в ветке"))
        see("Ответов пока нет")
        send("Обсудим здесь")
        val root = wait("ответ в ветке у Бориса") { feed.first { f -> f.messages.any { it.threadCount == 1 } } }.messages.first { it.threadCount == 1 }
        runBlocking { boris.stars.send(office.id, talk.id, "Давай", threadId = root.id) }
        see("Давай")
        see("2 ответа")
        shot("4-thread")
        tap(hasContentDescription("Назад"))
        noKeyboard()
        see("2 ответа")

        tap(hasContentDescription("Прикрепить"))
        tap(hasText("Опрос"))
        tap(hasText("Вопрос"), "Когда созвон?")
        tap(hasText("Вариант 1"), "В 15:00")
        tap(hasText("Вариант 2"), "В 16:00")
        tap(hasText("Опубликовать"))
        ui.waitUntil("опрос опубликован", LONG) { ui.onAllNodes(hasText("Опубликовать")).fetchSemanticsNodes().isEmpty() }
        noKeyboard()
        val asked = wait("опрос у Бориса") { feed.first { f -> f.messages.last().poll != null } }.messages.last()
        tap(hasText("В 15:00"))
        wait("наш голос у Бориса") { feed.first { f -> f.messages.last().poll!!.options[0].votes == 1 } }
        runBlocking { boris.stars.vote(asked, listOf(1)) }
        see("2 голоса")
        shot("4-poll")
        tap(hasText("Закрыть опрос"))
        wait("опрос закрыт") { feed.first { f -> f.messages.last().poll!!.closed } }
    }

    /** Уведомления из Спутника и ветки. Начинаем и заканчиваем в «Созвездии». */
    private fun starNotices(boris: Account, office: Star, talk: Channel) {
        val feed = boris.stars.feed(talk.id)
        fun arrives(text: String, root: String? = null): StarMessage {
            runBlocking { boris.stars.send(office.id, talk.id, text, threadId = root) }
            val message = wait("сообщение Бориса") { (if (root == null) feed else boris.stars.thread(root)).first { f -> f.messages.any { it.text == text } } }.messages.last { it.text == text }
            unhurried("уведомление", 3_000) {
                app.notices.receive(listOf("kind" to "star", "starId" to office.id, "channelId" to talk.id, "messageId" to message.id, "threadId" to root,
                    "sender" to "Борис Громов", "channelName" to talk.name, "starName" to office.name, "body" to text, "sentAt" to message.createdAt)
                    .mapNotNull { (key, value) -> value?.let { key to it } }.toMap())
            }
            return message
        }
        val me = app.account!!
        val card = Card(Place.Star(office.id, talk.id))
        see("Квазар Офис")
        val asked = arrives("Кто заберёт пропуск?")
        card.shows("Кто заберёт пропуск?")
        check(card.style()!!.conversationTitle == "Квазар Офис · общий") { "заголовок: ${card.style()!!.conversationTitle}" }
        card.press("Ответить", "Я заберу")
        wait("ответ из шторки у Бориса") { feed.first { f -> f.messages.any { it.text == "Я заберу" } } }
        card.gone()
        // Прочитали в другом месте: карточка уходит и здесь.
        arrives("Спасибо")
        card.shows("Спасибо")
        runBlocking { me.stars.markRead(office.id, talk.id, null, null) }
        card.gone()

        // Ветка — отдельная карточка, и открывается из неё сразу ветка.
        runBlocking { boris.stars.openThread(office.id, talk.id, asked.id) }
        arrives("Он на ресепшене", asked.id)
        val thread = Card(Place.Star(office.id, talk.id, asked.id))
        thread.shows("Он на ресепшене")
        open(app.notices.openIntent(Place.Star(office.id, talk.id, asked.id)))
        see("Ветка")
        see("Он на ресепшене")
        thread.gone()
        arrives("До шести", asked.id)
        check(thread.now() == null) { "карточка при открытой ветке" }
        tap(hasContentDescription("Назад"))
        see("Я заберу")

        tap(hasContentDescription("О чём уведомлять"))
        see("Как во всей Звезде")
        shot("4-notices")
        tap(hasText("Настроить точнее"))
        tap(hasText("Только упоминания"))
        wait("настройка сохранилась") { me.noticeRules.all.first { it?.get(NoticeScope.Channel to talk.id)?.level == NoticeLevel.MentionsOnly } }
        ui.waitUntil("настройка закрылась", LONG) { ui.onAllNodes(hasText("Как во всей Звезде")).fetchSemanticsNodes().isEmpty() }
        tap(hasContentDescription("Назад"))
        noKeyboard()
        see("Квазар Офис")
    }

    /** Своя Звезда: создать, позвать ссылкой, построить Планету и Спутник, вступить в чужую. */
    private fun ownStar(boris: Account) {
        val me = app.account!!
        fun shared(what: () -> Unit): String {
            val sent = AtomicReference<String?>()
            app.sendAway = { _, text -> sent.set(text) }
            what()
            ui.waitUntil("ссылку отдали", LONG) { sent.get() != null }
            return sent.get()!!
        }
        tap(hasText("Квазар Офис"))
        tap(hasText("Создать Звезду"))
        tap(hasSetTextAction(), type = "Вечерний рейд")
        noKeyboard(hide = true)
        tap(hasText("Работа"))
        see("Звёзды «Работа» создаются с Quazar Premium")
        tap(hasText("Игры"))
        shot("4-new-star")
        tap(hasText("Создать Звезду"))
        see("Пока здесь только вы")
        shot("4-own-star")
        val mine = me.stars.stars.value.getValue(me.stars.current!!)
        check(mine.name == "Вечерний рейд") { "открылась ${mine.name}" }

        tap(hasText("Пригласить людей"))
        tap(hasText("1 человек"))
        val link = shared { tap(hasText("Создать ссылку")) }
        see("вступили 0 из 1")
        runBlocking { boris.stars.join(StarInvite.code(link)!!) }
        tap(hasContentDescription("Назад"))
        see("2 участника")

        tap(hasContentDescription("Новая Планета"))
        tap(hasSetTextAction(), type = "Рейд на луну")
        noKeyboard(hide = true)
        tap(hasText("Создать"))
        see("Рейд на луну")
        tap(hasContentDescription("Новый Спутник"))
        tap(hasSetTextAction(), type = "добыча")
        noKeyboard(hide = true)
        tap(hasText("Создать"))
        // Новый Спутник сразу открыт. Пока сервер отвечает, на экране ещё поле «Название»: дожидаемся своего.
        see("Сообщение")
        send("Делим поровну")
        see("Делим поровну")
        val loot = wait("Спутник у Бориса") { boris.stars.stars.first { all -> all[mine.id]?.satellites?.any { it.name == "добыча" } == true } }.getValue(mine.id).satellites.first { it.name == "добыча" }
        runBlocking { boris.stars.setActive(mine.id, loot.id) }
        wait("сообщение у Бориса") { boris.stars.feed(loot.id).first { f -> f.messages.any { it.text == "Делим поровну" } } }

        // В чужую зовут ссылкой: нажали на неё в переписке, и вступление открылось здесь же, а не в браузере.
        val theirs = runBlocking { boris.stars.create("Гараж", StarKind.Gaming) }
        val invite = runBlocking { boris.stars.link(boris.stars.invite(theirs.id, null, null)) }
        garage = invite
        runBlocking { boris.stars.send(mine.id, loot.id, invite) }
        see(invite)
        ui.onNode(hasText(invite, substring = true)).performFirstLinkClick()
        see("Гараж")
        shot("4-join")
        noKeyboard()
        tap(hasText("Вступить"))
        see("2 участника")
        tap(hasText("Гараж"))
        tap(hasText("Квазар Офис"))
        // Этаж в ней тот, на котором её оставили.
        see("Студия")
    }

    /** Соседи по Комнате: громкость Бориса и «Позвать» Галину. */
    private fun roomPeople(boris: Account) {
        val me = app.account!!
        val line = (app.roomLines as? LiveKitRooms)?.last
        fun loud(level: Float) = ui.waitUntil("громкость Бориса $level", LONG) {
            (me.rooms.volumes.value[boris.myId] ?: 1f) == level && if (line != null) line.gain(boris.myId) == level.toDouble() else (app.roomLines as SoftRooms).opened.last().volumes[boris.myId] ?: 1f == level
        }
        tap(hasText("Борис Громов"))
        see("Меняется только для вас")
        // Мы здесь не модератор.
        ui.onNode(hasText("Вывести из Комнаты")).assertDoesNotExist()
        shot("4-person")
        tap(hasText("Не слышать"))
        loud(0f)
        ui.onNode(hasContentDescription("Громкость")).performSemanticsAction(SemanticsActions.SetProgress) { it(1.5f) }
        loud(1.5f)
        see("150 %")
        tap(hasText("Как было"))
        loud(1f)
        ui.onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.Dismiss)).performSemanticsAction(SemanticsActions.Dismiss)
        ui.vanishes(hasText("Меняется только для вас"), LONG)
        tap(hasContentDescription("Позвать в Комнату"))
        see("Позвать в «Переговорная»")
        // Борис уже здесь.
        ui.onNode(hasContentDescription("Позвать, Борис Громов")).assertDoesNotExist()
        shot("4-call-in")
        tap(hasContentDescription("Позвать, Галина Ветрова"))
        see("Позвали")
        tap(hasContentDescription("Назад"))
        ui.appears(hasContentDescription("Позвать в Комнату"), LONG)
    }

    /** Камеры в Комнате: своя и собеседника, крупно и плиткой; экран Комнаты свернули — своя гаснет. */
    private fun roomCameras(boris: Account, meeting: Channel) {
        val me = app.account!!
        fun gone(text: String) = ui.vanishes(hasContentDescription(text), LONG)
        fun description(text: String) = ui.appears(hasContentDescription(text), LONG)
        // Не wait: камеру гасит и зажигает сам экран, и ему нужно дать поработать.
        fun sees(who: Account, whose: Account, on: Boolean) = ui.waitUntil("${who.user.username}: камера ${whose.user.username} ${if (on) "видна" else "погасла"}", LONG) { (Picture(whose.myId) in who.rooms.pictures.value) == on }
        tap(hasContentDescription("Включить камеру"))
        description("Выключить камеру")
        // Без LiveKit смотреть не на что: проверяем только, когда камеру просят включить и погасить.
        (app.roomLines as? SoftRooms)?.let { soft ->
            val line = soft.opened.last()
            fun films(on: Boolean) = ui.waitUntil("камера ${if (on) "снимает" else "погасла"}", LONG) { line.films == on }
            films(true)
            tap(hasContentDescription("Свернуть"))
            films(false)
            tap(hasText("Вас слышно"))
            films(true)
            tap(hasContentDescription("Выключить камеру"))
            description("Включить камеру")
            films(false)
            return
        }
        sees(boris, me, true)
        description("Камера, Вы")
        // Кадры идут только к тем, кто смотрит: за Бориса посмотрим сами.
        val his = (borisRooms as LiveKitRooms).last!!
        fun frames(what: String, line: LiveKitLine, whose: Account) {
            val seen = AtomicInteger()
            val shot = AtomicInteger()
            val sink = VideoSink { seen.incrementAndGet() }
            val sight = Sight(detailed = false).apply { change(640, 360); change(shown = true) }
            val reel = line.reel(Picture(whose.myId))!!
            // Сколько кадров сняла сама камера: видно, медленный ли это эмулятор или кадры теряются в пути.
            val filming = ((if (whose === me) app.roomLines else borisRooms) as LiveKitRooms).last!!.reel(Picture(whose.myId))!!
            val counter = VideoSink { shot.incrementAndGet() }
            filming.add(counter, sight)
            reel.add(sink, sight)
            // Камеру рисует и сжимает процессор, втроём с экраном: на загруженной машине CI это пара кадров в секунду.
            try { wait(what, 3 * LONG) { while (seen.get() < 15) delay(200) } }
            catch (e: AssertionError) {
                val from = ((if (whose === me) app.roomLines else borisRooms) as LiveKitRooms).last!!
                // Дважды: видно, что из этого ещё растёт.
                runBlocking { repeat(2) { println("Видео: отдаём ${from.report(Picture(whose.myId))}\nВидео: получаем ${line.report(Picture(whose.myId))}"); delay(2_000) } }
                throw e
            }
            finally { reel.remove(sink); filming.remove(counter); println("Кадры: $what, снято ${shot.get()}, дошло ${seen.get()}") }
        }
        // Ушли с экрана и вернулись: раньше на каком-то возвращении кадры переставали доходить насовсем.
        repeat(5) { frames("Борис видит нас", his, me); Thread.sleep(300L * (it % 4)) }
        tap(hasContentDescription("Сменить камеру"))
        wait("камера сменилась") { (app.roomLines as LiveKitRooms).last!!.mirror.first { !it } }
        frames("Борис видит нас и со второй камеры", his, me)
        tap(hasContentDescription("Свернуть"))
        sees(boris, me, false)
        tap(hasText("Вас слышно"))
        sees(boris, me, true)
        tap(hasContentDescription("Выключить камеру"))
        sees(boris, me, false)
        gone("Камера, Вы")
        // Камера в эмуляторе одна на всех, поэтому снимаем по очереди.
        boris.rooms.camera(true)
        sees(me, boris, true)
        description("Камера, Борис Громов")
        frames("мы видим Бориса", (app.roomLines as LiveKitRooms).last!!, boris)
        shot("4-room-camera")
        tap(hasContentDescription("Камера, Борис Громов"))
        description("Крупно: Борис Громов")
        shot("4-room-big")
        tap(hasContentDescription("Показать всех"))
        gone("Крупно: Борис Громов")
        boris.rooms.camera(false)
        gone("Камера, Борис Громов")
        check(meeting.id == me.rooms.now.value?.channelId) { "вышли из Комнаты" }
    }

    /** Поиск: в самом Спутнике и во всей Звезде; найденное открывается там, где написано. */
    private fun starSearch(boris: Account, office: Star, talk: Channel) {
        val kitchen = office.rooms.first { it.name == "Кухня" }
        runBlocking {
            boris.stars.send(office.id, kitchen.id, "Рецепт шарлотки у Галины")
            // Искомое — под целой страницей свежих сообщений.
            repeat(52) { boris.stars.send(office.id, kitchen.id, "Яблоко ${it + 1}") }
        }
        tap(hasText(talk.name))
        tap(hasContentDescription("Поиск в чате"))
        tap(hasSetTextAction(), type = "рецепты")
        see("Ничего не нашлось")
        tap(hasText("Во всей Звезде"))
        see("Кухня")
        shot("4-search")
        noKeyboard(hide = true)
        tap(hasText("Рецепт шарлотки", substring = true))
        see("Рецепт шарлотки у Галины")
        ui.waitUntil("открылся чат Кухни", LONG) { ui.onAllNodes(hasContentDescription("Поиск в чате")).fetchSemanticsNodes().isNotEmpty() }
        shot("4-found")
        tap(hasContentDescription("Назад"))
        // Найденное ждёт на месте.
        see("Найдено: 1")
        tap(hasContentDescription("Закрыть поиск"))
        tap(hasContentDescription("Назад"))
        noKeyboard()
    }

    /** Голос в Комнате: плашка над чатами, вход, микрофон, модератор, звонок вместо Комнаты и закрытая дверь. */
    private fun rooms(boris: Account, office: Star) {
        val me = app.account!!
        val meeting = office.rooms.first { it.name == "Переговорная" }
        val board = office.rooms.first { it.name == "Дирекция" }
        /** Кто внутри, сообщает LiveKit; без него — за него мы. */
        fun inside(who: Account, room: Channel, on: Boolean) { if (!sound) TestLogin.room(BuildConfig.SERVER, room.id, who.myId, on) }
        fun sit(room: Channel) { boris.rooms.enter(office.id, room.id, speak = false); wait("Борис в Комнате: ${boris.rooms.notice.value}") { boris.rooms.now.first { it?.phase == StayPhase.Inside } }; inside(boris, room, true) }
        fun rise(room: Channel) { boris.rooms.leave(); inside(boris, room, false) }
        // Не wait: впустили — входит сам экран, и ему нужно дать поработать.
        fun settled(name: String) = ui.waitUntil("мы в «$name»", LONG) { me.rooms.now.value.let { it?.name == name && it.phase == StayPhase.Inside } }
        fun description(text: String) = ui.appears(hasContentDescription(text), LONG)
        /** Голос дошёл до Бориса: звук приходит, даже если это тишина эмулятора. */
        fun heard() {
            if (!sound) return
            try { wait("голос доходит") { boris.rooms.voices.first { me.myId in it } } }
            catch (e: AssertionError) { throw AssertionError("${e.message}\nБорис: ${(borisRooms as LiveKitRooms).last?.tracks()}\nмы: ${(app.roomLines as LiveKitRooms).last?.tracks()}", e) }
        }
        val moderator = TestLogin.token(BuildConfig.SERVER, "+79990000002")
        /** Голос порой слышно раньше, чем сервер узнал от LiveKit, что мы вошли; до этого и модератору нас не видно. */
        fun moderate(room: Channel, what: String, body: String = "") {
            wait("сервер видит нас в «${room.name}»") { boris.stars.stars.first { all -> all[office.id]?.people(room).orEmpty().any { it.userId == me.myId } } }
            TestLogin.moderate(BuildConfig.SERVER, moderator, office.id, room.id, me.myId, what, body)
        }

        tap(chatsTab)
        sit(meeting)
        see("Борис там")
        shot("4-live-room")
        tap(hasText("Борис там"))
        settled("Переговорная")
        inside(me, meeting, true)
        see("Комната, 2 из ${meeting.capacity}")
        see("Борис Громов")
        heard()
        shot("4-voices")
        tap(hasContentDescription("Выключить микрофон"))
        see("вас не слышно")
        if (sound) wait("у Бориса видно, что микрофон выключен") { boris.rooms.open.first { it?.isEmpty() == true } }
        tap(hasContentDescription("Включить микрофон"))
        description("Выключить микрофон")
        if (sound) {
            wait("микрофон снова включён") { boris.rooms.open.first { it?.contains(me.myId) == true } }
            // Несколько раз подряд: каждый раз голос уходит и приходит новой дорожкой, и потеряться не должна ни одна.
            repeat(4) {
                moderate(meeting, "mute", """{"muted":true}""")
                see("Модератор выключил ваш микрофон")
                wait("микрофон забрали") { me.rooms.now.first { it?.silenced == true } }
                moderate(meeting, "mute", """{"muted":false}""")
                wait("микрофон вернули") { me.rooms.now.first { it?.silenced == false } }
                wait("старый голос стих") { boris.rooms.voices.first { me.myId !in it } }
                tap(hasContentDescription("Включить микрофон"))
                description("Выключить микрофон")
                heard()
            }
        }

        roomPeople(boris)
        roomCameras(boris, meeting)

        // Комната свёрнута: полоска над чатами. Нам звонят — из Комнаты выходим.
        tap(hasContentDescription("Свернуть"))
        see("Вас слышно")
        shot("4-capsule")
        rise(meeting)
        val chat = runBlocking { boris.openDirect(me.myId) }
        boris.calls.start(chat.id, me.myId)
        wait("нам звонят") { me.calls.now.first { it?.phase == CallPhase.Incoming } }
        me.calls.accept()
        wait("Комната уступила звонку") { me.rooms.now.first { it == null } }
        inside(me, meeting, false)
        wait("говорим") { me.calls.now.first { it?.phase == CallPhase.Active } }
        if (sound) wait("голос в звонке") { val his = (borisLines as WebRtc).last!!; while (his.packets().second < 50) delay(200) }
        boris.calls.hangUp()
        wait("звонок убран") { me.calls.now.first { it == null } }
        wait("звонок убран и у Бориса") { boris.calls.now.first { it == null } }
        see("Непрочитанные")

        // В Дирекции кто-то есть — туда стучатся.
        sit(board)
        tap(hasText("Созвездие"))
        see("1 из ${board.capacity}")
        tapRow("Дирекция")
        tap(hasText("Постучаться"))
        see("Вы постучались в «Дирекция»")
        shot("4-knock")
        boris.rooms.answer(wait("Борис слышит стук") { boris.rooms.visitors.first { it.isNotEmpty() } }.single(), KnockReply.Admit)
        settled("Дирекция")
        inside(me, board, true)
        see("Комната, 2 из ${board.capacity}")
        if (sound) {
            moderate(board, "remove")
            wait("нас вывели") { me.rooms.now.first { it == null } }
        } else { tap(hasContentDescription("Выйти из Комнаты")); inside(me, board, false) }
        see("Офис")
        rise(board)
        tap(chatsTab)
    }

    /** Делает дело, а если оно затянулось, пишет, чем в это время были заняты потоки. */
    private fun <T> unhurried(what: String, limit: Long, block: suspend () -> T): T {
        val seen = ConcurrentHashMap<String, Int>()
        val from = System.nanoTime()
        val watcher = thread(isDaemon = true) {
            try {
                while (true) {
                    Thread.sleep(200)
                    for ((t, stack) in Thread.getAllStackTraces()) if (t.state == Thread.State.RUNNABLE && t != Thread.currentThread() && stack.isNotEmpty()) {
                        // Верх стека и ближайшие к нему наши строки: видно и что считается, и кто попросил.
                        val own = stack.filter { it.className.startsWith("ru.quazarmsg") }.take(3)
                        val top = stack.map { "${it.className.substringAfterLast('.')}.${it.methodName}" }.distinct().take(if (own.isEmpty()) 6 else 2)
                        seen.merge("${t.name}: ${top.joinToString(" ← ")}" + if (own.isEmpty()) "" else own.joinToString(" ← ", " … ") { "${it.fileName}:${it.lineNumber}" }, 1, Int::plus)
                    }
                }
            } catch (_: InterruptedException) {}
        }
        try { return runBlocking { block() } } finally {
            watcher.interrupt()
            val took = (System.nanoTime() - from) / 1_000_000
            if (took > limit) { println("Долго: $what, $took мс"); seen.entries.sortedByDescending { it.value }.take(25).forEach { println("  в ${it.value} замерах ${it.key}") } }
        }
    }

    /** Медленный эмулятор может и не застать ровно «0:02». */
    private val twoSeconds = SemanticsMatcher("прошло две секунды") { node ->
        node.config.getOrNull(SemanticsProperties.Text).orEmpty().any { t -> Regex("0:(\\d\\d)").matchEntire(t.text)?.let { it.groupValues[1].toInt() >= 2 } == true }
    }
    private val composer = hasSetTextAction()
    private val app get() = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as QuazarApp

    /** Код из сообщения Quazar_Admin_bot на другом устройстве. */
    private fun loginCode(device: QuazarApi): String = wait("код входа") {
        while (true) {
            for (chat in device.chats()) Regex("(?<!\\d)\\d{5}(?!\\d)").find(chat.lastMessage?.payload.orEmpty())?.let { return@wait it.value }
            delay(500)
        }
        @Suppress("UNREACHABLE_CODE") ""
    }

    /** Идёт по перенаправлениям, как браузер, до адреса приложения. */
    private fun redirects(from: String, change: (String) -> String = { it }): String {
        var url = from
        repeat(5) {
            if (!url.startsWith("http")) return url
            val call = (URI(url).toURL().openConnection() as HttpURLConnection).apply { instanceFollowRedirects = false }
            url = call.getHeaderField("Location")?.let { change(URI(url).resolve(it).toString()) } ?: error("Нет перенаправления: ${call.responseCode} $url")
        }
        return url
    }

    private fun comeBack(link: String) = open(Intent(Intent.ACTION_VIEW, link.toUri()).setPackage(app.packageName).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))

    /** Ссылка с сайта, нажатая в другом приложении. Проверочный сервер в манифест не вписан, поэтому экран называем прямо. */
    private fun siteLink(link: String) = open(Intent(Intent.ACTION_VIEW, link.toUri()).setClass(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))

    /** Какие адреса сайта приложение берёт себе. */
    private fun claims() {
        fun ours(path: String) = app.packageManager.queryIntentActivities(
            Intent(Intent.ACTION_VIEW, "https://quazar-msg.ru$path".toUri()).addCategory(Intent.CATEGORY_BROWSABLE).setPackage(app.packageName), 0,
        ).isNotEmpty()
        listOf("/invite/abc", "/visit/abc").forEach { check(ours(it)) { "$it не открывается в приложении" } }
        listOf("/", "/guest/abc", "/connect", "/auth/yandex").forEach { check(!ours(it)) { "$it должна остаться браузеру" } }
    }

    private fun send(text: String) {
        ui.appears(composer, LONG)
        ui.onNode(composer).performTextInput(text)
        submit("Отправить", text)
    }

    /**
     * Нажать кнопку у поля ввода и дождаться, что [text] из него ушёл. Клавиатура на медленном эмуляторе выезжает прямо
     * во время касания, и кнопка уходит из-под пальца: если текст остался в поле, касание до неё не дошло, нажимаем ещё раз.
     */
    private fun submit(button: String, text: String) {
        var tapped = 0L
        ui.waitUntil("поле ввода освободилось", LONG) {
            val sent = ui.onAllNodes(composer and hasText(text)).fetchSemanticsNodes().isEmpty()
            if (!sent && System.nanoTime() - tapped > 3_000_000_000) { tap(hasContentDescription(button)); tapped = System.nanoTime() }
            sent
        }
    }

    /** Вкладка внизу: так же называется и раздел Звезды. */
    private val chatsTab = hasText("Чаты") and SemanticsMatcher.keyIsDefined(SemanticsProperties.Selected)

    /** Строка в «Созвездии» может быть ниже края экрана. */
    private fun tapRow(text: String) {
        ui.appears(hasText(text), LONG)
        ui.onNode(hasText(text)).performScrollTo()
        tap(hasText(text))
    }

    private fun tap(what: SemanticsMatcher, type: String? = null) {
        ui.appears(what, LONG)
        ui.waitForIdle()
        ui.onNode(what).run { performClick(); if (type != null) performTextInput(type) }
    }

    private fun menu(text: String) {
        // У неотправленного меню другое, а собеседник порой видит сообщение раньше, чем приходит ответ сервера.
        ui.waitUntil("сообщение отправлено", LONG) { ui.onAllNodes(hasContentDescription("Ждёт отправки")).fetchSemanticsNodes().isEmpty() }
        // На медленном эмуляторе клавиатура выезжает через секунду после касания поля и сдвигает ленту прямо под пальцем.
        noKeyboard(hide = true)
        ui.waitForIdle()
        val all = ui.onAllNodes(hasText(text))
        // Лента ещё едет (закрывается клавиатура, пришло сообщение) — нажатие попало бы в соседнее.
        still(all)
        // Тот же текст бывает и в цитате; само сообщение ниже всех.
        val lowest = all.fetchSemanticsNodes().withIndex().maxBy { it.value.boundsInRoot.top }.index
        all[lowest].performTouchInput { longClick() }
        ui.appears(hasText("Ответить"), LONG)
        ui.waitForIdle()
    }

    /** Дождаться, пока всё это перестанет двигаться. */
    private fun still(all: SemanticsNodeInteractionCollection) {
        var last: Any? = null
        var since = System.nanoTime()
        ui.waitUntil("экран остановился", LONG) {
            val now = all.fetchSemanticsNodes().map { it.boundsInWindow }
            if (now != last) { last = now; since = System.nanoTime() }
            now.isNotEmpty() && System.nanoTime() - since > 1_000_000_000
        }
    }

    private fun noKeyboard(hide: Boolean = false) {
        var closed = 0L
        ui.waitUntil("клавиатура закрылась", LONG) {
            var open = true
            ui.activityRule.scenario().onActivity {
                open = ViewCompat.getRootWindowInsets(it.window.decorView)?.isVisible(WindowInsetsCompat.Type.ime()) == true
                if (hide) WindowCompat.getInsetsController(it.window, it.window.decorView).hide(WindowInsetsCompat.Type.ime())
            }
            // После ввода клавиатура выезжает не сразу: увидев, что её ещё нет, тест нажимал кнопку, а та уезжала из-под пальца.
            // Поэтому ждём, пока её нет уже какое-то время: заодно и экран успевает встать на место.
            val now = System.nanoTime()
            if (open) closed = 0 else if (closed == 0L) closed = now
            closed != 0L && (!hide || !sound || now - closed >= SETTLED_NS)
        }
    }

    private fun see(text: String) = ui.appears(hasText(text, substring = true), LONG)

    private fun <T> wait(what: String, limit: Long = LONG, block: suspend () -> T): T =
        try { unhurried(what, 10_000) { withTimeout(limit) { block() } } } catch (e: kotlinx.coroutines.TimeoutCancellationException) { throw AssertionError("Не дождались: $what", e) }

    private fun received(who: Account, chatId: String, match: (String) -> Boolean): Message = wait("сообщение у собеседника") {
        who.history(chatId).first { h -> h.messages.any { m -> (Payloads.open(m.payload).content as? Content.Text)?.let { match(it.text) } == true } }.messages.last { match(it.payload) }
    }

    /** Второй человек — то же ядро без экрана. */
    /** Код безопасности: сверили, собеседник сменил ключ, отправка стоит, пока не подтвердим новый. */
    private fun safety() {
        val hers = TestLogin.token(BuildConfig.SERVER, "+79990000009")
        // На небольшом экране кнопки ниже края.
        fun press(button: String) { see(button); ui.onNode(hasText(button)).performScrollTo(); tap(hasText(button)) }
        fun change() = AccountKey(JvmCrypto.random(32)).also { TestLogin.changeKey(BuildConfig.SERVER, hers, it.publicKey) }
        change()
        tap(hasText("Поиск в Quazar"))
        tap(hasSetTextAction(), type = "ira")
        tap(hasText("Ирина Лапина"))
        see("Чат зашифрован")
        send("Привет, Ирина!")

        change()
        see("Собеседник сменил ключ шифрования")
        shot("5-rekeyed")
        tap(hasContentDescription("Скрыть"))
        ui.vanishes(hasText("Собеседник сменил ключ шифрования", substring = true), LONG)

        tap(hasText("Ирина Лапина"))
        see("код вы ещё не сверяли")
        shot("5-code")
        if (sound) {
            press("Отсканировать код собеседника")
            see("Наведите камеру")
            shot("5-scan")
            tap(hasContentDescription("Закрыть"))
        }
        press("Я проверил код")
        see("Ключ проверен")
        tap(hasContentDescription("Назад"))

        ui.onNode(composer).performTextInput("секрет")
        val now = change()
        see("Отправка остановлена")
        ui.onNode(composer).assertDoesNotExist()
        shot("5-blocked")
        tap(hasText("Что делать?"))
        see("Изменился ключ, который вы проверяли")
        shot("5-changed")
        press("Доверяю новому ключу")
        see("Ключ проверен")
        tap(hasContentDescription("Назад"))
        // Черновик дождался.
        see("секрет")
        submit("Отправить", "секрет")
        val api = QuazarApi(okHttpEngine(), BuildConfig.SERVER, ClientInfo("t", "t")).apply { token = hers }
        wait("дошло под новым ключом") {
            while (api.chats().none { c -> api.messages(c.id).any { Envelope.decrypt(it.payload, listOf(now.seed)) == "секрет" } }) delay(200)
        }
        tap(hasContentDescription("Назад"))
    }

    private fun signInBoris(): Account = runBlocking {
        val messenger = Messenger(okHttpEngine(), BuildConfig.SERVER, ClientInfo("android-native/test", "QuazarAndroid/test"), MemoryStore(), MemoryBlobs(), JvmCrypto, scope, lines = borisLines, roomLines = borisRooms)
        messenger.restore()
        messenger.signIn(TestLogin.token(BuildConfig.SERVER, "+79990000002"))
        val account = (messenger.session.value as SessionState.SignedIn).account
        withTimeout(LONG) { account.keys.first { it == KeyStatus.Ready } }
        account
    }

    private fun photo(): ByteArray {
        val bitmap = android.graphics.Bitmap.createBitmap(480, 360, android.graphics.Bitmap.Config.ARGB_8888).apply { eraseColor(android.graphics.Color.rgb(90, 60, 160)) }
        return java.io.ByteArrayOutputStream().also { bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 80, it) }.toByteArray()
    }

    class MemoryStore : SecretStore {
        private val data = ConcurrentHashMap<String, ByteArray>()
        override suspend fun read(name: String) = data[name]
        override suspend fun write(name: String, value: ByteArray) { data[name] = value }
        override suspend fun delete(name: String) { data.remove(name) }
        override suspend fun deleteAll(prefix: String) { data.keys.removeAll { it.startsWith(prefix) } }
    }

    private class MemoryBlobs : BlobCache {
        private val data = ConcurrentHashMap<String, ByteArray>()
        override suspend fun read(id: String) = data[id]
        override suspend fun write(id: String, blob: ByteArray) { data[id] = blob }
        override suspend fun clear() = data.clear()
    }

    private companion object {
        const val LONG = 20_000L
        /** Столько клавиатуры не должно быть видно, чтобы поверить, что она уже не выедет. */
        const val SETTLED_NS = 700_000_000L
    }
}

private fun org.junit.rules.TestRule.scenario() = (this as androidx.test.ext.junit.rules.ActivityScenarioRule<*>).scenario
