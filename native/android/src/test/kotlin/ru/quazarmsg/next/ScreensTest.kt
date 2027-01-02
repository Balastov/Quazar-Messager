package ru.quazarmsg.next

import android.graphics.BitmapFactory
import android.view.View
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.github.takahirom.roborazzi.captureRoboImage
import java.io.File
import java.time.Instant
import java.time.temporal.ChronoUnit
import kotlin.time.Clock
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import ru.quazarmsg.next.ui.Dates
import ru.quazarmsg.next.ui.NewPupilScreen
import ru.quazarmsg.next.ui.MeetingStrip
import ru.quazarmsg.next.ui.GuideRoomScreen
import ru.quazarmsg.next.ui.GuideRoomBody
import ru.quazarmsg.next.ui.GuideRoomActs
import ru.quazarmsg.next.ui.GuideLinkBody
import ru.quazarmsg.next.ui.DecideBody
import ru.quazarmsg.next.ui.CabinetView
import ru.quazarmsg.next.ui.CabinetActs
import ru.quazarmsg.next.ui.Cabinet
import ru.quazarmsg.core.star.StarKind
import ru.quazarmsg.core.guide.Board
import ru.quazarmsg.core.guide.BoardItem
import ru.quazarmsg.core.guide.BoardPoint
import ru.quazarmsg.core.guide.QueueEntry
import ru.quazarmsg.core.guide.SavedVisit
import ru.quazarmsg.core.guide.Visit
import ru.quazarmsg.core.guide.VisitInfo
import ru.quazarmsg.core.guide.VisitProfile
import ru.quazarmsg.core.guide.VisitRoom
import ru.quazarmsg.core.guide.VisitState
import ru.quazarmsg.core.room.RoomGuest
import ru.quazarmsg.core.guide.GuideState
import ru.quazarmsg.core.guide.GuideRoom
import ru.quazarmsg.core.guide.GuidePerson
import ru.quazarmsg.core.guide.GuideMeeting
import ru.quazarmsg.core.guide.GuideDevice
import ru.quazarmsg.core.api.CallRecord
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.ChatMember
import ru.quazarmsg.core.api.Contact
import ru.quazarmsg.core.api.LoginProviders
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.Passkey
import ru.quazarmsg.core.api.Presence
import ru.quazarmsg.core.api.Reaction
import ru.quazarmsg.core.api.Reply
import ru.quazarmsg.core.api.StickerInfo
import ru.quazarmsg.core.api.StickerPack
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.call.Call
import ru.quazarmsg.core.call.CallPhase
import ru.quazarmsg.core.call.Lost
import ru.quazarmsg.core.call.Voices
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.FileRef
import ru.quazarmsg.core.chat.History
import ru.quazarmsg.core.chat.ImageRef
import ru.quazarmsg.core.chat.KeyRequestState
import ru.quazarmsg.core.chat.KeyStatus
import ru.quazarmsg.core.chat.NoticeLevel
import ru.quazarmsg.core.chat.NoticeRule
import ru.quazarmsg.core.chat.NoticeScope
import ru.quazarmsg.core.chat.OutboxItem
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.chat.PeerKey
import ru.quazarmsg.core.chat.PhotoFile
import ru.quazarmsg.core.chat.Search
import ru.quazarmsg.core.chat.VideoMeta
import ru.quazarmsg.core.chat.VoiceRef
import ru.quazarmsg.core.crypto.SafetyCode
import ru.quazarmsg.core.room.DoorKind
import ru.quazarmsg.core.room.MyKnock
import ru.quazarmsg.core.room.OpenDoor
import ru.quazarmsg.core.room.Picture
import ru.quazarmsg.core.room.SiteNews
import ru.quazarmsg.core.room.Stay
import ru.quazarmsg.core.room.StayPhase
import ru.quazarmsg.core.room.Visitor
import ru.quazarmsg.core.room.WatchItem
import ru.quazarmsg.core.room.WatchLink
import ru.quazarmsg.core.room.WatchState
import ru.quazarmsg.core.room.Watching
import ru.quazarmsg.core.star.Booking
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.Floor
import ru.quazarmsg.core.star.Gathering
import ru.quazarmsg.core.star.InvitePreview
import ru.quazarmsg.core.star.Occupant
import ru.quazarmsg.core.star.Poll
import ru.quazarmsg.core.star.PollOption
import ru.quazarmsg.core.star.Reminders
import ru.quazarmsg.core.star.RoomDays
import ru.quazarmsg.core.star.Rewrite
import ru.quazarmsg.core.star.SeriesScope
import ru.quazarmsg.core.star.SharedStar
import ru.quazarmsg.core.star.Span
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.StarFeed
import ru.quazarmsg.core.star.StarFile
import ru.quazarmsg.core.star.StargazerAnswer
import ru.quazarmsg.core.star.StargazerCard
import ru.quazarmsg.core.star.StargazerExchange
import ru.quazarmsg.core.star.StargazerSource
import ru.quazarmsg.core.star.StarInfo
import ru.quazarmsg.core.star.StarInvite
import ru.quazarmsg.core.star.StarLimits
import ru.quazarmsg.core.star.StarMember
import ru.quazarmsg.core.star.StarMessage
import ru.quazarmsg.core.star.StarReaction
import ru.quazarmsg.core.star.StarReply
import ru.quazarmsg.core.star.StarTask
import ru.quazarmsg.core.star.StarUnread
import ru.quazarmsg.core.star.TaskTime
import ru.quazarmsg.core.login.LoginActions
import ru.quazarmsg.core.login.LoginState
import ru.quazarmsg.core.login.LoginStep
import ru.quazarmsg.core.login.NameCheck
import ru.quazarmsg.core.login.Signup
import ru.quazarmsg.next.ui.*
import kotlin.time.toKotlinInstant
import ru.quazarmsg.next.ui.BookingBody
import ru.quazarmsg.next.ui.BookingForm
import ru.quazarmsg.next.ui.BookingFormBody
import ru.quazarmsg.next.ui.BookingsView
import ru.quazarmsg.next.ui.CalendarActs
import ru.quazarmsg.next.ui.CalendarMode
import ru.quazarmsg.next.ui.CalendarScreen
import ru.quazarmsg.next.ui.CalendarView
import ru.quazarmsg.next.ui.CallInScreen
import ru.quazarmsg.next.ui.CancelBody
import ru.quazarmsg.next.ui.ChatSearch
import ru.quazarmsg.next.ui.Fit
import ru.quazarmsg.next.ui.InviteScreen
import ru.quazarmsg.next.ui.JoinStarScreen
import ru.quazarmsg.next.ui.NewPlace
import ru.quazarmsg.next.ui.NewPlaceScreen
import ru.quazarmsg.next.ui.NewStarScreen
import ru.quazarmsg.next.ui.NoticeBody
import ru.quazarmsg.next.ui.PersonActs
import ru.quazarmsg.next.ui.PersonBody
import ru.quazarmsg.next.ui.RemindBody
import ru.quazarmsg.next.ui.ShareScreen
import ru.quazarmsg.next.ui.StarSearch
import ru.quazarmsg.next.ui.StickerPanel
import ru.quazarmsg.next.ui.StickerSource

