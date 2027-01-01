package ru.quazarmsg.next.ui

import android.Manifest
import android.content.pm.PackageManager
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.StateFlow
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.guide.QueueEntry
import ru.quazarmsg.core.room.DoorKind
import ru.quazarmsg.core.room.KnockReply
import ru.quazarmsg.core.room.MyKnock
import ru.quazarmsg.core.room.OpenDoor
import ru.quazarmsg.core.room.Picture
import ru.quazarmsg.core.room.Stay
import ru.quazarmsg.core.room.StayPhase
import ru.quazarmsg.core.room.Visitor
import ru.quazarmsg.core.room.Watching
import ru.quazarmsg.core.room.callsInto
import ru.quazarmsg.core.room.isFull
import ru.quazarmsg.core.room.opens
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.RoomDays
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.next.CallActivity
import ru.quazarmsg.next.LiveKitRooms
import ru.quazarmsg.next.QuazarApp
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** Вход в Комнаты с любого экрана: сначала спрашивает микрофон. */
class Entrance(val enter: (starId: String, channelId: String) -> Unit, val knock: (starId: String, channelId: String) -> Unit, val visit: (code: String) -> Unit)

@Composable
fun rememberEntrance(account: Account, onInside: () -> Unit): Entrance {
    val context = LocalContext.current
    // Строкой, чтобы пережить выгрузку, пока открыт вопрос Android.
    var waiting by rememberSaveable { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    fun go(starId: String, channelId: String, speak: Boolean) {
        fun inside() { account.rooms.enter(starId, channelId, speak); onInside() }
        // В «Путеводной» сначала кончается прежняя встреча, а ждущие эту Комнату входят. То же и для Комнаты, где мы уже есть.
        if (account.stars.isGuide(starId)) scope.launch {
            try { account.guides.enter(starId, channelId); inside() } catch (e: ApiException) { Toast.makeText(context, e.message, Toast.LENGTH_LONG).show() }
        } else inside()
    }
    val microphone = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        // Не разрешили — слушать это не мешает.
        waiting?.split('/')?.let { (star, channel) -> if (star == VISIT) { account.visits.join(channel, granted); onInside() } else go(star, channel, granted) }
        waiting = null
    }
    return Entrance({ star, channel ->
        val quiet = account.stars.stars.value[star]?.channels?.firstOrNull { it.id == channel }?.listenOnly == true
        when {
            account.rooms.now.value?.channelId == channel -> if (account.stars.isGuide(star)) go(star, channel, true) else onInside()
            quiet || context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED -> go(star, channel, true)
            else -> { waiting = "$star/$channel"; microphone.launch(Manifest.permission.RECORD_AUDIO) }
        }
    }, account.rooms::knock) { code ->
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) { account.visits.join(code, true); onInside() }
        else { waiting = "$VISIT/$code"; microphone.launch(Manifest.permission.RECORD_AUDIO) }
    }
}

/** Новости о Комнатах, пока Quazar на экране: что случилось — словами, а впустили — сразу входим. */
@Composable
fun RoomNews(account: Account, entrance: Entrance) {
    val context = LocalContext.current
    val notice by account.rooms.notice.collectAsStateWithLifecycle()
    LaunchedEffect(notice) { notice?.let { Toast.makeText(context, it, Toast.LENGTH_LONG).show(); account.rooms.noted() } }
    LaunchedEffect(account) { account.guides.arrived.collect { Toast.makeText(context, "${it.name}: ждёт в Очереди", Toast.LENGTH_LONG).show() } }
    val admitted by account.visits.admitted.collectAsStateWithLifecycle()
    LaunchedEffect(admitted) { admitted?.let { account.visits.taken(); entrance.visit(it) } }
    val doors by account.rooms.doors.collectAsStateWithLifecycle()
    val asked = doors.firstOrNull { it.kind == DoorKind.Admitted || it.kind == DoorKind.Lobby }
    LaunchedEffect(asked) { if (asked != null) { account.rooms.dismiss(asked); entrance.enter(asked.starId, asked.channelId) } }
}

/** board — есть ли в приложении доска этой Комнаты. watching — null, пока о «Совместном просмотре» не знаем. star — null, пока её подробности не пришли; unread — в чате Комнаты; pictures — чьи камеры и экраны можно смотреть. */
data class RoomView(val stay: Stay, val star: Star?, val me: User, val open: Set<String>? = null, val speaker: Boolean = true, val unread: Int = 0, val pictures: Set<Picture> = emptySet(), val watching: Watching? = null, val board: Boolean = false)

