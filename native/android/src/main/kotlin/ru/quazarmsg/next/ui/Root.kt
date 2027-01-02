package ru.quazarmsg.next.ui

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ru.quazarmsg.core.SiteLink
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.call.CallPhase
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.FileRef
import ru.quazarmsg.core.chat.ImageRef
import ru.quazarmsg.core.chat.KeyStatus
import ru.quazarmsg.core.chat.SessionState
import ru.quazarmsg.core.chat.VoiceRef
import ru.quazarmsg.core.star.StarMessage
import ru.quazarmsg.next.BuildConfig
import ru.quazarmsg.next.Invite
import ru.quazarmsg.next.Movie
import ru.quazarmsg.next.Place
import ru.quazarmsg.next.QuazarApp

@Composable
fun Root(app: QuazarApp) = Box(Modifier.fillMaxSize().background(colors.background)) {
    val session by app.messenger.session.collectAsStateWithLifecycle()
    when (val s = session) {
        SessionState.Loading -> {}
        is SessionState.SignedOut -> {
            // Ученику «Путеводной» аккаунт не нужен: без входа его ссылку открывает сайт.
            val context = LocalContext.current
            LaunchedEffect(Unit) { app.link.collect { if (it is SiteLink.Visit && app.openInBrowser(context, "${BuildConfig.SERVER}/visit/${it.code}")) app.link.value = null } }
            LoginRoute(app, viewModel { LoginModel(app.messenger, createSavedStateHandle()) }.login, s.notice)
        }
        is SessionState.SignedIn -> key(s.account) { Home(app, s.account) }
    }
}

/** Экраны — стопкой строк: переживает поворот и выгрузку приложения из памяти. */
private const val NEW = "new"
private const val SETTINGS = "settings"
private const val KEYS = "keys"
private const val PASSKEYS = "passkeys"
private const val CALLS = "calls"
private const val DIAL = "dial"
private const val STARS = "stars"
/** Комната, в которой мы сейчас. */
private const val ROOM = "room"
private const val CHAT = "chat/"
/** Дальше — собеседник. */
private const val SAFETY = "safety/"
/** Звезда и Спутник: satellite/<звезда>/<спутник>. */
private const val SATELLITES = "satellite/"
private const val NEW_STAR = "new-star"
/** join/ и код приглашения; без кода ссылку вставляют сами. */
private const val JOIN = "join/"
/** Дальше — Звезда. */
private const val INVITE = "invite/"
/** tasks/<звезда> и task/<звезда>/<задача>. */
private const val TASKS = "tasks/"
private const val TASK = "task/"
/** Дальше — Звезда. */
private const val STARGAZER = "stargazer/"
/** calendar/<звезда>/<Комната>. */
private const val CALENDAR = "calendar/"
/** new-task/<звезда> и edit-task/<звезда>/<задача>. */
private const val NEW_TASK = "new-task/"
private const val EDIT_TASK = "edit-task/"
/** new-pupil/<Звезда> и guide-room/<Звезда>/<Комната> — «Путеводная». */
private const val NEW_PUPIL = "new-pupil/"
private const val GUIDE_ROOM = "guide-room/"
/** visit/<код> и visit-chat/<код>/<Комната> — «Путеводная» ученика. */
private const val VISITS = "visit/"
private const val VISIT_CHAT = "visit-chat/"
private const val VISIT_BOARD = "visit-board/"
private const val NEW_ROOM = "new-room/"
private const val NEW_SATELLITE = "new-satellite/"

tailrec fun Context.findActivity(): Activity? = this as? Activity ?: (this as? ContextWrapper)?.baseContext?.findActivity()

private fun pictures(app: QuazarApp, account: Account) = object : PictureSource {
    override fun cachedAvatar(path: String) = app.pictures.cachedAvatar(path)
    override suspend fun avatar(path: String) = app.pictures.avatar(account, path)
    override fun cachedPhoto(ref: ImageRef, side: Int) = app.pictures.cachedPhoto(ref, side)
    override suspend fun photo(chatId: String, ref: ImageRef, side: Int) = app.pictures.photo(account, chatId, ref, side)
}