/** Рисует экраны на вымышленных данных; снимки — в build/screens (в CI — в файлах сборки). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = android.app.Application::class, qualifiers = "ru-w411dp-h891dp-420dpi")
class ScreensTest {
    @get:Rule val compose = createComposeRule()

    private val me = User("u-me", "alice", "Алиса Волкова", "+79990000001")
    private val boris = User("u-b", "bob", "Борис Громов")
    private val vera = User("u-v", "vera", "Вера Седова")
    private fun ago(minutes: Long) = Instant.now().minus(minutes, ChronoUnit.MINUTES).toString()
    private fun message(id: String, from: User?, text: String, minutes: Long, status: String = Message.READ, reply: Reply? = null, reactions: List<Reaction> = emptyList(), edited: Boolean = false) =
        Message(id, "c1", from?.id, text, status, createdAt = ago(minutes), editedAt = if (edited) ago(minutes) else null, replyTo = reply, reactions = reactions)
    private fun direct(id: String, who: User, last: Message?, unread: Int = 0) =
        Chat(id, "direct", createdAt = ago(9000), members = listOf(ChatMember(me), ChatMember(who)), lastMessage = last, unreadCount = unread)

    private val photo = ImageRef("11111111-2222-3333-4444-555555555555", "k", "image/jpeg", 1200.0, 900.0)
    private val source = object : PictureSource by PictureSource.None {
        private val image = Class.forName("ru.quazarmsg.next.ScreensTest").getResourceAsStream("/photo.jpg")!!.use(BitmapFactory::decodeStream).asImageBitmap()
        override fun cachedPhoto(ref: ImageRef, side: Int): ImageBitmap = image
    }

    private fun shot(name: String, dark: Boolean = true, content: @Composable () -> Unit) {
        compose.setContent { QuazarTheme(dark) { WithPictures(source) { Box(Modifier.fillMaxSize().background(colors.background)) { content() } } } }
        compose.onRoot().captureRoboImage("build/screens/$name.png")
    }

    private object NoLogin : LoginActions {
        override fun phone(value: String) {}
        override fun verify() {}
        override fun codeLogin() {}
        override fun oauth(provider: ru.quazarmsg.core.api.OAuthProvider) {}
        override fun passkey() {}
        override fun submitCode(code: String) {}
        override fun signup() {}
        override fun profile(value: Signup) {}
        override fun recheck() {}
        override fun create() {}
        override fun back() {}
    }

    @Test fun signupPhone() = shot("signup-phone") { LoginScreen(LoginState(phone = "9990000001", signup = Signup()), null, NoLogin) }
    @Test fun signupPhoneTaken() = shot("signup-phone-taken") {
        LoginScreen(LoginState(error = "Этот номер уже зарегистрирован", phone = "9990000001", signup = Signup(provider = ru.quazarmsg.core.api.OAuthProvider.Yandex, phoneTaken = true)), null, NoLogin)
    }
    @Test fun signupProfile() = shot("signup-profile") {
        LoginScreen(LoginState(LoginStep.Profile, "9990000001", signup = Signup("anna_ivanova", NameCheck.Free, "Анна", discoverable = false)), null, NoLogin)
    }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.3f) fun signupProfileSmall() = shot("signup-profile-small") {
        LoginScreen(LoginState(LoginStep.Profile, "9990000001", signup = Signup("alice", NameCheck.Bad("Этот никнейм уже занят"))), null, NoLogin)
    }
    @Test fun login() = shot("login") { LoginScreen(LoginState(phone = "9990000001", providers = LoginProviders(true, true)), null, NoLogin) }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.3f) fun loginSmall() = shot("login-small") { LoginScreen(LoginState(providers = LoginProviders(true, true)), null, NoLogin) }
    @Test fun loginError() = shot("login-error") { LoginScreen(LoginState(phone = "999", providers = LoginProviders(true, true), error = "Слишком много попыток. Подождите немного"), null, NoLogin) }
    @Test fun loginCall() = shot("login-call") {
        LoginScreen(LoginState(LoginStep.Call("+78001234567", Instant.now().plusSeconds(290).toKotlinInstant()), "9990000001"), null, NoLogin)
    }
    @Test fun loginCode() = shot("login-code") { LoginScreen(LoginState(LoginStep.Code(Instant.now().plusSeconds(40).toKotlinInstant()), "9990000001"), null, NoLogin) }

    private fun keys(state: KeysState): @Composable () -> Unit = { KeysScreen(KeyStatus.NeedsKeys(true), state, {}, {}, {}, {}, {}) }
    @Test fun keysChoice() = shot("keys", content = keys(KeysState()))
    @Test fun keysPasskey() = shot("keys-passkey") { KeysScreen(KeyStatus.NeedsKeys(true), KeysState(), {}, {}, {}, {}, {}, {}) }

    private val passkeys = listOf(Passkey("1", "a", "Quazar на Pixel 9", "PKB1:x", "2026-12-24T10:00:00Z", "2026-12-24T12:00:00Z"), Passkey("2", "b", "Chrome на Windows", null, "2025-11-02T10:00:00Z"))
    @Test fun passkeysList() = shot("passkeys") { PasskeysScreen(PasskeysState(passkeys, done = "Переписка сохранена в ключ доступа"), true, {}, {}, {}, {}, {}) }
    @Test fun passkeysCall() = shot("passkeys-call", false) { PasskeysScreen(PasskeysState(passkeys.take(1), proof = PasskeyProof.Call("+79990000001", "+78001234567")), true, {}, {}, {}, {}, {}) }
    @Test fun keysNumber() = shot("keys-number", content = keys(KeysState(KeyRequestState.Number(47))))

    private object NoList : ChatListActions {
        override fun open(chat: Chat) {}
        override fun openPerson(user: User) {}
        override fun newChat() {}
        override fun tab(tab: Tab) {}
        override fun keys() {}
        override fun report() {}
        override fun dismissReport() {}
    }

    private fun list(connected: Boolean = true, keys: KeyStatus = KeyStatus.Ready) = ChatListState(
        me, listOf(
            direct("c1", boris, message("1", boris, "Встречаемся в **семь** у входа, билеты у меня", 4), 2),
            direct("c2", vera, message("2", me, "Посмотрю вечером и отвечу", 60 * 26)),
            Chat("c3", "saved", createdAt = ago(9000), lastMessage = message("3", me, "Купить лампочки", 60 * 50)),
            Chat("c4", "group", "Поход в горы", ago(9000), members = listOf(ChatMember(me), ChatMember(vera), ChatMember(boris)), lastMessage = message("4", vera, Payloads.encodeImage(photo), 60 * 24 * 9), unreadCount = 128),
            Chat("c5", "news", createdAt = ago(9000), lastMessage = message("5", null, "Вышла версия 3.4.0", 60 * 24 * 20)),
        ), true, connected, keys, mapOf(boris.id to Presence(boris.id, true)), mapOf("c2" to setOf(vera.id)),
    )

    @Test fun chats() = shot("chats") { ChatListScreen(list(), NoList, {}, {}) }
    @Test fun chatsLight() = shot("chats-light", false) { ChatListScreen(list(false, KeyStatus.NeedsKeys(true)), NoList, {}, {}) }
    @Test fun chatsEmpty() = shot("chats-empty") { ChatListScreen(list().copy(chats = emptyList(), crashed = true), NoList, {}, {}) }
    @Test fun search() = shot("search") { ChatListScreen(list().copy(query = "ве", found = Found(listOf(vera, User("u-o", "olga", "Ольга Ветрова")))), NoList, {}, {}) }
    @Test fun nothingUnread() = shot("chats-filter") { ChatListScreen(list().run { copy(chats = chats.map { it.copy(unreadCount = 0) }, filter = ChatFilter.Unread) }, NoList, {}, {}) }
    @Test fun newChat() = shot("new-chat") {
        NewChatScreen("", {}, listOf(Contact(boris, "Боря с работы"), Contact(vera), Contact(User("u-i", "igor", "Игорь Петров"))), list().presence + (vera.id to Presence(vera.id, false, lastSeen = ago(35))), Found(), {}, {}, {})
    }

    private object NoChat : ChatActions {
        override fun back() {}
        override fun call() {}
        override fun keys() {}
        override fun type(value: TextFieldValue) {}
        override fun send() {}
        override fun pickPhoto() {}
        override fun pickFile() {}
        override fun recordRound() {}
        override fun record() {}
        override fun sendRecording() {}
        override fun dropRecording() {}
        override fun cancelExtra() {}
        override fun menu(data: BubbleData) {}
        override fun react(message: Message, emoji: String) {}
        override fun photos(images: List<ImageRef>, index: Int) {}
        override fun video(file: FileRef) {}
        override fun loadOlder() {}
        override fun retryUpload() {}
        override fun dropUpload() {}
        override fun stickers() {}
        override fun search(query: String?) {}
        override fun deeper() {}
        override fun jump(message: Message) {}
        override fun arrived() {}
    }

    private fun chat() = ChatState(
        direct("c1", boris, null), me.id,
        History(listOf(
            message("0", boris, "Привет! Нашёл место на субботу: https://example.com/place", 60 * 24 + 5),
            message("1", me, Payloads.encodeImage(photo), 50, reactions = listOf(Reaction(boris.id, "🔥"), Reaction(me.id, "🔥"))),
            message("2", me, "Вот так там сейчас", 49),
            message("3", boris, "Красота. Что взять:\n- **куртку**, вечером холодно\n- термос\n- `карту` офлайн", 30, edited = true),
            message("4", me, "Куртка есть, термос возьму у Веры", 20, reply = Reply("3", boris.id, "Красота. Что взять: куртку")),
            message("5", boris, "ENC2:zzz", 12),
            message("6", boris, """VOC1:{"id":"11111111-2222-3333-4444-555555555555","key":"k","dur":14}""", 11),
            message("7", me, "Договорились", 2, Message.DELIVERED),
        ), complete = true),
        listOf(OutboxItem("o1", "c1", "Выезжаем в семь?", ago(0)), OutboxItem("o2", "c1", "И ещё одно", ago(0), error = "Собеседник ещё не настроил шифрование")),
        presence = Presence(boris.id, true),
    )

    @Test fun chatDark() = shot("chat") { ChatScreen(chat(), NoChat) }
    @Test fun chatLight() = shot("chat-light", false) { ChatScreen(chat().let { it.copy(history = it.history.copy(messages = it.history.messages.take(5)), outbox = emptyList()) }.copy(draft = TextFieldValue("Да, в семь"), replyTo = chat().history.messages[3]), NoChat) }
    @Composable private fun window(update: Update, allowed: Boolean = true) = Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.6f)).padding(24.dp), Alignment.Center) { UpdateWindow(update, allowed, {}, {}) }
    @Test fun updateWindow() = shot("update-window") { ChatListScreen(list(), NoList, {}, {}); window(Update("4.3.0")) }
    @Test fun updateWindowLight() = shot("update-window-light", false) { ChatListScreen(list(), NoList, {}, {}); window(Update("4.3.0")) }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun updateWindowSmall() = shot("update-window-small") { window(Update("4.3.0"), false) }
    @Test fun updateWindowLoading() = shot("update-window-loading") { window(Update("4.3.0", 40)) }
    @Test fun updateStrip() = shot("update-strip") { Column { UpdateStrip(Update("4.3.0"), true, {}, {}, Modifier.padding(top = 32.dp)); ChatListScreen(list(), NoList, {}, {}) } }
    @Test fun updateStripLight() = shot("update-strip-light", false) { Column { UpdateStrip(Update("4.3.0"), true, {}, {}, Modifier.padding(top = 32.dp)); ChatListScreen(list(), NoList, {}, {}) } }
    @Test fun updateStrips() = shot("update-strips") { Column { UpdateStrip(Update("4.3.0"), false, {}, {}); UpdateStrip(Update("4.3.0", 40), true, {}, {}); UpdateStrip(Update("4.3.0", error = "Не удалось скачать обновление. Проверьте интернет"), true, {}, {}) } }
    @Test fun chatRekeyed() = shot("chat-rekeyed") { ChatScreen(chat().copy(trust = PeerKey.State.Rekeyed, outbox = emptyList()), NoChat) }
    @Test fun chatKeyChanged() = shot("chat-key-changed", false) { ChatScreen(chat().copy(trust = PeerKey.State.Changed, outbox = emptyList(), draft = TextFieldValue("секрет")), NoChat) }

    private val code = SafetyCode.parse("QZV1:719930865577934679949257457357431257442054241161799431557971")!!
    @Composable private fun safety(state: PeerKey.State, match: Boolean? = null) = SafetyScreen("Борис Громов", state, code, match, "", {}, {}, {})
    @Test fun safetyChanged() = shot("safety-changed") { safety(PeerKey.State.Changed, false) }
    @Test fun safetyVerified() = shot("safety-verified", false) { safety(PeerKey.State.Verified, true) }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun safetySmallScreenLargeText() = shot("safety-small") { safety(PeerKey.State.Rekeyed) }
    @Test fun safetyMissing() = shot("safety-missing") { SafetyScreen("Борис Громов", null, null, null, "Код появится, когда будет связь.", {}, {}, {}) }
    @Test fun safetyScan() = shot("safety-scan") { ScanPanel("Борис Громов", false, null, {}) {} }

    /** Код с нашего экрана читается камерой: и прямо, и боком, и с хвостами строк, как их отдаёт камера. */
    @Test fun safetyCodeIsReadFromTheScreen() {
        shot("safety") { safety(PeerKey.State.Unverified) }
        val screen = compose.onRoot().captureToImage().asAndroidBitmap()
        val (w, h) = screen.width to screen.height
        fun gray(x: Int, y: Int) = (screen.getPixel(x, y) shr 8).toByte()
        val stride = w + 40
        val straight = ByteArray(stride * h).also { for (y in 0 until h) for (x in 0 until w) it[y * stride + x] = gray(x, y) }
        assertEquals(code, QrCode.read(straight, stride, w, h)?.let(SafetyCode::parse))
        val side = ByteArray(w * h).also { for (y in 0 until h) for (x in 0 until w) it[x * h + (h - 1 - y)] = gray(x, y) }
        assertEquals(code, QrCode.read(side, h, h, w)?.let(SafetyCode::parse))
        assertNull(QrCode.read(ByteArray(stride * h), stride, w, h))
    }
    @Test fun chatOffline() = shot("chat-offline") {
        ChatScreen(chat().copy(history = History(), outbox = emptyList(), connected = false, keys = KeyStatus.NeedsKeys(false)), NoChat)
    }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun chatSmallScreenLargeText() = shot("chat-small") { ChatScreen(chat(), NoChat) }
    private object NoStars : StarsActs {
        override fun pickStar() {}
        override fun people() {}
        override fun notices() {}
        override fun newStar() {}
        override fun joinStar() {}
        override fun invite() {}
        override fun build(room: Boolean) {}
        override fun buildOn(floor: Floor) {}
        override fun fold(what: String) {}
        override fun room(room: Channel) {}
        override fun open(satellite: Channel) {}
        override fun tasks() {}
        override fun stargazer() {}
        override fun tab(tab: Tab) {}
    }

    private fun room(id: String, name: String, floor: String, capacity: Int?, access: String = "open") = Channel(id, "planet", name, capacity = capacity, roomKind = "meeting", access = access, floorId = floor)
    private val office = Star(
        "s1", "Квазар Офис", myRole = "member",
        channels = listOf(
            room("r1", "Переговорная", "f1", 10), room("r2", "Кухня", "f1", 20), room("r3", "Дирекция", "f1", 4, "invite"), room("r4", "Студия записи и монтажа", "f2", null),
            Channel("t1", "satellite", "общий"), Channel("t2", "satellite", "дизайн и всё, что с ним связано"), Channel("t3", "satellite", "объявления", announcement = true),
            Channel("t4", "satellite", "партнёры", sharedFrom = SharedStar("s9", "Орбита")),
        ),
        members = listOf(StarMember(vera, "owner"), StarMember(boris, "moderator"), StarMember(me)),
        voice = mapOf("r1" to listOf(Occupant(boris.id), Occupant(vera.id, micOff = true), Occupant("guest-1", guestName = "Олег", micOff = true, soundOff = true), Occupant("h", hidden = true), Occupant("u-i", "Игорь Петров", silenced = true)), "r4" to listOf(Occupant(boris.id))),
        floors = listOf(Floor("f1", "1 этаж"), Floor("f2", "2 этаж"), Floor("f3", "Мансарда")),
    )
    private fun sky() = StarsState(
        listOf(StarInfo("s1", office.name), StarInfo("s2", "Ночная смена", "gaming")), office,
        listOf(StarUnread("s1", "t1", 12, 1), StarUnread("s1", "t3", 1), StarUnread("s2", "x", 3)).associateBy { it.channelId }, 2, silent = false, quiet = setOf("t2", "t3"),
    )
    @Test fun stars() = shot("stars") { androidx.compose.runtime.CompositionLocalProvider(LocalMentions provides 1) { StarsScreen(sky(), NoStars) } }
    @Test fun starsLight() = shot("stars-light", false) { StarsScreen(sky().copy(folded = setOf("f1", "s1/chats")), NoStars) }
    @Test fun starsEmpty() = shot("stars-empty") { StarsScreen(StarsState(emptyList()), NoStars) }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun starsSmall() = shot("stars-small") { StarsScreen(sky(), NoStars) }
    private val own = office.copy(myRole = "owner", permissions = listOf("invite", "manage_channels"))
    @Test fun starsOwn() = shot("stars-own") { StarsScreen(sky().copy(star = own.copy(members = own.members.take(1), voice = emptyMap())), NoStars) }
    private object NoCabinet : CabinetActs {
        override fun enter(channelId: String) {}
        override fun decide(entry: QueueEntry) {}
        override fun room(room: Channel) {}
        override fun link() {}
        override fun add() {}
    }
    private fun at(minutes: Long) = java.time.OffsetDateTime.now(Dates.MOSCOW).withHour(12).withMinute(0).plusMinutes(minutes).toString()
    private val lessons = Star("g1", "Уроки английского", kind = "guide", myRole = "owner", permissions = listOf("manage_channels"), members = listOf(StarMember(me, "owner")),
        channels = listOf("Соня и Ирина", "Петя", "Аня Соколова", "Прежние уроки").mapIndexed { i, name -> Channel("k$i", "planet", name) })
    private val guide = GuideState("abc123", listOf(
        GuideRoom("k0", listOf(GuidePerson("p0", "Соня", listOf(GuideDevice("d0", "Соня Петрова", "Safari · iPhone", since = "2026-12-20T10:00:00Z")), true), GuidePerson("p1", "Ирина"))),
        GuideRoom("k1", listOf(GuidePerson("p2", "Петя", history = true)), GuideMeeting("b", "Петя", "2026-12-20T10:00:00Z", at(60))),
        GuideRoom("k2", listOf(GuidePerson("p3", "Аня"))), GuideRoom("k3"),
    ), listOf(
        QueueEntry("q0", "Соня", "k0", true, "schedule", "2026-12-20T11:00:00Z"), QueueEntry("q1", "Аня", "k2", true, "again"), QueueEntry("q2", "Сонечка"),
    ), "q0")
    private fun cabinet(here: String? = null, state: GuideState? = guide) = CabinetView(lessons, state, here, mapOf("k0" to 3))
    private fun lessonsSky() = StarsState(listOf(StarInfo("g1", lessons.name, "guide")), lessons, silent = false)
    @Test fun guideCabinet() = shot("guide-cabinet") { StarsScreen(lessonsSky(), NoStars) { _, list -> Cabinet(cabinet(), NoCabinet, list) } }
    @Test fun guideCabinetLight() = shot("guide-cabinet-light", false) { StarsScreen(lessonsSky(), NoStars) { _, list -> Cabinet(cabinet("k1"), NoCabinet, list) } }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun guideCabinetSmall() = shot("guide-cabinet-small") { StarsScreen(lessonsSky(), NoStars) { _, list -> Cabinet(cabinet(), NoCabinet, list) } }
    @Test fun guideDecide() = shot("guide-decide") { DecideBody(lessons, guide, guide.queue[2].copy(name = "Соня"), null, false, null, {}) {} }
    @Test fun guideDecideGuest() = shot("guide-decide-guest", false) { DecideBody(lessons, guide, QueueEntry("q3", "Бабушка", "k0"), "k0", false, null, {}) {} }
    @Test fun guideRoomSheet() = shot("guide-room-sheet") { GuideRoomBody(cabinet("k1"), lessons.rooms.first(), {}, {}, {}, {}) }
    @Test fun guideLink() = shot("guide-link") { GuideLinkBody("https://quazar-msg.ru/visit/abc123", false, null, {}, {}) }
    @Test fun guidePupil() = shot("guide-pupil") { NewPupilScreen("", listOf("Соня", "Ирина"), "https://quazar-msg.ru/visit/abc123", false, null, {}, {}, {}, {}) }
    @Test fun guideDevices() = shot("guide-devices") { GuideRoomScreen(lessons.rooms.first(), guide.rooms.first().people, false, null, object : GuideRoomActs {
        override fun back() {}
        override fun rename(name: String) {}
        override fun add(name: String, history: Boolean) {}
        override fun rename(person: GuidePerson, name: String) {}
        override fun remove(person: GuidePerson) {}
        override fun unlink(device: GuideDevice) {}
        override fun delete() {}
    }) }
    @Test fun guideMeeting() = shot("guide-meeting") {
        val live = lessons.copy(voice = mapOf("k1" to listOf(Occupant(me.id), Occupant("guest-p2", guestName = "Петя"))))
        RoomScreen(RoomView(Stay("g1", "k1", "Петя", phase = StayPhase.Inside), live, me, setOf(me.id, "guest-p2")), MutableStateFlow(emptyMap()), NoRoom, { MeetingStrip(guide, "k1", NoCabinet) }, ::Picturesque)
    }
    // «Путеводная» глазами ученика.
    private val teacher = VisitInfo("Уроки английского", "Анна Петровна", "g1")
    private val sonya = VisitProfile("guest-p1", "ключ", "Соня")
    private fun visit(status: String = "idle", vararg rooms: VisitRoom = arrayOf(VisitRoom("k0")), approved: Boolean = true) =
        Visit("abc", teacher, listOf(sonya), sonya, VisitState(teacher.starName, teacher.teacher, approved, "Соня", if (approved) rooms.toList() else emptyList(), status, busy = true), unread = 2)
    private val noVisit = object : VisitActs {
        override fun back() {}
        override fun choose(name: String) {}
        override fun introduce(name: String, other: Boolean) {}
        override fun notMe() {}
        override fun pick(room: VisitRoom) {}
        override fun enter() {}
        override fun giveUp() {}
        override fun chat(room: VisitRoom) {}
        override fun board(room: VisitRoom) {}
        override fun forget() {}
    }
    @Test fun visitMeet() = shot("visit-meet") { VisitScreen(Visit("abc", teacher), false, null, "Соня", noVisit) }
    @Test fun visitWho() = shot("visit-who", false) { VisitScreen(Visit("abc", teacher, listOf(sonya, sonya.copy(identity = "guest-p2", name = "Петя"))), false, null, "", noVisit) }
    @Test fun visitRoom() = shot("visit-room") { VisitScreen(visit(rooms = arrayOf(VisitRoom("k0"), VisitRoom("k1", listOf("Ирина"), java.time.OffsetDateTime.now().plusDays(1).toString()))), false, null, "", noVisit) }
    @Test fun visitWaiting() = shot("visit-waiting") { VisitScreen(visit("waiting"), false, null, "", noVisit) }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun visitSmall() = shot("visit-small", false) { VisitScreen(visit("waiting", approved = false), false, "Нет связи с сервером Quazar", "", noVisit) }
    @Test fun visitTalk() = shot("visit-talk") {
        val stay = Stay("g1", "k0", "Ваша Комната", phase = StayPhase.Inside, guest = RoomGuest("abc", "guest-p1", "Соня"))
        RoomScreen(RoomView(stay, visitStar(stay, stay.guest!!, mapOf("t" to "Анна Петровна")), me.copy(id = "guest-p1"), setOf("t"), unread = 2, board = true), MutableStateFlow(mapOf("t" to 0.5f)), NoRoom, film = ::Picturesque)
    }
    @Test fun visitChat() = shot("visit-chat") {
        val anna = User("by:Анна Петровна", "Анна Петровна")
        fun said(id: String, who: User, text: String, minutes: Long, file: StarFile? = null) = StarMessage(id, "visit/abc/k0", "k0", who, text, if (file != null) "file" else "text", file, createdAt = ago(minutes))
        ChatScreen(visitChat("k0", "Анна Петровна", "guest-p1", StarFeed(listOf(
            said("1", anna, "Соня, к пятнице прочитайте вторую главу", 90), said("2", anna, "", 89, StarFile("0f8fad5b-d9cb-469f-a165-70867728950e", "Глава 2.pdf", "application/pdf", 240_000.0)), said("3", User("guest-p1", "Соня"), "Хорошо, спасибо!", 80),
        ), complete = true)), NoChat)
    }
    private fun line(id: String, color: String, who: String, vararg at: Pair<Int, Int>) = BoardItem(id, BoardItem.STROKE, color, 1, at.map { (x, y) -> BoardPoint(x.toDouble(), y.toDouble()) }, updatedBy = who)
    private val slate = listOf(
        line("l1", "white", "t", 120 to 200, 180 to 120, 240 to 200), line("l2", "white", "t", 145 to 168, 215 to 168), line("l3", "green", "guest-p1", *Array(60) { (320 + it * 8) to (300 + (80 * kotlin.math.sin(it / 6.0)).toInt()) }),
        BoardItem("n1", BoardItem.NOTE, "amber", 2, x = 860.0, y = 60.0, text = "Present Perfect: have или has и третья форма глагола"), BoardItem("n2", BoardItem.CARD, "pink", 3, x = 860.0, y = 260.0, text = "Домашнее задание: упражнения 4 и 5"),
    )
    private class Hand : BoardActs {
        val put = mutableListOf<BoardItem>(); val removed = mutableListOf<String>(); val written = mutableListOf<BoardItem>()
        override fun back() {}
        override fun put(item: BoardItem) { put += item }
        override fun remove(item: BoardItem) { removed += item.id }
        override fun undo() {}
        override fun write(item: BoardItem) { written += item }
        override fun mute(on: Boolean) {}
    }
    private fun board(editable: Boolean = true, error: String? = null) = BoardView(Board(slate, editable = editable, loaded = true, error = error), "guest-p1", true)
    @Test fun visitBoard() = shot("visit-board") { BoardScreen(board(), Hand()) }
    @Test fun visitBoardClosed() = shot("visit-board-closed", false) { BoardScreen(board(editable = false).copy(speaks = null), Hand()) }
    @Test @Config(qualifiers = "+w640dp-h360dp-land") fun visitBoardWide() = shot("visit-board-wide") { BoardScreen(board(), Hand()) }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun visitBoardSmall() = shot("visit-board-small", false) { BoardScreen(board(error = "На доске уже 300 объектов — удалите ненужные"), Hand()) }
    @Test fun visitBoardNote() = shot("visit-board-note") { NoteBody(slate[3], false, false, null, {}) {} }
    @Test fun visitBoardDraws() {
        val hand = Hand()
        shot("visit-board-draws") { BoardScreen(board(), hand) }
        val slate = compose.onNodeWithTag("slate")
        // Место на доске → место на экране: доска вписана по ширине и стоит посередине.
        fun androidx.compose.ui.test.TouchInjectionScope.at(x: Int, y: Int) = center + androidx.compose.ui.geometry.Offset((x - 600f), (y - 350f)) * (width / 1200f)
        slate.performTouchInput { down(at(400, 500)); moveTo(at(500, 520)); moveTo(at(700, 600)); up() }
        slate.performTouchInput { down(at(900, 600)); up() }
        val (long, dot) = hand.put
        assertEquals(listOf("stroke", "green", "guest-p1", 0), listOf(long.kind, long.color, long.updatedBy, long.revision))
        assertEquals(400.0, long.points.first().x, 3.0); assertEquals(600.0, long.points.last().y, 3.0)
        assertEquals(2, dot.points.size)
        // Двумя пальцами приближаем, а не рисуем.
        slate.performTouchInput { down(0, at(500, 350)); down(1, at(700, 350)); repeat(5) { moveBy(0, androidx.compose.ui.geometry.Offset(-20f, 0f)); moveBy(1, androidx.compose.ui.geometry.Offset(20f, 0f)) }; up(0); up(1) }
        assertEquals(2, hand.put.size)
        // Приблизили вокруг точки между пальцами: та же длина на экране теперь короче на доске.
        slate.performTouchInput { down(at(600, 350)); moveTo(at(700, 350)); moveTo(at(800, 350)); up() }
        hand.put.last().points.let { assertEquals(600.0, it.first().x, 3.0); assert(it.last().x in 660.0..740.0) { "${it.last()}" } }
        compose.onRoot().captureRoboImage("build/screens/visit-board-zoomed.png")
    }
    @Test fun visitBoardMoves() {
        val hand = Hand()
        shot("visit-board-moves") { BoardScreen(board(), hand) }
        val slate = compose.onNodeWithTag("slate")
        fun androidx.compose.ui.test.TouchInjectionScope.at(x: Int, y: Int) = center + androidx.compose.ui.geometry.Offset((x - 600f), (y - 350f)) * (width / 1200f)
        compose.onNodeWithContentDescription("Двигать").performClick()
        slate.performTouchInput { down(at(900, 100)); moveTo(at(700, 100)); moveTo(at(500, 300)); up() }
        assertEquals("n1", hand.put.single().id)
        assertEquals(460.0, hand.put.single().x, 3.0); assertEquals(260.0, hand.put.single().y, 3.0)
        slate.performTouchInput { down(at(900, 300)); up() }
        assertEquals("n2", hand.written.single().id)
        compose.onNodeWithContentDescription("Ластик").performClick()
        slate.performTouchInput { down(at(180, 160)); up() }
        slate.performTouchInput { down(at(600, 650)); up() }
        assertEquals(listOf("l2"), hand.removed)
        compose.onNodeWithContentDescription("Добавить заметку").performClick()
        assertEquals(0, hand.written.last().revision)
    }
    @Test fun starPickerTeachers() = shot("star-picker-teachers") {
        StarPicker(listOf(StarInfo("s1", office.name, "work")), "s1", emptyMap(), listOf(SavedVisit("abc", "g1", teacher.starName, teacher.teacher)), {}, {}, {}) {}
    }
    @Test fun newStarGuide() = shot("new-star-guide") { NewStarScreen("Уроки", StarKind.Guide, limits(true).copy(guide = false), false, null, {}, {}, {}, {}) }
    private fun limits(work: Boolean) = StarLimits(2, 1, work, 50)
    @Test fun newStar() = shot("new-star") { NewStarScreen("Отдел продаж", StarKind.Work, limits(true), false, null, {}, {}, {}, {}) }
    @Test fun newStarLocked() = shot("new-star-locked", false) { NewStarScreen("Отдел продаж", StarKind.Work, limits(false), false, null, {}, {}, {}, {}) }
    @Test fun newStarFull() = shot("new-star-full") { NewStarScreen("", null, StarLimits(2, 2, true, 50), false, null, {}, {}, {}, {}) }
    @Test fun joinStar() = shot("join-star") { JoinStarScreen("https://quazar-msg.ru/invite/abc", InvitePreview("abc", "s1", office.name, members = 3), true, false, null, {}, {}, {}) }
    @Test fun invites() = shot("invites", false) {
        InviteScreen(own, listOf(StarInvite("Zx81kQpLw0aT", me.id, java.time.OffsetDateTime.now().plusDays(1).withHour(9).withMinute(0).toString(), 10, 3), StarInvite("aB3", me.id)), me.id, false, null, {}, { _, _ -> }, {}, {})
    }
    private val task = StarTask("k1", "Подготовить презентацию к выпуску", StarTask.WORKING, "s1", "t1", vera.id, me.id, "2027-01-15", 20, 465)
    private val spent = listOf(TaskTime("e3", 90, "Добавил слайды про календарь", me.id, ago(12)), TaskTime("e2", 135, "Собрал макет и согласовал с командой", boris.id, ago(60 * 26)), TaskTime("e1", 240, "Требования", vera.id, ago(60 * 30)))
    @Test fun tasks() = shot("tasks") { TasksScreen(office, listOf(task, StarTask("k2", "Проверить сборку", assigneeId = boris.id, estimateHours = 16), StarTask("k3", "Разобрать обращения", StarTask.DONE, spentMinutes = 45)), false, true, false, null, {}, {}, {}, {}, {}) }
    @Test fun tasksEmpty() = shot("tasks-empty", false) { TasksScreen(office, emptyList(), true, false, false, null, {}, {}, {}, {}, {}) }
    @Test fun task() = shot("task") { TaskScreen(own, task, spent, me.id, false, null, NoTask) }
    @Test fun taskOver() = shot("task-over", false) { TaskScreen(office, task.copy(assigneeId = boris.id, estimateHours = 4), spent, me.id, false, "Нет связи с сервером", NoTask) }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun taskSmall() = shot("task-small") { TaskScreen(office, task, spent, me.id, false, null, NoTask) }
    private val form = TaskForm("Подготовить презентацию к выпуску", boris.id, "2027-01-15", "2", "4")
    @Test fun taskNew() = shot("task-new") { TaskFormScreen(own, true, TaskForm(), false, null, {}, {}, {}) }
    @Test fun taskEdit() = shot("task-edit", false) { TaskFormScreen(own, false, form, false, "Нет связи с сервером", {}, {}, {}) }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun taskFormSmall() = shot("task-form-small") { TaskFormScreen(own, true, form.copy(channel = "t2"), false, null, {}, {}, {}) }
    private object NoTask : TaskActs {
        override fun back() {}
        override fun edit() {}
        override fun status(value: String) {}
        override fun estimate(hours: Int?) {}
        override fun log(minutes: Int, comment: String, done: () -> Unit) {}
        override fun delete(entry: TaskTime) {}
    }
    private val wise = own.copy(stargazer = true)
    private val told = StargazerExchange("q1", "Что решили на последней встрече?", StargazerAnswer(
        "Команда **переходит на новый календарь** с понедельника [1].\n\n- Вера готовит презентацию\n- Борис проверяет сборку",
        listOf(StargazerSource(1, "transcript", "Переговорная", "r1", "m1", date = ago(60 * 26)), StargazerSource(2, "recap", "Переговорная", "r1", date = ago(60 * 26))),
        listOf(StargazerCard("meeting", title = "Планёрка", room = "Переговорная", channelId = "r1", messageId = "m1", startedAt = "2026-12-23T07:00:00Z", minutes = 75, participants = listOf("Вера Орлова", "Борис"),
            recap = StargazerCard.Recap("Переходим с понедельника", listOf(StargazerCard.Action("Подготовить презентацию", "Вера Орлова", "2026-12-30"))), others = listOf("Планёрка отдела"))),
    ))
    private val listed = StargazerExchange("q2", "Кто вчера заходил и какие записи появились?", StargazerAnswer("Заходили двое, запись одна.", cards = listOf(
        StargazerCard("visits", "2026-12-23", "2026-12-23", room = "Все комнаты", people = listOf(StargazerCard.Visit("Вера Орлова", 2, 45, "2026-12-23T07:00:00Z", now = true, rooms = listOf("Переговорная", "Кухня")))),
        StargazerCard("recordings", "2026-12-17", "2026-12-23", items = listOf(StargazerCard.Item("Планёрка", "Переговорная", "r1", "m1", "2026-12-23T07:00:00Z", 75, listOf("a", "b")))),
        StargazerCard("members", count = 1, total = 3, items = listOf(StargazerCard.Item(name = "Борис", joinedAt = "2026-12-20T07:00:00Z"))),
        StargazerCard("notice", text = "История посещений комнат видна только владельцу и админам Звезды."),
    )))
    private object NoStargazer : StargazerActs {
        override fun back() {}
        override fun type(value: String) {}
        override fun ask(question: String) {}
        override fun rewrite(id: String, how: Rewrite) {}
        override fun clear() {}
        override fun open(channelId: String, messageId: String, threadId: String?) {}
    }
    @Test fun stargazer() = shot("stargazer") { StargazerScreen(StargazerState(wise, listOf(told)), NoStargazer) }
    @Test fun stargazerCards() = shot("stargazer-cards", false) { StargazerScreen(StargazerState(wise, listOf(listed)), NoStargazer) }
    @Test fun stargazerWaiting() = shot("stargazer-waiting") { StargazerScreen(StargazerState(wise, emptyList(), asked = "Кто присоединился за неделю?", busy = true), NoStargazer) }
    @Test fun stargazerFailed() = shot("stargazer-failed") { StargazerScreen(StargazerState(wise, emptyList(), "Кто присоединился?", error = "Провайдер Звездочёта временно недоступен"), NoStargazer) }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun stargazerSmall() = shot("stargazer-small") { StargazerScreen(StargazerState(wise.copy(myRole = "member"), emptyList()), NoStargazer) }
    @Test fun starsStargazer() = shot("stars-stargazer") { StarsScreen(sky().copy(star = wise, folded = setOf("s1/chats")), NoStars) }
    /** Посещения Комнат видят только владелец и админы: остальным такой вопрос не предлагаем. */
    @Test fun stargazerExamplesByRole() {
        var role by mutableStateOf("owner")
        compose.setContent { QuazarTheme(true) { StargazerScreen(StargazerState(wise.copy(myRole = role), emptyList()), NoStargazer) } }
        compose.onNodeWithText("Кто вчера посещал", substring = true).assertExists()
        role = "moderator"
        compose.waitForIdle()
        compose.onNodeWithText("Кто вчера посещал", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Что обсуждали", substring = true).assertExists()
    }
    @Test fun newRoom() = shot("new-room") { NewPlaceScreen(own, true, NewPlace("Лаборатория", byInvite = true, floor = "f2"), false, "Нет связи с сервером", {}, {}, {}) }
    @Test fun newSatellite() = shot("new-satellite", false) { NewPlaceScreen(own, false, NewPlace("новости", true), false, null, {}, {}, {}) }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun newRoomSmall() = shot("new-room-small") { NewPlaceScreen(own, true, NewPlace("Лаборатория"), false, null, {}, {}, {}) }
    @Test fun starsGaming() = shot("stars-gaming") { StarsScreen(sky().copy(star = office.copy(kind = "gaming", floors = emptyList())), NoStars) }
    @Test fun room() = shot("room") { RoomBody(office, office.rooms.first(), 3, Way.Open, {}) {} }
    @Test fun roomQuiet() = shot("room-quiet") {
        val people = listOf(Occupant(boris.id, hand = true), Occupant(vera.id, micOff = true, hand = true), Occupant("g", guestName = "Олег", micOff = true, soundOff = true), Occupant("u-i", "Игорь Петров", silenced = true))
        RoomBody(office.copy(voice = mapOf("r1" to people)), office.rooms.first(), 3, Way.Open, {}) {}
    }
    @Test fun roomClosed() = shot("room-closed", false) { RoomBody(office, office.rooms.first { it.access == "invite" }, 0, Way.Knock, {}) {} }

    private fun at(days: Long, hour: Int) = java.time.OffsetDateTime.now().plusDays(days).withHour(hour).withMinute(0).withSecond(0).withNano(0).toString()
    private val meetings = listOf(
        Booking("b1", "r1", "Планёрка", at(1, 10), at(1, 11), me.id, listOf(vera.id), remind = listOf(1440, 60, 0)),
        Booking("b2", "r1", "Ретро спринта с очень длинным названием встречи", at(2, 15), at(2, 16), vera.id),
    )
    @Test fun roomBooked() = shot("room-booked") { RoomBody(office, office.rooms.first(), 0, Way.Open, {}, BookingsView(meetings, me.id, false) {}, {}) {} }

    /** Среда, 23 декабря 2026 года, 13:19 по Москве. */
    private val noon = kotlin.time.Instant.parse("2026-12-23T13:19:00+03:00")
    private val wednesday = RoomDays.day(noon)
    private fun meet(id: String, title: String, day: Int, from: String, to: String, author: User, vararg guests: User, series: String? = null) =
        Booking(id, "r1", title, "2026-12-${day}T$from:00+03:00", "2026-12-${day}T$to:00+03:00", author.id, guests.map { it.id }, series, record = true)
    private val diary = listOf(
        meet("c1", "Планёрка", 21, "10:00", "11:00", me, series = "s"), meet("c2", "Собеседование", 21, "14:00", "15:30", vera),
        meet("c3", "Разбор ошибок", 22, "09:30", "10:30", boris), meet("c4", "Обучение новичков", 22, "16:00", "18:00", vera),
        meet("c5", "Планёрка", 23, "10:00", "11:00", me, series = "s"), meet("c6", "Релиз 4.1", 23, "13:00", "14:00", boris),
        meet("c7", "Дизайн-ревью нового календаря бронирования", 23, "15:00", "16:30", vera, me, boris), meet("c8", "Созвон", 23, "18:00", "18:30", boris), meet("c9", "Созвон с Владивостоком", 23, "21:00", "22:00", vera),
        meet("d1", "Бюджет", 24, "09:00", "10:00", boris), meet("d2", "Итоги недели", 25, "15:00", "17:00", me),
    )
    private fun calendar(mode: CalendarMode, day: Long = wednesday, list: List<Booking>? = diary, error: String? = null) =
        CalendarView(office, office.rooms.first(), me.id, day, mode, noon, list, setOf("r1"), error)
    private object NoCalendar : CalendarActs {
        override fun back() {}
        override fun room(id: String) {}
        override fun day(day: Long) {}
        override fun mode(mode: CalendarMode) {}
        override fun show(booking: Booking) {}
        override fun book(day: Long, span: Span?) {}
    }
    @Test fun calendarWeek() = shot("calendar-week") { CalendarScreen(calendar(CalendarMode.Week), NoCalendar) }
    @Test fun calendarWeekLight() = shot("calendar-week-light", false) { CalendarScreen(calendar(CalendarMode.Week), NoCalendar) }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun calendarWeekSmall() = shot("calendar-week-small") { CalendarScreen(calendar(CalendarMode.Week), NoCalendar) }
    @Test fun calendarDay() = shot("calendar-day") { CalendarScreen(calendar(CalendarMode.Day), NoCalendar) }
    @Test fun calendarDayLight() = shot("calendar-day-light", false) { CalendarScreen(calendar(CalendarMode.Day, wednesday + 1), NoCalendar) }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun calendarDaySmall() = shot("calendar-day-small") { CalendarScreen(calendar(CalendarMode.Day), NoCalendar) }
    @Test fun calendarMonth() = shot("calendar-month") { CalendarScreen(calendar(CalendarMode.Month), NoCalendar) }
    @Test fun calendarFailed() = shot("calendar-failed", false) { CalendarScreen(calendar(CalendarMode.Month, wednesday + 30, null, "Нет связи с сервером"), NoCalendar) }
    @Test fun booking() = shot("booking") { BookingBody(calendar(CalendarMode.Week), diary.first { it.id == "c5" }.copy(startsAt = "2026-12-23T15:00:00+03:00", endsAt = "2026-12-23T16:00:00+03:00", attendees = listOf(vera.id, boris.id)), {}, {}) {} }
    @Test fun bookingForm() = shot("booking-form") { BookingFormBody(calendar(CalendarMode.Week), BookingForm(title = "Кофе с Орбитой", day = wednesday, from = 990, length = 60, attendees = listOf(vera.id)), false, null, {}) {} }
    @Test fun bookingFormClash() = shot("booking-form-clash", false) { BookingFormBody(calendar(CalendarMode.Week), BookingForm.of(diary.last()).copy(day = wednesday, from = 930), false, "Нет связи с сервером", {}) {} }
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun bookingFormSmall() = shot("booking-form-small") { BookingFormBody(calendar(CalendarMode.Week), BookingForm.of(diary.first()), false, null, {}) {} }
    @Test fun bookingCancel() = shot("booking-cancel") { CancelBody(diary.first(), SeriesScope.Following, false, null, {}) {} }
    /** Нажали на свободное — час с этого места; на чужую встречу — её карточка. */
    @Test fun calendarTaps() {
        var asked: Span? = null
        var opened: Booking? = null
        compose.setContent { QuazarTheme(true) { CalendarScreen(calendar(CalendarMode.Week, wednesday + 1), object : CalendarActs by NoCalendar {
            override fun show(booking: Booking) { opened = booking }
            override fun book(day: Long, span: Span?) { asked = span }
        }) } }
        compose.onNodeWithText("Бюджет").performClick()
        assertEquals("d1", opened?.id)
        // Касание в тестах отсчитывают от видимой части, а сетка пролистана к утру.
        val grid = compose.onNodeWithTag("grid").fetchSemanticsNode()
        val y = grid.positionInRoot.y + grid.size.height * 11.1f / 24 - grid.boundsInRoot.top
        compose.onNodeWithTag("grid").performTouchInput { click(androidx.compose.ui.geometry.Offset(centerX, y)) }
        assertEquals(Span(11 * 60, 12 * 60), asked)
    }
    @Test fun bookingFormTime() {
        val view = calendar(CalendarMode.Week)
        assertEquals(840 to 60, BookingForm.new(view, wednesday, null).let { it.from to it.length })
        assertEquals(wednesday, BookingForm.new(view, wednesday - 2, null).day)
        assertEquals(diary[1].starts to diary[1].ends, BookingForm.of(diary[1]).let { it.starts to it.ends })
    }
    @Test fun remind() = shot("remind") { RemindBody("Планёрка", at(1, 10), listOf(1440, 90, 0), Reminders.BOOKING, SeriesScope.One, false, null, {}, {}, {}) }
    @Test fun remindLight() = shot("remind-light", false) { RemindBody("Ретро", at(0, 23), null, Reminders.GATHERING, null, false, "Нет связи с сервером", {}, {}, {}) }
    private fun gathering(author: User, status: String = "open", remind: List<Int>? = null) =
        Gathering("g", "Ретро спринта", 5, at(1, 19), status, listOf(vera.id, boris.id), author.id, remind = remind)
    @Test fun gatherings() = shot("gatherings") { ChatScreen(satelliteState(office, office.satellites.first { it.id == "t1" }, StarFeed(listOf(
        said("1", vera, "", 30, "lfg").copy(lfg = gathering(vera, "started")),
        said("2", vera, "", 20, "lfg").copy(lfg = gathering(vera)),
        said("3", me, "", 10, "lfg").copy(lfg = gathering(me, remind = listOf(60, 0)).let { it.copy(members = it.members + me.id) }),
    ), complete = true), me), NoChat) }

    private object NoRoom : RoomActs {
        override fun mute(on: Boolean) {}
        override fun camera(on: Boolean) {}
        override fun flip() {}
        override fun deaf(on: Boolean) {}
        override fun hand(up: Boolean) {}
        override fun speaker(on: Boolean) {}
        override fun chat() {}
        override fun calendar() {}
        override fun callIn() {}
        override fun watch() {}
        override fun board() {}
        override fun person(userId: String) {}
        override fun leave() {}
        override fun minimize() {}
    }
    /** Вместо видео — закат. */
    @Composable private fun Picturesque(picture: Picture, fit: Fit, modifier: Modifier) = Box(modifier, Alignment.Center) {
        val sunset = Brush.linearGradient(if (picture.screen) listOf(Color(0xFFEFEFF7), Color(0xFFB9C4E8)) else listOf(Color(0xFFE08A5B), Color(0xFF3B2A6B)))
        Box((if (fit == Fit.Whole) Modifier.aspectRatio(16f / 9) else Modifier.fillMaxSize()).background(sunset))
    }

    /** В Переговорной столько людей; говорит Борис, у Веры выключены микрофон и звук. */
    private fun voices(people: Int, loud: Map<String, Float> = mapOf(boris.id to 0.6f), pictures: Set<Picture> = emptySet(), hands: Set<String> = emptySet(), watching: Watching? = null, change: Stay.() -> Stay = { this }): @Composable () -> Unit = {
        val names = listOf("Игорь Петров", "Ольга Ким", "Константин Александровский", "Мария Соколова", "Павел Ежов", "Нина Белова", "Глеб Котов", "Анна Лис")
        val all = listOf(Occupant(boris.id), Occupant(vera.id, silenced = true, soundOff = true)) + List(16) { Occupant("p$it", names[it % names.size]) }
        val star = office.copy(voice = mapOf("r1" to (all.take(people - 1) + Occupant(me.id)).map { it.copy(hand = it.userId in hands) }))
        RoomScreen(RoomView(Stay("s1", "r1", "Переговорная", phase = StayPhase.Inside).change(), star, me, setOf(boris.id) + List(16) { "p$it" }, unread = 2, pictures = pictures, watching = watching), MutableStateFlow(loud), NoRoom, film = ::Picturesque)
    }
    @Test fun roomVoices() = shot("room-voices", content = voices(4))
    @Test fun roomWatch() = shot("room-watch", content = voices(4, watching = films))
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun roomWatchSmall() = shot("room-watch-small", content = voices(4, watching = films.copy(video = films.video!!.copy(playing = true))))
    @Test @Config(qualifiers = "+w800dp-h360dp-land") fun roomWatchWide() = shot("room-watch-wide", content = voices(5, watching = films))
    @Test fun roomHands() = shot("room-hands", content = voices(4, hands = setOf(vera.id, me.id)) { copy(hand = true) })
    @Test fun roomHandsCameras() = shot("room-hands-cameras", content = voices(4, pictures = setOf(Picture(me.id), Picture(boris.id)), hands = setOf(vera.id, boris.id)) { copy(camera = true) })
    @Test fun roomAlone() = shot("room-alone", content = voices(1) { copy(phase = StayPhase.Entering) })
    @Test fun roomSix() = shot("room-six", content = voices(6, mapOf(me.id to 0.5f)))
    @Test fun roomCrowd() = shot("room-crowd", content = voices(14) { copy(muted = true, silenced = true) })
    private val mine = Picture(me.id)
    @Test fun roomCameras() = shot("room-cameras", content = voices(4, pictures = setOf(mine, Picture(boris.id))) { copy(camera = true) })
    @Test fun roomPair() = shot("room-pair", content = voices(2, pictures = setOf(mine, Picture(boris.id))) { copy(camera = true) })
    @Test fun roomCamerasMany() = shot("room-cameras-many", content = voices(9, pictures = List(5) { Picture("p$it") }.toSet()))
    private fun film(id: String, name: String, provider: String?, length: Double?) = WatchItem(id, name, duration = length, addedBy = me.id, link = provider?.let { WatchLink(it, "x", "https://example.com") })
    private val films = Watching("s1", "r1", 3, kotlin.time.Instant.parse("2026-12-27T10:00:00Z"),
        WatchState(3, boris.id, "v1", false, 754.0, 2710.0, kotlin.time.Instant.parse("2026-12-27T10:00:00Z"), true),
        listOf(film("v1", "Как устроен квазар: лекция для тех, кто пропустил первую", "youtube", 2710.0), film("v2", "Планёрка по продажам, запись", "rutube", 3605.0),
            film("v3", "Обучение: новая касса", "vk", null), film("v4", "ролик-с-дачи.mp4", null, 45.0)))
    private object NoWatch : WatchActs {
        override fun play(on: Boolean) {}
        override fun seek(position: Double) {}
        override fun next() {}
        override fun select(item: WatchItem) {}
        override fun share(on: Boolean) {}
        override fun draft(text: String) {}
        override fun add() {}
        override fun remove(item: WatchItem) {}
        override fun volume(level: Float) {}
        override fun mute(on: Boolean) {}
        override fun back() {}
    }
    private fun watch(watching: Watching? = films, change: WatchView.() -> WatchView = { this }): @Composable () -> Unit = {
        WatchScreen(WatchView(watching, me.id, can = true, leads = true, leader = "Борис", speaks = true).change(), NoWatch) { _, modifier -> Box(modifier.background(Brush.linearGradient(listOf(Color(0xFFE08A5B), Color(0xFF3B2A6B))))) }
    }
    @Test fun watchTogether() = shot("watch", content = watch())
    @Test fun watchTogetherEmpty() = shot("watch-empty", content = watch(films.copy(video = null, videos = emptyList())) { copy(draft = "https://rutube.ru/video/…") })
    @Test fun watchTogetherViewer() = shot("watch-viewer", content = watch(films.copy(video = films.video!!.copy(shared = false))) { copy(can = false, leads = false, speaks = false, news = SiteNews("status", silent = true)) })
    @Test @Config(qualifiers = "+w800dp-h360dp-land") fun watchTogetherWide() = shot("watch-wide", content = watch())
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun watchTogetherSmall() = shot("watch-small", content = watch())
    @Test fun watchTogetherPresses() {
        val done = mutableListOf<String>()
        compose.setContent { QuazarTheme(true) { WatchScreen(WatchView(films, me.id, can = true, leads = true, leader = null, speaks = true), object : WatchActs by NoWatch {
            override fun play(on: Boolean) { done += "play $on" }
            override fun next() { done += "next" }
            override fun select(item: WatchItem) { done += "select ${item.id}" }
            override fun remove(item: WatchItem) { done += "remove ${item.id}" }
            override fun share(on: Boolean) { done += "share $on" }
        }) { _, modifier -> Box(modifier) } } }
        compose.onNodeWithContentDescription("Смотреть вместе").performClick()
        compose.onNodeWithContentDescription("Следующий ролик").performClick()
        compose.onNodeWithText("Управлять могут все").performClick()
        compose.onNodeWithTag("queue").performScrollToNode(hasText("Обучение: новая касса"))
        compose.onNodeWithContentDescription("Убрать из очереди: Планёрка по продажам, запись").performClick()
        compose.onNodeWithText("Обучение: новая касса").performClick()
        assertEquals(listOf("play true", "next", "share false", "remove v2", "select v3"), done)
    }
    /** Обе стороны разговора со страницей плеера — web/src/watch/protocol.ts. */
    @Test fun sitePage() {
        assertEquals("/watch.html#rutube/abc%3Akey", SitePage.url(WatchLink("rutube", "abc:key", "")).removePrefix(BuildConfig.SERVER))
        val order = Json.parseToJsonElement(SitePage.order(films, true, 0f, kotlin.time.Instant.parse("2026-12-27T10:00:05Z").toEpochMilliseconds())).jsonObject
        assertEquals("watch", order.getValue("quazar").jsonPrimitive.content)
        assertEquals("true", order.getValue("muted").jsonPrimitive.content)
        assertEquals("754.0", order.getValue("target").jsonObject.getValue("position").jsonPrimitive.content)
        assertEquals(SiteNews("user", action = "seek", position = 12.0), SiteNews.read("""{"quazar":"watch","type":"user","action":"seek","position":12}"""))
        assertEquals(SiteNews("status", ready = true, title = "Кино"), SiteNews.read("""{"quazar":"watch","type":"status","ready":true,"title":"Кино","duration":null,"tap":false,"silent":false,"error":null}"""))
        assertNull(SiteNews.read("не то"))
    }
    @Test fun roomScreen() = shot("room-screen", content = voices(5, pictures = setOf(Picture(boris.id, screen = true), Picture(vera.id))))
    @Test @Config(qualifiers = "+w800dp-h360dp-land") fun roomScreenWide() = shot("room-screen-wide", content = voices(5, pictures = setOf(Picture(boris.id, screen = true))))
    @Test fun roomDeaf() = shot("room-deaf", content = voices(3) { copy(deaf = true, phase = StayPhase.Lost) })
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun roomVoicesSmall() = shot("room-voices-small", content = voices(4) { copy(muted = true, trouble = "Микрофон не разрешён, вы только слушаете") })

    private object NoPerson : PersonActs {
        override fun volume(level: Float) {}
        override fun silence(on: Boolean) {}
        override fun unfilm(on: Boolean) {}
        override fun stopScreen() {}
        override fun crown() {}
        override fun expel() {}
    }
    /** Борис в Дирекции, а мы там главные; member — без права модерировать. */
    private fun person(moderator: Boolean, volume: Float, who: Occupant = Occupant(boris.id, camera = true)): @Composable () -> Unit = {
        val star = office.copy(myRole = if (moderator) "owner" else "member", permissions = if (moderator) listOf("voice_moderate") else emptyList(), voice = mapOf("r3" to listOf(who, Occupant(me.id, host = moderator))))
        Box(Modifier.background(ru.quazarmsg.next.ui.colors.surface)) { PersonBody(star, star.rooms.first { it.access == "invite" }, who, me.id, volume, moderator, NoPerson) {} }
    }
    @Test fun roomPerson() = shot("room-person", content = person(false, 1f))
    @Test fun roomPersonModerated() = shot("room-person-moderated", content = person(true, 1.35f))
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun roomPersonSmall() = shot("room-person-small", content = person(true, 0f, Occupant(boris.id, silenced = true, unfilmed = true)))
    private fun callIn(query: String, star: Star = office): @Composable () -> Unit = {
        CallInScreen(star, star.rooms.first(), me.id, mapOf(vera.id to Presence(vera.id, true)), setOf(boris.id), query, {}, {}, {})
    }
    @Test fun roomCallIn() = shot("room-call-in", content = callIn("", office.copy(voice = emptyMap(), members = office.members + List(9) { StarMember(User("n$it", "gost$it", "Гость", "Номер $it")) })))
    @Test fun roomCallInNobody() = shot("room-call-in-nobody", content = callIn(""))

    private val doors = listOf(
        DoorNews.Open(OpenDoor("s1", "r1", "Переговорная", office.name, DoorKind.Invited, "Вера Седова", Clock.System.now())),
        DoorNews.Knocking(Visitor("k", "s1", "r1", boris.id, "Борис Громов", "Дирекция", false, Clock.System.now())),
    )
    @Composable private fun Doors(news: List<DoorNews>) = news.forEach { DoorCard(it, {}, {}, { _, _ -> }, {}) }
    private fun strips(dark: Boolean) = shot(if (dark) "room-strips" else "room-strips-light", dark) {
        Column {
            RoomCapsule(Stay("s1", "r1", "Переговорная", phase = StayPhase.Inside), {}, {})
            Doors(doors + DoorNews.Mine(MyKnock("k", "s1", "r1", "Дирекция")) + DoorNews.Open(OpenDoor("s1", "r1", "Дирекция", office.name, DoorKind.Free, until = Clock.System.now())))
        }
    }
    @Test fun roomStrips() = strips(true)
    @Test fun roomStripsLight() = strips(false)
    @Test fun chatsLiveRoom() = shot("chats-live") { ChatListScreen(list(), NoList, {}, {}) { LiveRoomCard(office, office.rooms.first(), {}) } }

    private fun said(id: String, from: User?, text: String, minutes: Long, kind: String = "text", bot: String? = null, reply: StarReply? = null, reactions: List<StarReaction> = emptyList()) =
        StarMessage(id, "s1", "t1", from, text, kind, botName = bot, createdAt = ago(minutes), replyTo = reply, reactions = reactions)
    private fun satellite(channel: String, star: Star = office) = satelliteState(star, star.satellites.first { it.id == channel }, StarFeed(listOf(
        said("1", vera, "Вера Седова теперь в Звезде", 60, "system"),
        said("2", vera, "Созвон сегодня в **15:00**, @alice и @bob", 50, reactions = listOf(StarReaction(boris.id, "👍"), StarReaction(me.id, "👍"))),
        said("3", boris, "Буду", 40, reply = StarReply("2", vera, "Созвон сегодня в 15:00")),
        said("4", null, "Сборка 512 прошла", 30, "bot", "Сборщик"),
        said("5", me, "Отлично, подключусь из дома", 5),
    ), complete = true), me)
    private fun ChatState.silent(on: Boolean) = copy(satellite = satellite!!.copy(silent = on))
    @Test fun satellite() = shot("satellite") { ChatScreen(satellite("t1").silent(true), NoChat) }
    private fun starSearching(query: String, search: StarSearch, deeper: Boolean = false) = satellite("t1").run {
        val words = Search.words(query)
        copy(search = ChatSearch(query, if (Search.ready(words)) Search.find(history.messages, words) else null, deeper, search))
    }
    @Test fun starSearch() = shot("star-search") {
        ChatScreen(starSearching("созвон", StarSearch(true, false, authors = mapOf("2" to "Вера Седова"), places = mapOf("2" to "общий, в ветке"))), NoChat)
    }
    @Test fun starSearchLight() = shot("star-search-light", false) { ChatScreen(starSearching("буду", StarSearch(), true), NoChat) }
    @Test fun starSearchFailed() = shot("star-search-failed") { ChatScreen(starSearching("палатка", StarSearch(complete = false, error = "Нет связи с сервером")), NoChat) }
    @Test fun notices() = shot("notices") { NoticeBody("общий", null, NoticeLevel.All, false, "Комнат", null, {}, {}) }
    @Test fun noticesLight() = shot("notices-light", false) {
        NoticeBody(office.name, NoticeRule(NoticeScope.Star, "s1", NoticeLevel.Mentions, java.time.OffsetDateTime.now().plusDays(1).withHour(9).withMinute(0).toString()), null, false, "Комнат", "Нет связи с сервером", {}, {})
    }
    @Test fun satelliteClosed() = shot("satellite-closed", false) { ChatScreen(satellite("t3"), NoChat) }
    @Test fun satelliteRules() = shot("satellite-rules") { ChatScreen(satellite("t1", office.copy(rules = "1. Уважаем друг друга\n2. Важное пишем в **объявления**", rulesAccepted = false)), NoChat) }
    private fun poll(multiple: Boolean, mine: List<Int>, closed: Boolean = false) = Poll(
        "p", "Когда созвонимся по запуску?", listOf(PollOption("Сегодня в 18:00", 1, listOf(vera.id)), PollOption("Завтра с утра", 3, listOf(boris.id, me.id, vera.id)), PollOption("Лучше письмом", 0)),
        multiple, closed = closed, totalVoters = 3, myVotes = mine, createdBy = me.id,
    )
    private fun busy(thread: Boolean = false) = satelliteState(office, office.satellites.first { it.id == "t1" }, StarFeed(if (thread) listOf(
        said("2", vera, "Кто дежурит на праздниках?", 50, reactions = listOf(StarReaction(boris.id, "👍"))),
        said("3", boris, "Могу второго и третьего", 40), said("4", me, "Тогда я первого", 30),
    ) else listOf(
        said("1", vera, "", 60, "file").copy(file = StarFile(photo.id, "Вид.jpg", "image/jpeg", 90_000.0), text = "Новый вид из окна"),
        said("2", vera, "Кто дежурит на праздниках?", 50, reactions = listOf(StarReaction(boris.id, "👍"))).copy(threadCount = 2, threadUnread = 1),
        said("3", boris, "", 40, "file").copy(file = StarFile(photo.id, "Смета.xlsx", "", 48_300.0)),
        said("4", me, "", 20, "poll").copy(poll = poll(false, listOf(1))),
        said("5", vera, "", 10, "poll").copy(poll = poll(true, emptyList())),
    ), complete = true, followed = true), me, thread)
    @Test fun satelliteBusy() = shot("satellite-busy") { WithPictures(source) { ChatScreen(busy(), NoChat) } }
    @Test fun satelliteBusyLight() = shot("satellite-busy-light", false) { WithPictures(source) { ChatScreen(busy().let { it.copy(history = it.history.copy(messages = it.history.messages.take(4))) }, NoChat) } }
    @Test fun satelliteThread() = shot("satellite-thread") { ChatScreen(busy(true), NoChat) }
    @Test fun pollForm() = shot("poll-form") { PollForm(NewPoll("Когда созвонимся?", listOf("Сегодня в 18:00", "Завтра с утра", ""), true, false, 60), false, {}, {}, {}) }

    private fun media() = chat().run {
        val wave = List(VoiceRef.BARS) { (it * 7 % 29 + 2).toDouble() }
        copy(outbox = emptyList(), history = History(listOf(
            message("1", boris, Payloads.encodeVoice(VoiceRef(photo.id, "k", "audio/webm", 14.0, wave = wave)), 11),
            message("2", me, Payloads.encodeVoice(VoiceRef(photo.id.replace('1', '2'), "k", "audio/mp4", 73.0, wave = wave)), 9),
            message("3", boris, Payloads.encodeFile(FileRef(photo.id, "k", "Смета на поездку, окончательный вариант.xlsx", "", 48_300.0)), 8),
            message("4", me, Payloads.encodeFile(FileRef(photo.id, "k", "Билеты.pdf", "", 2_400_000.0)), 7, Message.DELIVERED),
        ), complete = true))
    }
    private val playing = object : MediaSource by MediaSource.None { override val playback = MutableStateFlow<Playback?>(Playback(photo.id, 6.0, playing = true)) }
    @Test fun mediaDark() = shot("media") { WithPictures(source, playing) { ChatScreen(media().copy(recording = Recording(7.0, 0.5f)), NoChat) } }
    @Test fun mediaLight() = shot("media-light", false) { WithPictures(source, playing) { ChatScreen(media(), NoChat) } }
    private fun films() = chat().run {
        val film = FileRef(photo.id, "k", "Закат.mp4", "video/mp4", 8_400_000.0, VideoMeta(1280.0, 720.0, 42.0, photo))
        copy(outbox = emptyList(), history = History(listOf(
            message("1", boris, Payloads.encodeFile(film), 11),
            message("2", me, Payloads.encodeFile(film.copy(video = VideoMeta(720.0, 1280.0, 7.0, photo))), 9),
            message("3", boris, Payloads.encodeFile(film.copy(name = "Старое видео.mov", video = null)), 8),
            message("4", me, Payloads.encodeAlbum(List(3) { photo }, "Вот так там сейчас"), 7, Message.DELIVERED),
        ), complete = true))
    }
    @Test fun videos() = shot("videos") { ChatScreen(films(), NoChat) }
    @Test fun videosLight() = shot("videos-light", false) { ChatScreen(films().copy(preparing = true), NoChat) }
    private fun movie(state: MovieState): @Composable () -> Unit = { MoviePanel("Закат.mp4", state, {}, {}, {}, {}, {}) { Box(it.background(Color(0xFF5A3CA0))) } }
    @Test fun movie() = shot("movie", content = movie(MovieState(true, false, 12.0, 42.0, 1280, 720)))
    @Test fun movieFailed() = shot("movie-failed", content = movie(MovieState(error = Movie.UNSUPPORTED)))
    private fun rounds() = chat().run {
        val round = FileRef(photo.id, "k", "Кружок.mp4", "video/mp4", 2_000_000.0, VideoMeta(480.0, 480.0, 12.0, photo, true))
        copy(outbox = emptyList(), history = History(listOf(
            message("1", boris, Payloads.encodeFile(round), 11), message("2", boris, "Смотри, какой закат", 10),
            message("3", me, Payloads.encodeFile(round), 7, Message.DELIVERED, reactions = listOf(Reaction(boris.id, "🔥"))),
        ), complete = true))
    }
    @Test fun roundsDark() = shot("rounds") { ChatScreen(rounds(), NoChat) }
    @Test fun roundsLight() = shot("rounds-light", false) { ChatScreen(rounds(), NoChat) }
    private fun recorder(state: RoundState): @Composable () -> Unit = { RoundPanel(state, {}, {}, {}, {}) { Box(Modifier.fillMaxSize().background(Color(0xFF5A3CA0))) } }
    @Test fun roundReady() = shot("round-ready", content = recorder(RoundState(ready = true, canFlip = true)))
    @Test fun roundRecording() = shot("round-recording", content = recorder(RoundState(ready = true, recording = true, seconds = 21.0)))
    @Test @Config(qualifiers = "+w320dp-h480dp", fontScale = 1.5f) fun roundSmall() = shot("round-small", content = recorder(RoundState(error = "Камера не включилась. Возможно, она занята другим приложением")))
    /** Настоящие анимации набора, того же, что раздаёт сервер. */
    private val stickers = object : StickerSource {
        private val dir = File("../../backend/stickers/noto")
        private val all = Json.parseToJsonElement(File(dir, "manifest.json").readText()).jsonObject.getValue("stickers").jsonArray.map { it.jsonObject }
        private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content
        override val packs = MutableStateFlow(listOf(StickerPack("noto", "Noto Emoji", "Google", "CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/", all.map { StickerInfo(it.text("id"), it.text("emoji"), "/x") })))
        override suspend fun refresh(): String? = null
        override fun cached(sticker: Content.Sticker) = all.firstOrNull { it.text("id") == sticker.id }?.let { Stickers.parse(File(dir, it.text("file")).readBytes()) }
        override suspend fun load(sticker: Content.Sticker) = cached(sticker)
    }
    private fun stuck() = chat().run {
        copy(outbox = emptyList(), history = History(listOf(
            message("1", boris, "Ну что, едем?", 12),
            message("2", me, Payloads.encodeSticker("noto", "1f602"), 11, reactions = listOf(Reaction(boris.id, "🔥"))),
            message("3", boris, Payloads.encodeSticker("noto", "2764_fe0f_200d_1f525"), 10, reply = Reply("2", me.id, Payloads.encodeSticker("noto", "1f602"))),
            message("4", me, Payloads.encodeSticker("noto", "1f600x"), 9),
        ), complete = true))
    }
    @Test fun stickersDark() = shot("stickers") { WithPictures(source, stickers = stickers) { ChatScreen(stuck(), NoChat) } }
    @Test fun stickersLight() = shot("stickers-light", false) { WithPictures(source, stickers = stickers) { ChatScreen(stuck(), NoChat) } }
    @Test fun stickerPanel() = shot("sticker-panel") { WithPictures(source, stickers = stickers) { StickerPanel {} } }

    private fun searching(query: String, complete: Boolean = false) = chat().run {
        val words = Search.words(query)
        copy(outbox = emptyList(), history = history.copy(complete = complete), search = ChatSearch(query, if (Search.ready(words)) Search.find(history.messages, words) else null))
    }
    @Test fun chatSearch() = shot("chat-search") { ChatScreen(searching("термос"), NoChat) }
    @Test fun chatSearchLight() = shot("chat-search-light", false) { ChatScreen(searching("термос", true), NoChat) }
    @Test fun chatSearchNothing() = shot("chat-search-none") { ChatScreen(searching("палатка", true), NoChat) }
    @Test fun share() = shot("share") { ShareScreen(Shared("Маршрут на субботу https://example.com/route", emptyList()), list().chats, me.id, "", {}, {}, {}, {}) }

    /** Перешли к найденному: сообщение на экране, а лента под результатами для чтеца экрана не видна. */
    @Test fun jumpShowsTheMessage() {
        val many = chat().copy(outbox = emptyList(), history = History(List(80) { message("m$it", boris, "Сообщение номер $it", 200L - it) }, complete = true))
        var state by mutableStateOf(many.copy(search = ChatSearch("7", null)))
        compose.setContent { QuazarTheme(true) { ChatScreen(state, object : ChatActions by NoChat { override fun arrived() { state = state.copy(target = null) } }) } }
        compose.onNodeWithText("Сообщение номер 79").assertDoesNotExist()
        state = state.copy(search = null, target = "m7")
        // Robolectric меряет и рисует, только когда его просят: сам waitUntil этого не делает.
        compose.waitForIdle()
        compose.waitUntil(5_000) { state.target == null }
        compose.onNodeWithText("Сообщение номер 7").assertIsDisplayed()
        // Чужое новое ленту не дёргает, а своё видно, даже если сервер ответил раньше, чем лента доехала.
        fun arrives(m: Message) { state = state.copy(history = state.history.copy(messages = state.history.messages + m)); compose.waitForIdle() }
        arrives(message("other", boris, "Чужое новое", 1))
        compose.onNodeWithText("Сообщение номер 7").assertIsDisplayed()
        arrives(message("own", me, "Своё новое", 0))
        compose.onNodeWithText("Своё новое").assertIsDisplayed()
    }

    @Test fun picked() = shot("picked") {
        val file = PhotoFile(ScreensTest::class.java.getResourceAsStream("/photo.jpg")!!.readBytes(), "image/jpeg", 1200, 900)
        Box(Modifier.padding(24.dp)) { PickedBody(listOf(Outgoing.Photos(List(4) { file })), "Отпуск", {}) }
    }
    @Test fun menu() = shot("menu") {
        val data = chat().history.messages[4].let { BubbleData(it.id, it.payload, true, it.createdAt, it.copy(reactions = listOf(Reaction(me.id, "👍")))) }
        Box(Modifier.fillMaxWidth()) { MenuBody(data, chat().chat, me.id, {}, {}, {}, {}, {}, {}, {}, {}, {}) }
    }
    private object NoCall : CallActs {
        override fun accept(camera: Boolean) {}
        override fun hangUp() {}
        override fun reply(text: String) {}
        override fun mute(on: Boolean) {}
        override fun camera(on: Boolean) {}
        override fun flip() {}
        override fun speaker(on: Boolean) {}
        override fun chat() {}
        override fun again() {}
        override fun minimize() {}
    }
    private fun call(phase: CallPhase, voices: Voices = Voices(), speaker: Boolean = false, change: Call.() -> Call = { this }): @Composable () -> Unit = {
        CallScreen(CallView(Call("1", "c1", boris.id, phase, since = if (phase == CallPhase.Active) Clock.System.now() - 247.seconds else null).change(), boris.title, null, me, speaker), MutableStateFlow(voices), NoCall) { mine, _, modifier ->
            Box(modifier.background(Brush.verticalGradient(if (mine) listOf(Color(0xFF3B6E8F), Color(0xFF12303F)) else listOf(Color(0xFF8A5A44), Color(0xFF2A1B2E)))))
        }
    }
    @Test fun callIncoming() = shot("call-incoming", content = call(CallPhase.Incoming))
    @Test fun callOutgoing() = shot("call-outgoing", content = call(CallPhase.Outgoing) { copy(ringing = true) })
    @Test fun callTalk() = shot("call-talk", content = call(CallPhase.Active, Voices(peer = 0.6f), speaker = true))
    @Test fun callLost() = shot("call-lost", content = call(CallPhase.Active) { copy(muted = true, lost = Lost.Peer, lostUntil = Clock.System.now() + 7.seconds) })
    @Test fun callMyCamera() = shot("call-my-camera", content = call(CallPhase.Active, Voices(peer = 0.6f), speaker = true) { copy(camera = true) })
    @Test fun callVideo() = shot("call-video", content = call(CallPhase.Active, Voices(peer = 0.6f), speaker = true) { copy(camera = true, peerCamera = true) })
    @Test fun callScreenShare() = shot("call-screen", content = call(CallPhase.Active, speaker = true) { copy(peerScreen = true, cameraTrouble = "Камеру заняло другое приложение") })
    @Test fun callIncomingVideo() = shot("call-incoming-video", content = call(CallPhase.Incoming) { copy(video = true) })
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun callVideoSmall() = shot("call-video-small", content = call(CallPhase.Active) { copy(camera = true, peerCamera = true, lost = Lost.Me, lostUntil = Clock.System.now() + 7.seconds) })
    /** Касание убирает кнопки, ещё одно — возвращает. */
    @Test fun callVideoHidesButtons() {
        compose.setContent { QuazarTheme(true) { call(CallPhase.Active) { copy(peerCamera = true) }() } }
        val picture = compose.onNodeWithContentDescription("Видео собеседника")
        fun tap() { picture.performTouchInput { click(center) }; compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle() }
        compose.onNodeWithContentDescription("Завершить звонок").assertExists()
        tap()
        compose.onNodeWithContentDescription("Завершить звонок").assertDoesNotExist()
        tap()
        compose.onNodeWithContentDescription("Завершить звонок").assertExists()
    }
    @Test fun callEnded() = shot("call-ended", content = call(CallPhase.Ended) { copy(end = "Звонок завершён", talked = 860.seconds) })
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun callIncomingSmall() = shot("call-incoming-small", content = call(CallPhase.Incoming) { copy(video = true) })
    @Test @Config(qualifiers = "+w320dp-h568dp", fontScale = 1.5f) fun callTalkSmall() = shot("call-talk-small", content = call(CallPhase.Active, Voices(0.3f, 0.4f)) { copy(lost = Lost.Me, lostUntil = Clock.System.now() + 7.seconds) })
    @Test fun callCapsule() = shot("call-capsule") {
        Column { CallCapsule(boris.title, null, Call("1", "c1", boris.id, CallPhase.Active, since = Clock.System.now() - 247.seconds), {}, {}); Box(Modifier.weight(1f)) { ChatListScreen(list(), NoList, {}, {}) } }
    }

    private object NoCalls : CallsActs {
        override fun call(chat: Chat) {}
        override fun open(chat: Chat) {}
        override fun pick() {}
        override fun filter(missed: Boolean) {}
        override fun tab(tab: Tab) {}
    }
    private fun calls() = CallsState(me.id, listOf(
        CallRecord("1", "c1", me.id, boris.id, "audio", "ended", ago(12), 247), CallRecord("2", "c2", vera.id, me.id, "audio", "missed", ago(80)),
        CallRecord("3", "c1", me.id, boris.id, "audio", "missed", ago(60 * 25)), CallRecord("4", "c2", vera.id, me.id, "audio_video", "ended", ago(60 * 26), 3_720),
        CallRecord("5", "c2", me.id, vera.id, "audio", "busy", ago(60 * 27)), CallRecord("6", "gone", null, me.id, "audio", "rejected", ago(60 * 24 * 5)),
    ), list().chats, 3)
    @Test fun callsList() = shot("calls") { CallsScreen(calls(), NoCalls) }
    @Test fun callsLight() = shot("calls-light", false) { CallsScreen(calls().copy(missedOnly = true), NoCalls) }
    @Test fun callsEmpty() = shot("calls-empty") { CallsScreen(calls().copy(records = emptyList()), NoCalls) }

    @Test fun settings() = shot("settings", false) { Settings(ThemeChoice.Light) }
    @Test fun settingsDark() = shot("settings-dark") { Settings(ThemeChoice.Dark) }
    @Composable private fun Settings(theme: ThemeChoice) =
        SettingsScreen(me, theme, "4.0.0, сборка 1", 3, false, NoticeSetting("Проверить уведомления", "Включены. Текст сообщений расшифровывает сам телефон.") {}, false, {}, {}, {}, {}, {}, update = updateSetting(Update("4.2.0"), Lookup.Done, true) {})
    /** Телефон без сервисов Google: своя связь в фоне и что для неё разрешить. */
    @Test fun settingsBackground() = shot("settings-background", false) {
        SettingsScreen(me, ThemeChoice.Light, "4.4.0, сборка 1", 3, false, NoticeSetting("Проверить уведомления", "Без Google: Quazar сам держит связь с сервером.") {}, false, {}, {}, {}, {}, {},
            background = BackgroundSetting(true, {}, fixOf(true, unrestricted = true, startList = true, {}, {})))
    }
    @Test fun backgroundAsk() = shot("background-ask") { BackgroundDialog({}, {}) }
    @Test fun backgroundHints() {
        assertEquals(listOf(null, "Разрешить работу в фоне", "Открыть «Запуск приложений»", null), listOf(
            fixOf(false, false, true, {}, {}), fixOf(true, false, true, {}, {}), fixOf(true, true, true, {}, {}), fixOf(true, true, false, {}, {})).map { it?.button })
    }
    @Test fun settingsUpdate() = shot("settings-update") {
        Column { listOf(updateSetting(null, Lookup.None, true) {}, updateSetting(null, Lookup.Done, true) {}, updateSetting(null, Lookup.Failed, true) {}, updateSetting(Update("4.2.0"), Lookup.Done, false) {}, updateSetting(Update("4.2.0", 40), Lookup.Done, true) {}).forEach { Hint(it.button); Hint(it.hint) } }
    }

    /** Прокрученный экран: под часами текст гаснет, а не налезает на них. */
    private fun scrolled(name: String, dark: Boolean, distance: Float = 420f, content: @Composable () -> Unit) {
        lateinit var view: View
        compose.setContent {
            view = LocalView.current
            QuazarTheme(dark) { WithPictures(source) { Box(Modifier.fillMaxSize().background(colors.background)) {
                content()
                Text("11:41", Modifier.padding(start = 24.dp, top = 10.dp), fontSize = 14.sp)
            } } }
        }
        compose.runOnIdle {
            val bars = Insets.of(0, (36 * view.resources.displayMetrics.density).toInt(), 0, 0)
            ViewCompat.dispatchApplyWindowInsets(view, WindowInsetsCompat.Builder().setInsets(WindowInsetsCompat.Type.statusBars(), bars).build())
        }
        compose.onRoot().performTouchInput { swipe(center, center.copy(y = center.y - distance), 1000) }
        compose.onRoot().captureRoboImage("build/screens/$name.png")
    }
    @Test fun settingsScrolled() = scrolled("settings-scrolled", true) { Settings(ThemeChoice.Dark) }
    @Test fun settingsScrolledLight() = scrolled("settings-scrolled-light", false) { Settings(ThemeChoice.Light) }
    private fun manyChats() = list().run { copy(chats = (1..4).flatMap { n -> chats.map { it.copy(id = "${it.id}-$n") } }) }
    @Test fun chatsScrolled() = scrolled("chats-scrolled", true) { ChatListScreen(manyChats(), NoList, {}, {}) }
    @Test fun starsScrolled() = scrolled("stars-scrolled", true) { StarsScreen(sky(), NoStars) }
    @Test fun callsScrolled() = scrolled("calls-scrolled", false) { CallsScreen(calls().run { copy(records = (1..4).flatMap { n -> records.orEmpty().map { it.copy(id = "${it.id}-$n") } }) }, NoCalls) }

    @Test fun lockedMessageIsExplained() {
        compose.setContent { QuazarTheme(true) { ChatScreen(chat(), NoChat) } }
        compose.onNodeWithText("Сообщение пока не читается на этом телефоне").assertExists()
        compose.onNodeWithText("ENC2", substring = true).assertDoesNotExist()
    }
}