interface RoomActs {
    fun mute(on: Boolean)
    fun camera(on: Boolean)
    fun flip()
    fun deaf(on: Boolean)
    fun hand(up: Boolean)
    fun speaker(on: Boolean)
    fun chat()
    fun calendar()
    fun callIn()
    fun watch()
    fun board()
    fun person(userId: String)
    fun leave()
    fun minimize()
}

@Composable
fun RoomRoute(app: QuazarApp, account: Account, entrance: Entrance, onBack: () -> Unit, onCalendar: (starId: String, channelId: String) -> Unit, onVisitChat: (code: String, channelId: String) -> Unit, onChat: (starId: String, channelId: String) -> Unit) {
    val rooms = account.rooms
    val stay by rooms.now.collectAsStateWithLifecycle()
    var seen by remember { mutableStateOf(false) }
    LaunchedEffect(stay == null) {
        if (stay != null) { seen = true; return@LaunchedEffect }
        // Экран открывается одновременно со входом и может его опередить.
        if (!seen) delay(1_500)
        onBack()
    }
    val stars by account.stars.stars.collectAsStateWithLifecycle()
    val open by rooms.open.collectAsStateWithLifecycle()
    val unread by account.stars.unread.collectAsStateWithLifecycle()
    val speaker by app.center.audio.speaker.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val microphone = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) rooms.mute(false) else Toast.makeText(context, "Без микрофона вас не услышат. Разрешить его можно в настройках Android", Toast.LENGTH_LONG).show()
    }
    fun mute(on: Boolean) {
        if (on || context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) rooms.mute(on)
        else microphone.launch(Manifest.permission.RECORD_AUDIO)
    }
    val filming = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) rooms.camera(true) else Toast.makeText(context, CallActivity.NO_CAMERA, Toast.LENGTH_LONG).show()
    }
    val pictures by rooms.pictures.collectAsStateWithLifecycle()
    // Камера снимает, только пока виден экран Комнаты: иначе легко забыть, что она включена.
    LifecycleStartEffect(rooms) {
        rooms.hidden(false)
        onStopOrDispose { if (context.findActivity()?.isChangingConfigurations != true) rooms.hidden(true) }
    }
    /** Открыта доска ученика. */
    var drawing by rememberSaveable { mutableStateOf(false) }
    KeepScreenOn(pictures.isNotEmpty() || drawing)
    val guides by account.guides.all.collectAsStateWithLifecycle()
    /** О ком в Очереди решаем. */
    var deciding by rememberSaveable { mutableStateOf<String?>(null) }
    /** О ком спросили подробности; зовём ли кого-то. */
    var asked by rememberSaveable { mutableStateOf<String?>(null) }
    var calling by rememberSaveable { mutableStateOf(false) }
    /** Открыт «Совместный просмотр». */
    var watchingNow by rememberSaveable { mutableStateOf(false) }
    val together by rooms.watch.now.collectAsStateWithLifecycle()
    val line = (app.roomLines as? LiveKitRooms)?.shown?.collectAsStateWithLifecycle()?.value
    LightStatusIcons()
    // Как и звонок, Комната — всегда космос.
    QuazarTheme(true) {
        Box(Modifier.fillMaxSize().background(colors.background)) {
            val now = stay ?: return@Box
            // Ученик в этой Комнате не участник Звезды: себя, остальных и чат он знает от другой двери.
            val guest = now.guest
            val names by rooms.people.collectAsStateWithLifecycle()
            val visits by account.visits.all.collectAsStateWithLifecycle()
            val me = if (guest != null) account.user.copy(id = guest.id) else account.user
            val shown = if (guest != null) remember(now, guest, names) { visitStar(now, guest, names) } else stars[now.starId]
            val fresh = if (guest != null) visits[guest.code]?.unread else unread[now.channelId]?.count
            RoomScreen(RoomView(now, shown, me, open, speaker, fresh ?: 0, pictures, together, guest != null), rooms.voices, object : RoomActs {
                override fun mute(on: Boolean) = mute(on)
                override fun camera(on: Boolean) {
                    if (!on || context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) rooms.camera(on)
                    else filming.launch(Manifest.permission.CAMERA)
                }
                override fun flip() = rooms.flip()
                override fun deaf(on: Boolean) = rooms.deaf(on)
                override fun hand(up: Boolean) = rooms.hand(up)
                override fun speaker(on: Boolean) = app.center.audio.speaker(on)
                override fun callIn() { calling = true }
                override fun watch() { watchingNow = true }
                override fun board() { drawing = true }
                override fun person(userId: String) { asked = userId }
                override fun chat() = if (guest != null) onVisitChat(guest.code, now.channelId) else onChat(now.starId, now.channelId)
                override fun calendar() = onCalendar(now.starId, now.channelId)
                override fun leave() = account.guides.leave()
                override fun minimize() = onBack()
            }, {
                val guide = guides[now.starId]
                if (guide != null) MeetingStrip(guide, now.channelId, object : CabinetActs {
                    override fun enter(channelId: String) = entrance.enter(now.starId, channelId)
                    override fun decide(entry: QueueEntry) { deciding = entry.id }
                    override fun room(room: Channel) {}
                    override fun link() {}
                    override fun add() {}
                })
            }) { picture, fit, modifier ->
                val reel = line?.reel(picture) ?: return@RoomScreen
                val front by line.mirror.collectAsStateWithLifecycle()
                key(reel) { FilmView(reel, line.graphics, fit, front && picture == Picture(me.id), modifier) }
            }
            // Поверх Комнаты, как и просмотр: камера и голос продолжаются.
            if (drawing && guest != null) {
                BackHandler { drawing = false }
                Box(Modifier.fillMaxSize().background(colors.background).pointerInput(Unit) {}) {
                    VisitBoardRoute(account, guest.code, now.channelId, app.scope, { drawing = false }, now.speaks) { mute(it) }
                }
            }
            val star = stars[now.starId].takeIf { guest == null }
            FollowGuide(account, star)
            deciding?.let { id -> guides[now.starId]?.let { g -> if (star != null) DecideSheet(account, app.scope, star, g, id, now.channelId, entrance) { deciding = null } } }
            val room = star?.rooms?.firstOrNull { it.id == now.channelId } ?: return@Box
            val volumes by rooms.volumes.collectAsStateWithLifecycle()
            // Человек вышел — и карточке не о ком говорить.
            val who = star.people(room).firstOrNull { it.userId == asked && !it.hidden }
            LaunchedEffect(who == null) { if (who == null) asked = null }
            if (who != null) PersonSheet(star, room, who, account.myId, volumes[who.userId] ?: 1f, Picture(who.userId, screen = true) in pictures, object : PersonActs {
                override fun volume(level: Float) = rooms.volume(who.userId, level)
                override fun silence(on: Boolean) = rooms.silence(who.userId, on)
                override fun unfilm(on: Boolean) = rooms.unfilm(who.userId, on)
                override fun stopScreen() = rooms.stopScreen(who.userId)
                override fun crown() = rooms.crown(who.userId)
                override fun expel() = rooms.expel(who.userId)
            }) { asked = null }
            // Поверх Комнаты, а не вместо неё: иначе погасла бы камера.
            if (watchingNow) {
                BackHandler { watchingNow = false }
                Box(Modifier.fillMaxSize().background(colors.background).pointerInput(Unit) {}) {
                    WatchRoute(rooms.watch, star, room, account.myId, now, ::mute) { watchingNow = false }
                }
            }
            if (calling) {
                val presence by account.presence.collectAsStateWithLifecycle()
                val called by rooms.called.collectAsStateWithLifecycle()
                var query by rememberSaveable { mutableStateOf("") }
                BackHandler { calling = false }
                Box(Modifier.fillMaxSize().background(colors.background).pointerInput(Unit) {}) {
                    CallInScreen(star, room, account.myId, presence, called, query, { query = it }, { calling = false }, rooms::callIn)
                }
            }
        }
    }
}