/** Аватарки для экрана звонка: он живёт отдельно от остальных. */
@Composable
fun WithAvatars(app: QuazarApp, account: Account, content: @Composable () -> Unit) = WithPictures(remember(account) { pictures(app, account) }, content = content)

@Composable
private fun Home(app: QuazarApp, account: Account) {
    var stack by rememberSaveable { mutableStateOf(listOf<String>()) }
    val saved = rememberSaveableStateHolder()
    val scope = rememberCoroutineScope()
    fun push(screen: String) { if (stack.lastOrNull() != screen) stack = stack + screen }
    fun pop() { stack.lastOrNull()?.let { saved.removeState(it) }; stack = stack.dropLast(1) }
    fun go(tab: Tab) { stack.forEach(saved::removeState); stack = when (tab) { Tab.Chats -> emptyList(); Tab.Stars -> listOf(STARS); Tab.Calls -> listOf(CALLS); Tab.Settings -> listOf(SETTINGS) } }
    val pictures = remember { pictures(app, account) }
    val dial = rememberDialer(app, account)
    val entrance = rememberEntrance(account) { push(ROOM) }
    val media = remember {
        object : MediaSource {
            override val busy get() = app.files.busy
            override val playback get() = app.voices.now
            override fun open(chatId: String, file: FileRef) = app.files.open(account, chatId, file)
            override fun save(chatId: String, file: FileRef, target: Uri) = app.files.save(account, chatId, file, target)
            override fun toggle(chatId: String, voice: VoiceRef) = app.voices.toggle(account, chatId, voice)
            override fun stop() = app.voices.stop()
        }
    }
    val stickers = remember {
        object : StickerSource {
            override val packs get() = account.stickers
            override suspend fun refresh(): String? = try { account.loadStickers(); null } catch (e: ApiException) { e.message }
            override fun cached(sticker: Content.Sticker) = app.stickers.cached(sticker)
            override suspend fun load(sticker: Content.Sticker) = app.stickers.load(account, sticker)
        }
    }
    val shared by app.shared.collectAsStateWithLifecycle()
    // Ключей на телефоне нет — один раз предлагаем открыть переписку сразу; дальше напоминает полоска.
    val keys by account.keys.collectAsStateWithLifecycle()
    var offered by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(keys) { if (keys is KeyStatus.NeedsKeys && !offered) { offered = true; if (stack.isEmpty()) push(KEYS) } }
    LaunchedEffect(Unit) { app.opens.collect { place ->
        stack = when (place) {
            is Place.Chat -> listOf(CHAT + place.id)
            is Place.Cabinet -> { account.stars.choose(place.starId); listOf(STARS) }
            is Place.Star -> {
                account.stars.choose(place.starId)
                val satellite = "$SATELLITES${place.starId}/${place.channelId}"
                listOfNotNull(STARS, satellite, place.root?.let { "$satellite/$it" })
            }
        }
    } }
    fun follow(link: SiteLink) = push(when (link) { is SiteLink.Invite -> JOIN + link.code; is SiteLink.Visit -> VISITS + link.code })
    LaunchedEffect(Unit) { app.link.collect { if (it != null) { app.link.value = null; follow(it) } } }
    LaunchedEffect(Unit) { app.roomAsked.collect { if (account.rooms.now.value != null) push(ROOM) } }
    RoomNews(account, entrance)
    AskForNotices(app, stack.isEmpty() && keys == KeyStatus.Ready)
    val context = LocalContext.current
    var crashed by remember { mutableStateOf(app.reports.fresh) }
    fun sendReport() { crashed = false; app.reports.share(context, app.messenger.session.value, app.updates?.note) }

    /** Найденное сообщение Звезды, к которому идём. */
    var goal by remember { mutableStateOf<StarMessage?>(null) }
    fun screenOf(m: StarMessage) = SATELLITES + listOfNotNull(m.starId, m.channelId, m.threadId).joinToString("/")

    BackHandler(stack.isNotEmpty()) { pop() }
    WithPictures(pictures, media, stickers) {
        shared?.takeIf { it.chatId == null }?.let { what ->
            fun give(chat: Chat) { app.shared.value = what.copy(chatId = chat.id); stack = listOf(CHAT + chat.id) }
            return@WithPictures ShareRoute(account, what, ::give, {
                scope.launch { try { give(account.openSaved()) } catch (e: ApiException) { Toast.makeText(context, e.message, Toast.LENGTH_LONG).show() } }
            }) { app.shared.value = null }
        }
        val screen = stack.lastOrNull() ?: "list"
        // Android 15 порой оставляет клавиатуру от закрытого чата: она сжимает следующий экран и прячет низ.
        // Стоит до самого экрана: тот, которому клавиатура нужна сразу (новый чат), откроет её уже после.
        LaunchedEffect(screen) { context.findActivity()?.window?.let { WindowCompat.getInsetsController(it, it.decorView).hide(WindowInsetsCompat.Type.ime()) } }
        // Приглашения и ссылки учителей открываем сами, остальное — браузер.
        val browser = LocalUriHandler.current
        val links = remember(browser) {
            object : UriHandler {
                override fun openUri(uri: String) {
                    val link = SiteLink.of(BuildConfig.SERVER, uri)
                    if (link != null) follow(link) else browser.openUri(uri)
                }
            }
        }
        val call by account.calls.now.collectAsStateWithLifecycle()
        val room by account.rooms.now.collectAsStateWithLifecycle()
        val fresh by account.stars.unread.collectAsStateWithLifecycle()
        CompositionLocalProvider(LocalMentions provides fresh.values.sumOf { it.mentions }, LocalUriHandler provides links) { Column(Modifier.fillMaxSize()) {
            val running = call?.takeIf { it.phase != CallPhase.Ended }
            if (running != null) {
                val person = app.center.person(running)
                CallCapsule(app.center.name(running), person?.avatarUrl, running, { app.center.open(context) }, account.calls::hangUp, Modifier.statusBarsPadding())
            }
            val stay = room?.takeIf { running == null && screen != ROOM }
            if (stay != null) RoomCapsule(stay, { push(ROOM) }, account.guides::leave, Modifier.statusBarsPadding())
            val capped = running != null || stay != null
            val news = doorNews(account)
            if (news.isNotEmpty()) DoorCards(news, account, entrance, if (capped) Modifier else Modifier.statusBarsPadding())
            // Во время разговора не зовём: дождёмся конца.
            val invite = app.updates?.let { invite(it) }?.takeIf { running == null && room == null }
            if (invite != null) UpdateRoute(app.updates!!, invite, if (capped || news.isNotEmpty()) Modifier else Modifier.statusBarsPadding())
            // Полоски уже отступили от строки состояния: экрану под ними отступать не нужно.
            Box(Modifier.weight(1f).then(if (capped || news.isNotEmpty() || invite == Invite.Strip) Modifier.consumeWindowInsets(WindowInsets.statusBars) else Modifier)) {
                saved.SaveableStateProvider(screen) {
                    when {
                        screen == NEW -> NewChatRoute(account, ::pop) { chat -> stack = listOf(CHAT + chat.id) }
                        screen == CALLS -> CallsRoute(account, dial, { push(CHAT + it.id) }, { push(DIAL) }, ::go)
                        screen == STARS -> StarsRoute(account, app.scope, entrance, { push(NEW_STAR) }, { push(JOIN) }, { push(INVITE + it) }, { star, room -> push((if (room) NEW_ROOM else NEW_SATELLITE) + star) }, { star, channel -> push("$SATELLITES$star/${channel.id}") }, { push(TASKS + it) }, { push(STARGAZER + it) }, { star, room -> push("$CALENDAR$star/${room.id}") }, { star, room -> push("$GUIDE_ROOM$star/$room") }, { push(NEW_PUPIL + it) }, { app.sendAway(context, it) }, ::go) { push(VISITS + it) }
                        screen == NEW_STAR -> NewStarRoute(account, app.scope, ::pop) { go(Tab.Stars) }
                        screen.startsWith(JOIN) -> JoinStarRoute(account, screen.removePrefix(JOIN).ifEmpty { null }, app.scope, ::pop, { pop(); push(VISITS + it) }) { go(Tab.Stars) }
                        screen.startsWith(INVITE) -> InviteRoute(account, screen.removePrefix(INVITE), app.scope, ::pop) { app.sendAway(context, it) }
                        screen.startsWith(NEW_PUPIL) -> NewPupilRoute(account, screen.removePrefix(NEW_PUPIL), app.scope, ::pop) { app.sendAway(context, it) }
                        screen.startsWith(GUIDE_ROOM) -> screen.removePrefix(GUIDE_ROOM).split('/').let { (star, room) -> GuideRoomRoute(account, star, room, app.scope, ::pop) }
                        screen.startsWith(NEW_ROOM) -> NewPlaceRoute(account, screen.removePrefix(NEW_ROOM), true, app.scope, ::pop) { pop() }
                        screen.startsWith(NEW_SATELLITE) -> {
                            val star = screen.removePrefix(NEW_SATELLITE)
                            NewPlaceRoute(account, star, false, app.scope, ::pop) { made -> pop(); push("$SATELLITES$star/${made.id}") }
                        }
                        screen.startsWith(CALENDAR) -> screen.removePrefix(CALENDAR).split('/').let { (star, room) -> CalendarRoute(account, star, room, app.scope, ::pop) }
                        screen.startsWith(STARGAZER) -> screen.removePrefix(STARGAZER).let { star ->
                            StargazerRoute(account, star, app.scope, ::pop) { channel, message, thread ->
                                StarMessage(message, star, channel, threadId = thread, createdAt = "").let { goal = it; push(screenOf(it)) }
                            }
                        }
                        screen.startsWith(TASKS) -> TasksRoute(account, screen.removePrefix(TASKS), ::pop, { push(NEW_TASK + screen.removePrefix(TASKS)) }) { push("$TASK${it.starId}/${it.id}") }
                        screen.startsWith(TASK) -> screen.removePrefix(TASK).split('/').let { (star, id) -> TaskRoute(account, star, id, app.scope, ::pop) { push("$EDIT_TASK$star/$id") } }
                        screen.startsWith(NEW_TASK) -> TaskFormRoute(account, screen.removePrefix(NEW_TASK), null, app.scope, ::pop) { made -> pop(); push("$TASK${made.starId}/${made.id}") }
                        screen.startsWith(EDIT_TASK) -> screen.removePrefix(EDIT_TASK).split('/').let { (star, id) -> TaskFormRoute(account, star, id, app.scope, ::pop) { pop() } }
                        screen.startsWith(SATELLITES) -> {
                            // Звезда / Спутник, а у ветки ещё и корень.
                            val path = screen.removePrefix(SATELLITES).split('/')
                            val (star, channel) = path
                            val root = path.getOrNull(2)
                            val model = viewModel(key = "${account.hashCode()}/$screen") { ChatModel(StarTalk(account, star, channel, root), app.scope) { file -> Movie(app, app.scope, file) { app.files.bytes(account, channel, file) } } }
                            val finder = viewModel(key = "find/${account.hashCode()}/$screen") { StarFinder(account.stars, star, channel) }
                            SatelliteRoute(account, star, channel, root, model, finder, app.scope, goal?.takeIf { screenOf(it) == screen }?.id, { goal = null }, ::pop, { push("$SATELLITES$star/$channel/$it") }) { goal = it; push(screenOf(it)) }
                        }
                        screen == ROOM -> RoomRoute(app, account, entrance, ::pop, { star, room -> push("$CALENDAR$star/$room") }, { code, channel -> push("$VISIT_CHAT$code/$channel") }) { star, channel -> push("$SATELLITES$star/$channel") }
                        screen.startsWith(VISITS) -> screen.removePrefix(VISITS).let { code -> VisitRoute(account, code, app.scope, ::pop, { push("$VISIT_BOARD$code/$it") }) { push("$VISIT_CHAT$code/$it") } }
                        screen.startsWith(VISIT_CHAT) -> screen.removePrefix(VISIT_CHAT).split('/').let { (code, channel) ->
                            val model = viewModel(key = "${account.hashCode()}/$screen") { ChatModel(VisitTalk(account, code, channel), app.scope) { file -> Movie(app, app.scope, file) { app.files.bytes(account, channel, file) } } }
                            VisitChatRoute(account, code, channel, model, ::pop)
                        }
                        screen.startsWith(VISIT_BOARD) -> screen.removePrefix(VISIT_BOARD).split('/').let { (code, channel) -> VisitBoardScreenRoute(account, code, channel, app.scope, ::pop) }
                        screen == DIAL -> NewChatRoute(account, ::pop, calling = true) { chat -> pop(); dial(chat) }
                        screen == KEYS -> KeysRoute(app, account, viewModel(key = "keys/${account.hashCode()}") { KeysModel(account) }, ::pop)
                        screen.startsWith(SAFETY) -> SafetyRoute(account, screen.removePrefix(SAFETY), ::pop)
                        screen == PASSKEYS -> PasskeysRoute(app, account, viewModel(key = "passkeys/${account.hashCode()}") { PasskeysModel(account) }, ::pop)
                        screen == SETTINGS -> {
                            val theme by app.appearance.theme.collectAsStateWithLifecycle()
                            val chats by account.chats.collectAsStateWithLifecycle()
                            var leaving by remember { mutableStateOf(false) }
                            val hasBackup by produceState<Boolean?>(null) { value = try { account.hasBackup() } catch (e: CancellationException) { throw e } catch (_: Exception) { null } }
                            SettingsScreen(
                                account.user, theme, "${BuildConfig.VERSION_NAME}, сборка ${BuildConfig.VERSION_CODE}", chats.sumOf { it.unreadCount }, leaving, noticeSetting(app, account), hasBackup,
                                app.appearance::choose, ::sendReport,
                                onSignOut = { forget -> leaving = true; app.scope.launch { app.messenger.signOut(forget) } },
                                onEject = {
                                    leaving = true
                                    app.scope.launch {
                                        try { app.messenger.eject() } catch (_: ApiException) {
                                            withContext(Dispatchers.Main) { leaving = false; Toast.makeText(app, "Не удалось связаться с сервером, ничего не изменилось. Попробуйте ещё раз", Toast.LENGTH_LONG).show() }
                                        }
                                    }
                                },
                                onTab = ::go,
                                onPasskeys = { push(PASSKEYS) },
                                onSite = { browser.openUri(BuildConfig.SERVER) },
                                update = app.updates?.let { updateSetting(it) },
                            )
                        }
                        screen.startsWith(CHAT) -> {
                            val id = screen.removePrefix(CHAT)
                            val model = viewModel(key = "${account.hashCode()}/$screen") { ChatModel(ChatTalk(account, id), app.scope) { file -> Movie(app, app.scope, file) { app.files.bytes(account, id, file) } } }
                            LaunchedEffect(shared) { shared?.takeIf { it.chatId == id }?.let { app.shared.value = null; model.take(context.contentResolver, it) } }
                            ChatRoute(account, id, model, app.scope, ::pop, dial, { push(SAFETY + it) }) { push(KEYS) }
                        }
                        else -> ChatListRoute(account, crashed, object : ChatListActions {
                            override fun open(chat: Chat) = push(CHAT + chat.id)
                            override fun openPerson(user: User) {
                                scope.launch {
                                    try { push(CHAT + account.openDirect(user.id).id) } catch (e: ApiException) { Toast.makeText(context, e.message, Toast.LENGTH_LONG).show() }
                                }
                            }
                            override fun newChat() = push(NEW)
                            override fun tab(tab: Tab) = go(tab)
                            override fun keys() = push(KEYS)
                            override fun report() = sendReport()
                            override fun dismissReport() { crashed = false; app.reports.markSeen() }
                        }) { LiveRoom(account, entrance) }
                    }
                }
            }
        } }
    }
}