/** Пока смотрят видео, экран не гаснет. */
@Composable
internal fun KeepScreenOn(on: Boolean) {
    val view = LocalView.current
    DisposableEffect(view, on) { view.keepScreenOn = on; onDispose { view.keepScreenOn = false } }
}

/** Экран тёмный и в светлой теме: значки в строке состояния на это время светлые. */
@Composable
private fun LightStatusIcons() {
    val window = LocalContext.current.findActivity()?.window ?: return
    DisposableEffect(window) {
        val bars = WindowCompat.getInsetsController(window, window.decorView)
        val before = bars.isAppearanceLightStatusBars to bars.isAppearanceLightNavigationBars
        bars.isAppearanceLightStatusBars = false
        bars.isAppearanceLightNavigationBars = false
        onDispose { bars.isAppearanceLightStatusBars = before.first; bars.isAppearanceLightNavigationBars = before.second }
    }
}

@Composable
fun RoomScreen(view: RoomView, voices: StateFlow<Map<String, Float>>, act: RoomActs, above: @Composable () -> Unit = {}, film: RoomFilms) = Column(Modifier.fillMaxSize().sky(70)) {
    val stay = view.stay
    val levels by voices.collectAsStateWithLifecycle()
    val star = view.star
    val room = star?.rooms?.firstOrNull { it.id == stay.channelId }
    val here = stay.phase == StayPhase.Inside
    val others = if (star == null || room == null) emptyList() else star.people(room).filter { it.userId != view.me.id }.map { who ->
        val level = if (here) levels[who.userId] ?: 0f else 0f
        // Кто с выключенным микрофоном, знаем только внутри.
        val quiet = who.silenced || here && view.open?.contains(who.userId) == false
        Soul(who.userId, star.nameOf(who), star.faceOf(who), level, quiet, when { level > SPEAKS -> "говорит"; who.soundOff -> "не слышит"; who.guestName != null && !star.isGuide -> "гость"; else -> "слушает" }, deaf = who.soundOff, hand = who.hand == true)
    }
    val me = Soul(view.me.id, "Вы", view.me.avatarUrl, if (stay.speaks) levels[view.me.id] ?: 0f else 0f, !stay.speaks, when {
        !here -> ""
        stay.deaf -> "звук выключен"
        stay.listenOnly -> "слушаете"
        !stay.speaks -> "вас не слышно"
        (levels[view.me.id] ?: 0f) > SPEAKS -> "говорите"
        else -> "вас слышно"
    }, me = true, deaf = stay.deaf, hand = stay.hand)
    val all = seats(others + me, view.pictures)
    /** Кого попросили крупно; чьи экраны, наоборот, с большого экрана убрали. */
    var chosen by rememberSaveable { mutableStateOf<String?>(null) }
    var away by rememberSaveable { mutableStateOf(emptyList<String>()) }
    val films = all.filter { it.picture != null }.map { it.key }
    LaunchedEffect(films) { if (chosen !in films) chosen = null; away = away.filter { it in films } }
    val big = all.firstOrNull { it.picture != null && it.key == chosen } ?: all.firstOrNull { it.picture?.screen == true && it.key !in away }
    var bare by remember(big?.key) { mutableStateOf(false) }
    // Сервер прежней версии о руках не знает.
    val hands = here && star != null && room != null && star.people(room).any { it.userId == view.me.id && it.hand != null }
    val watch = here && room != null && view.watching != null
    val board = here && view.board
    val watched = view.watching?.video?.playing == true
    // На боку эти кнопки — в шапке: иначе они отняли бы место у экрана.
    val low = LocalWindowInfo.current.containerDpSize.height <= 480.dp
    if (!bare) Row(Modifier.fillMaxWidth().statusBarsPadding().heightIn(min = 64.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        IconAction(Icons.Back, "Свернуть", act::minimize)
        Column(Modifier.weight(1f).padding(start = 4.dp).semantics { liveRegion = LiveRegionMode.Polite }) {
            Text(room?.name ?: stay.name, fontSize = 20.sp, lineHeight = 25.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val kind = if (stay.work) "Комната" else "Планета"
            val inside = others.size + 1
            Text(
                when (stay.phase) { StayPhase.Entering -> "Соединяем…"; StayPhase.Lost -> "Переподключаемся…"; StayPhase.Inside -> "$kind, $inside" + (room?.capacity?.let { " из $it" } ?: "") },
                color = if (stay.phase == StayPhase.Lost) EjectYellow else colors.muted, fontSize = 13.sp, lineHeight = 17.sp,
            )
        }
        if (hands && low) IconAction(Icons.Hand, if (stay.hand) "Опустить руку" else "Поднять руку", { act.hand(!stay.hand) }, tint = if (stay.hand) EjectYellow else colors.online)
        if (board && low) IconAction(Icons.Board, BOARD, act::board, tint = colors.online)
        if (watch && low) IconAction(Icons.Watch, if (watched) "Идёт просмотр" else WATCH, act::watch, tint = colors.online)
        if (room != null && star.callsInto(room, view.me.id)) IconAction(Icons.Invite, if (stay.work) "Позвать в Комнату" else "Позвать на Планету", act::callIn, tint = colors.online, enabled = here)
        if (room != null && RoomDays.bookable(star, room)) IconAction(Icons.Calendar, "Календарь броней", act::calendar, tint = colors.online)
        if (room?.isLobby == false) Box {
            IconAction(Icons.Chats, if (stay.work) "Чат Комнаты" else "Чат Планеты", act::chat, tint = colors.online)
            if (view.unread > 0) Counter(view.unread, Modifier.align(Alignment.TopEnd), small = true)
        }
    }
    Box(Modifier.weight(1f).fillMaxWidth().alpha(if (stay.phase == StayPhase.Lost) 0.5f else 1f)) {
        val about = { soul: Soul -> act.person(soul.id) }
        val pick = { seat: Seat -> chosen = seat.key; away = away - seat.key }
        when {
            big != null -> Column {
                Stage(big, film, bare, { bare = !bare }, act::flip, about, { chosen = null; if (big.picture?.screen == true) away = away + big.key }, Modifier.weight(1f).fillMaxWidth())
                // На боку места хватает только самой картинке.
                if (!bare && !low) Strip(all - big, film, act::flip, pick, about)
            }
            films.isEmpty() -> Souls(stay.channelId, others, me, about)
            else -> Tiles(all, film, act::flip, pick, about)
        }
    }
    if (bare) return@Column
    val trouble = when {
        stay.listenOnly -> "Здесь только слушают: микрофоны выключены у всех"
        stay.silenced -> "Модератор выключил ваш микрофон"
        else -> stay.trouble
    }
    if (trouble != null) Hint(
        trouble, Modifier.align(Alignment.CenterHorizontally).padding(horizontal = 16.dp).background(colors.surfaceHigh, RoundedCornerShape(18.dp)).padding(horizontal = 18.dp, vertical = 12.dp).semantics { liveRegion = LiveRegionMode.Polite },
        center = true,
    )
    above()
    if ((hands || watch || board) && !low) FlowRow(Modifier.align(Alignment.CenterHorizontally).padding(horizontal = 12.dp).padding(top = 8.dp), Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), Arrangement.spacedBy(8.dp)) {
        if (hands) Pill(Icons.Hand, if (stay.hand) "Опустить руку" else "Поднять руку", EjectYellow.takeIf { stay.hand }, OnEjectYellow) { act.hand(!stay.hand) }
        if (board) Pill(Icons.Board, BOARD, null, colors.text, onClick = act::board)
        if (watch) Pill(Icons.Watch, if (watched) "Идёт просмотр" else WATCH, colors.online.takeIf { watched }, colors.onOnline, onClick = act::watch)
    }
    Row(
        Modifier.fillMaxWidth().navigationBarsPadding().padding(12.dp).background(colors.surface, RoundedCornerShape(28.dp)).border(1.dp, colors.line, RoundedCornerShape(28.dp)).padding(horizontal = 6.dp, vertical = 12.dp),
        Arrangement.SpaceEvenly, Alignment.Top,
    ) {
        val off = Color(0xFFF4F1FF)
        val locked = stay.silenced || stay.listenOnly
        Dock(if (stay.speaks) Icons.Mic else Icons.MicOff, "Микрофон", if (stay.speaks) "Выключить микрофон" else "Включить микрофон", if (stay.speaks || locked) colors.surfaceHigh else off, if (stay.speaks) colors.text else if (locked) colors.muted else colors.background, Modifier.weight(1f), enabled = !locked) { act.mute(stay.speaks) }
        val unfilmed = stay.listenOnly || star != null && room != null && star.people(room).any { it.userId == view.me.id && it.unfilmed }
        Dock(if (stay.camera) Icons.Camera else Icons.CameraOff, "Камера", if (stay.camera) "Выключить камеру" else "Включить камеру", if (stay.camera) colors.selected else colors.surfaceHigh, if (stay.camera) colors.onSelected else if (unfilmed) colors.muted else colors.text, Modifier.weight(1f), enabled = !unfilmed) { act.camera(!stay.camera) }
        Dock(if (stay.deaf) Icons.SoundOff else Icons.Sound, "Звук", if (stay.deaf) "Включить звук" else "Выключить звук", if (stay.deaf) off else colors.surfaceHigh, if (stay.deaf) colors.background else colors.text, Modifier.weight(1f)) { act.deaf(!stay.deaf) }
        Dock(Icons.Speaker, "Динамик", if (view.speaker) "Выключить динамик" else "Включить динамик", if (view.speaker) colors.selected else colors.surfaceHigh, if (view.speaker) colors.onSelected else colors.text, Modifier.weight(1f)) { act.speaker(!view.speaker) }
        // Встречу заканчивает учитель, ученик просто выходит.
        val hosts = star?.isGuide == true && star.myRole != "visitor"
        Dock(Icons.Exit, if (hosts) "Закончить" else "Выйти", if (hosts) "Закончить встречу" else if (stay.work) "Выйти из Комнаты" else "Покинуть Планету", EndRed, Color.White, Modifier.weight(1f), onClick = act::leave)
    }
}

private const val WATCH = "Смотреть вместе"

@Composable
private fun Pill(icon: ImageVector, text: String, bright: Color?, onBright: Color, onClick: () -> Unit) = Row(
    Modifier.heightIn(min = 48.dp).clip(CircleShape).background(bright ?: colors.surfaceHigh)
        .border(1.dp, bright ?: colors.line, CircleShape).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 16.dp, vertical = 10.dp),
    Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
) {
    val tint = if (bright != null) onBright else colors.text
    Icon(icon, null, Modifier.size(20.dp), tint)
    Text(text, color = tint, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold)
}

/** Люди на орбите вокруг Комнаты, вы — внизу. Когда на орбите тесно, встают рядами. */
@Composable
private fun Souls(room: String, others: List<Soul>, me: Soul, onPerson: (Soul) -> Unit) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val count = others.size + 1
    val text = with(LocalDensity.current) { 40.sp.toDp() }
    val face = minOf(maxWidth * 0.22f, maxHeight * 0.17f, 92.dp)
    val cell = maxWidth / 3.1f
    // Полный круг держит столько людей, сколько их подписей помещается по высоте.
    val fits = if (maxHeight < 300.dp) 1 else (2 * (maxHeight / (face + text + 8.dp)).toInt() - 1).coerceIn(1, 6)
    if (count > fits) return@BoxWithConstraints LazyVerticalGrid(
        GridCells.Adaptive(104.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 12.dp, vertical = 20.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp), horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) { items(others + me, { it.id }) { Box(Modifier.fillMaxWidth(), Alignment.TopCenter) { One(it, 68.dp, 104.dp, onPerson) } } }
    val tall = maxHeight - face - text - 24.dp
    val orbit = Size((maxWidth - cell).value * 0.46f, tall.value / 2)
    val middle = 16.dp + face / 2 + tall / 2
    val ring = colors.ring
    Canvas(Modifier.fillMaxSize()) {
        val at = Offset(size.width / 2, middle.toPx())
        val half = Size(orbit.width.dp.toPx(), orbit.height.dp.toPx())
        drawOval(ring.copy(alpha = 0.4f), at - Offset(half.width, half.height), Size(half.width * 2, half.height * 2), style = Stroke(1.5.dp.toPx()))
        val outer = Size(half.width + 48.dp.toPx(), half.height + 40.dp.toPx())
        drawOval(ring.copy(alpha = 0.14f), at - Offset(outer.width, outer.height), Size(outer.width * 2, outer.height * 2), style = Stroke(1.5.dp.toPx()))
    }
    val planet = minOf(maxWidth * 0.4f, tall * 0.42f, 180.dp)
    Box(Modifier.offset((maxWidth - planet) / 2, middle - planet * 0.36f)) { Planet(room, planet, true) }
    (listOf(me) + others).forEachIndexed { i, soul ->
        val angle = PI / 2 + 2 * PI * i / count
        One(soul, face, cell, onPerson, Modifier.offset(maxWidth / 2 + (orbit.width * cos(angle)).dp - cell / 2, middle + (orbit.height * sin(angle)).dp - face / 2))
    }
}

@Composable
private fun One(soul: Soul, size: Dp, width: Dp, onPerson: (Soul) -> Unit, modifier: Modifier = Modifier) = Column(
    modifier.width(width).then(
        // Не обрезаем: вокруг говорящего сияние.
        if (soul.known) Modifier.clickable(null, ripple(bounded = false, radius = width / 2), onClickLabel = ABOUT, role = Role.Button) { onPerson(soul) } else Modifier.semantics(true) {},
    ),
    horizontalAlignment = Alignment.CenterHorizontally,
) {
    Box {
        if (soul.name == null) Box(Modifier.size(size).background(colors.surfaceHigh, CircleShape), Alignment.Center) { Icon(Icons.Person, null, Modifier.size(size * 0.45f), colors.muted) }
        else Crowned(soul.name, soul.id, soul.face, size, if (soul.quiet) 0f else soul.level)
        if (soul.quiet) Box(Modifier.align(Alignment.BottomEnd).offset(3.dp, 3.dp).size(26.dp).background(colors.surfaceHigh, CircleShape).border(2.dp, colors.background, CircleShape), Alignment.Center) {
            Icon(Icons.MicOff, if (soul.me) null else "Микрофон выключен", Modifier.size(13.dp), colors.danger)
        }
        if (soul.hand) HandMark(30.dp, Modifier.align(Alignment.TopEnd).offset(4.dp, (-4).dp))
        if (soul.deaf) Box(Modifier.align(Alignment.BottomStart).offset((-3).dp, 3.dp).size(26.dp).background(colors.surfaceHigh, CircleShape).border(2.dp, colors.background, CircleShape), Alignment.Center) {
            Icon(Icons.SoundOff, if (soul.me) null else "Звук выключен", Modifier.size(13.dp), colors.danger)
        }
    }
    Text(soul.title, Modifier.padding(top = 10.dp), if (soul.name == null) colors.muted else colors.text, fontSize = 14.sp, lineHeight = 18.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center, maxLines = 1, overflow = TextOverflow.Ellipsis)
    Text(soul.status, color = if (soul.speaks) colors.online else colors.muted, fontSize = 12.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

// --- полоски над остальными экранами ---

/** Мы в Комнате, а смотрим другое. */
@Composable
fun RoomCapsule(stay: Stay, onOpen: () -> Unit, onLeave: () -> Unit, modifier: Modifier = Modifier) = Row(
    modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp).clip(CircleShape).background(colors.surfaceHigh).border(1.dp, colors.online.copy(alpha = 0.5f), CircleShape)
        .clickable(onClickLabel = if (stay.work) "Вернуться в Комнату" else "Вернуться на Планету", role = Role.Button, onClick = onOpen).padding(6.dp),
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    Box(Modifier.padding(start = 6.dp)) { Planet(stay.channelId, 44.dp, true) }
    Column(Modifier.weight(1f)) {
        Text(stay.name.ifBlank { if (stay.work) "Комната" else "Планета" }, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        val live = stay.phase == StayPhase.Inside
        Text(
            when { stay.phase == StayPhase.Entering -> "Соединяем…"; !live -> "Переподключаемся…"; stay.speaks -> "Вас слышно"; else -> "Вас не слышно" },
            color = if (live && stay.speaks) colors.online else colors.muted, fontSize = 13.sp, lineHeight = 18.sp,
        )
    }
    Box(Modifier.size(48.dp).clip(CircleShape).background(EndRed).clickable(onClickLabel = "Выйти", role = Role.Button, onClick = onLeave), Alignment.Center) {
        Icon(Icons.Exit, if (stay.work) "Выйти из Комнаты" else "Покинуть Планету", Modifier.size(21.dp), Color.White)
    }
}

/** Плашка над чатами: в Звезде, которую вы смотрели последней, сейчас разговаривают, и к ним можно войти. */
@Composable
fun LiveRoom(account: Account, entrance: Entrance) {
    val stars by account.stars.stars.collectAsStateWithLifecycle()
    val list by account.stars.list.collectAsStateWithLifecycle()
    val place by account.stars.place.collectAsStateWithLifecycle()
    val stay by account.rooms.now.collectAsStateWithLifecycle()
    if (stay != null) return
    val star = stars[place.star?.takeIf { id -> list?.any { it.id == id } == true } ?: list?.firstOrNull()?.id] ?: return
    val room = star.liveliest(account.myId) ?: return
    LiveRoomCard(star, room) { entrance.enter(star.id, room.id) }
}

/** Где людей больше всего и куда пустят без стука. */
internal fun Star.liveliest(myId: String): Channel? =
    rooms.filter { room -> people(room).any { it.userId != myId && !it.hidden } && opens(room, myId) && !isFull(room, myId) }.maxByOrNull { people(it).size }

@Composable
fun LiveRoomCard(star: Star, room: Channel, onEnter: () -> Unit) = Row(
    Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 12.dp).clip(RoundedCornerShape(20.dp)).background(colors.surface).border(1.dp, colors.line, RoundedCornerShape(20.dp))
        .clickable(onClickLabel = if (star.hasRooms) "Войти в Комнату" else "Отправиться на Планету", role = Role.Button, onClick = onEnter).padding(start = 10.dp, end = 12.dp, top = 10.dp, bottom = 10.dp),
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    Planet(room.id, 52.dp, true)
    Column(Modifier.weight(1f)) {
        Text(room.name, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(present(star.people(room).map { star.nameOf(it)?.substringBefore(' ') }), color = colors.online, fontSize = 13.sp, lineHeight = 18.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    Text("Войти", Modifier.background(colors.selected, CircleShape).padding(horizontal = 18.dp, vertical = 9.dp), colors.onSelected, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
}

/** «Игорь там», «Игорь, Мария и Ольга там», «Игорь, Мария и ещё 4 там». */
internal fun present(names: List<String?>): String {
    val known = names.filterNotNull()
    val shown = known.take(if (names.size > 3) 2 else 3)
    val rest = names.size - shown.size
    val all = if (rest > 0) shown + "ещё $rest" else shown
    return (if (all.size > 1) all.dropLast(1).joinToString(", ") + " и " + all.last() else all.firstOrNull().orEmpty()) + " там"
}

// --- двери ---

/** Чего ждут от человека у дверей: его зовут, к нему стучатся или он стучится сам. */
sealed interface DoorNews {
    data class Open(val door: OpenDoor) : DoorNews
    data class Knocking(val visitor: Visitor) : DoorNews
    data class Mine(val knock: MyKnock) : DoorNews
}

@Composable
fun doorNews(account: Account): List<DoorNews> {
    val doors by account.rooms.doors.collectAsStateWithLifecycle()
    val visitors by account.rooms.visitors.collectAsStateWithLifecycle()
    val knock by account.rooms.knock.collectAsStateWithLifecycle()
    val stay by account.rooms.now.collectAsStateWithLifecycle()
    // Впустили — входим сами (RoomNews), спрашивать не о чем.
    return doors.filter { (it.kind == DoorKind.Invited || it.kind == DoorKind.Free) && it.channelId != stay?.channelId }.map(DoorNews::Open) +
        visitors.map(DoorNews::Knocking) + listOfNotNull(knock?.let(DoorNews::Mine))
}

@Composable
fun DoorCards(news: List<DoorNews>, account: Account, entrance: Entrance, modifier: Modifier = Modifier) = Column(modifier.fillMaxWidth()) {
    // Больше двух закрыли бы экран; остальные покажутся следом.
    news.take(2).forEach { DoorCard(it, account.rooms::dismiss, { d -> entrance.enter(d.starId, d.channelId) }, account.rooms::answer, account.rooms::cancelKnock) }
}

@Composable
fun DoorCard(news: DoorNews, onDismiss: (OpenDoor) -> Unit, onEnter: (OpenDoor) -> Unit, onAnswer: (Visitor, KnockReply) -> Unit, onCancel: () -> Unit) = Column(
    Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp).clip(RoundedCornerShape(20.dp)).background(colors.surfaceHigh).border(1.dp, colors.accent.copy(alpha = 0.5f), RoundedCornerShape(20.dp))
        .padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 4.dp).semantics { liveRegion = LiveRegionMode.Polite },
) {
    @Composable fun Words(title: String, more: String) {
        Text(title, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text(more, color = colors.muted, fontSize = 13.sp, lineHeight = 18.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    when (news) {
        is DoorNews.Open -> {
            val door = news.door
            if (door.kind == DoorKind.Free) Words("«${door.room}» освободилась", "Можно войти · ${door.star}") else Words(door.from?.let { "$it зовёт в «${door.room}»" } ?: "Вас зовут в «${door.room}»", door.star)
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) { LinkButton("Войти", { onEnter(door) }); LinkButton("Не сейчас", { onDismiss(door) }) }
        }
        is DoorNews.Knocking -> {
            val who = news.visitor
            Words("${who.name} стучится в «${who.room}»", if (who.waiting) "Ждёт в зале ожидания" else "Впустить?")
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                LinkButton("Впустить", { onAnswer(who, KnockReply.Admit) })
                if (!who.waiting) LinkButton("Подождать", { onAnswer(who, KnockReply.Wait) })
                LinkButton("Отказать", { onAnswer(who, KnockReply.Deny) })
            }
        }
        is DoorNews.Mine -> {
            Words("Вы постучались в «${news.knock.room}»", if (news.knock.waiting) "Попросили подождать, вас впустят" else "Ждём ответа")
            LinkButton("Отменить", onCancel)
        }
    }
}
