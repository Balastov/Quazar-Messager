package ru.quazarmsg.next.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CoroutineScope
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.Presence
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.NoticeLevel
import ru.quazarmsg.core.chat.channel
import ru.quazarmsg.core.chat.star
import ru.quazarmsg.core.guide.QueueEntry
import ru.quazarmsg.core.guide.SavedVisit
import ru.quazarmsg.core.room.isFull
import ru.quazarmsg.core.room.opens
import ru.quazarmsg.core.star.Booking
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.Floor
import ru.quazarmsg.core.star.Occupant
import ru.quazarmsg.core.star.Reminders
import ru.quazarmsg.core.star.RoomDays
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.StarInfo
import ru.quazarmsg.core.star.StarUnread
import ru.quazarmsg.next.Picture

/** list — null, пока не загрузили; star — null, пока не загрузили выбранную. */
data class StarsState(
    val list: List<StarInfo>?, val star: Star? = null, val unread: Map<String, StarUnread> = emptyMap(),
    val chatsUnread: Int = 0, val connected: Boolean = true, val error: String? = null,
    /** Молчит вся Звезда; null — пока не знаем. */
    val silent: Boolean? = null,
    /** Спутники, о которых не уведомляем. */
    val quiet: Set<String> = emptySet(),
    /** Свёрнутые этажи (их id) и разделы (sectionKey). */
    val folded: Set<String> = emptySet(),
    /** К кому ходим учиться по ссылке. */
    val teachers: List<SavedVisit> = emptyList(),
)

interface StarsActs {
    fun pickStar()
    fun people()
    fun notices()
    fun newStar()
    fun joinStar()
    fun invite()
    fun build(room: Boolean)
    fun buildOn(floor: Floor)
    fun fold(what: String)
    fun room(room: Channel)
    fun open(satellite: Channel)
    fun tasks()
    fun stargazer()
    fun tab(tab: Tab)
    fun visit(teacher: SavedVisit) {}
}

@Composable
private fun starsState(account: Account): StarsState {
    val stars = account.stars
    val list by stars.list.collectAsStateWithLifecycle()
    val all by stars.stars.collectAsStateWithLifecycle()
    val place by stars.place.collectAsStateWithLifecycle()
    val unread by stars.unread.collectAsStateWithLifecycle()
    val chats by account.chats.collectAsStateWithLifecycle()
    val connected by account.connected.collectAsStateWithLifecycle()
    val error by stars.error.collectAsStateWithLifecycle()
    val now = list?.let { known -> known.firstOrNull { it.id == place.star } ?: known.firstOrNull() }?.id
    val rules by account.noticeRules.all.collectAsStateWithLifecycle()
    val star = all[now]
    val teachers by account.visits.saved.collectAsStateWithLifecycle()
    val quiet = remember(rules, star) { star?.satellites.orEmpty().filter { rules?.channel(star!!.id, it.id, false) == NoticeLevel.None }.mapTo(HashSet()) { it.id } }
    return StarsState(list, star, unread, chats.sumOf { it.unreadCount }, connected, error, star?.let { rules?.star(it.id) }?.let { it == NoticeLevel.None }, quiet, place.folded, teachers)
}

@Composable
fun StarsRoute(
    account: Account, app: CoroutineScope, entrance: Entrance, onNew: () -> Unit, onJoin: () -> Unit, onInvite: (starId: String) -> Unit, onBuild: (starId: String, room: Boolean) -> Unit,
    onOpen: (starId: String, channel: Channel) -> Unit, onTasks: (starId: String) -> Unit, onStargazer: (starId: String) -> Unit, onCalendar: (starId: String, room: Channel) -> Unit, onGuideRoom: (starId: String, channelId: String) -> Unit, onPupil: (starId: String) -> Unit, onShare: (String) -> Unit, onTab: (Tab) -> Unit, onVisit: (code: String) -> Unit,
) {
    val state = starsState(account)
    val presence by account.presence.collectAsStateWithLifecycle()
    var picking by remember { mutableStateOf(false) }
    var listing by remember { mutableStateOf(false) }
    var tuning by remember { mutableStateOf(false) }
    var shown by rememberSaveable { mutableStateOf<String?>(null) }
    StarsScreen(state, object : StarsActs {
        override fun pickStar() { picking = true }
        override fun people() { listing = true }
        override fun notices() { tuning = true }
        override fun newStar() = onNew()
        override fun joinStar() = onJoin()
        override fun invite() { state.star?.let { onInvite(it.id) } }
        override fun build(room: Boolean) { state.star?.let { onBuild(it.id, room) } }
        override fun buildOn(floor: Floor) { state.star?.let { account.stars.chooseFloor(it.id, floor.id); onBuild(it.id, true) } }
        override fun fold(what: String) = account.stars.fold(what)
        override fun room(room: Channel) { shown = room.id }
        override fun open(satellite: Channel) { state.star?.let { onOpen(it.id, satellite) } }
        override fun tasks() { state.star?.let { onTasks(it.id) } }
        override fun stargazer() { state.star?.let { onStargazer(it.id) } }
        override fun tab(tab: Tab) = onTab(tab)
        override fun visit(teacher: SavedVisit) = onVisit(teacher.code)
    }) { star, scroll -> CabinetRoute(account, app, star, state.unread, entrance, scroll, { onOpen(star.id, it) }, { onCalendar(star.id, it) }, { onGuideRoom(star.id, it) }, { onPupil(star.id) }, onShare) }
    val star = state.star
    if (picking) Sheet({ picking = false }) { StarPicker(state.list.orEmpty(), star?.id, state.unread, state.teachers, { picking = false; onVisit(it.code) }, { picking = false; onNew() }, { picking = false; onJoin() }) { picking = false; account.stars.choose(it) } }
    if (tuning && star != null) NoticeSheet(account, star, null) { tuning = false }
    if (listing && star != null) Sheet({ listing = false }) { Members(star, presence) { listing = false; onInvite(star.id) } }
    if (star?.isGuide != true) RoomSheet(account, app, star, shown, state.unread, entrance, { shown = null }, { room -> star?.let { onCalendar(it.id, room) } }) { star?.let { s -> onOpen(s.id, it) } }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun Sheet(onClose: () -> Unit, content: @Composable () -> Unit) = ModalBottomSheet(onClose, containerColor = colors.surface) { Box(Modifier.navigationBarsPadding()) { content() } }

@Composable
private fun RoomSheet(account: Account, app: CoroutineScope, star: Star?, id: String?, unread: Map<String, StarUnread>, entrance: Entrance, onClose: () -> Unit, onCalendar: (Channel) -> Unit, onChat: (Channel) -> Unit) {
    val room = star?.rooms?.firstOrNull { it.id == id } ?: return
    val stay by account.rooms.now.collectAsStateWithLifecycle()
    val knock by account.rooms.knock.collectAsStateWithLifecycle()
    // Брони бывают только в рабочей Звезде; гостю по ссылке сервер их не отдаёт.
    var bookings by remember(room.id) { mutableStateOf(emptyList<Booking>()) }
    var tuned by remember { mutableStateOf<Booking?>(null) }
    var asked by remember { mutableStateOf(0) }
    if (star.isWork && star.myRole != "visitor") LaunchedEffect(room.id, asked) {
        try { bookings = account.stars.bookings(star.id).filter { it.channelId == room.id } } catch (_: ApiException) {}
    }
    tuned?.let { b ->
        RemindSheet(b.title, b.startsAt, b.remind, Reminders.BOOKING, b.seriesId != null, app, { tuned = null }, Dates.MOSCOW) { value, scope -> account.stars.remind(star.id, b, value, scope); asked++ }
        return
    }
    val way = when {
        stay?.channelId == room.id -> Way.Inside
        star.isFull(room, account.myId) -> Way.Full
        star.opens(room, account.myId) -> Way.Open
        knock?.channelId == room.id -> Way.Knocking
        else -> Way.Knock
    }
    Sheet(onClose) {
        RoomBody(star, room, unread[room.id]?.count ?: 0, way, { onClose(); onChat(room) }, BookingsView(bookings, account.myId, star.isAdmin) { tuned = it }, onCalendar.takeIf { RoomDays.bookable(star, room) }?.let { { onClose(); it(room) } }) {
            when (way) { Way.Knock -> { onClose(); entrance.knock(star.id, room.id) }; Way.Knocking -> account.rooms.cancelKnock(); else -> { onClose(); entrance.enter(star.id, room.id) } }
        }
    }
}

/** «Кабинет» и то, что из него открывается. */
@Composable
private fun CabinetRoute(
    account: Account, app: CoroutineScope, star: Star, unread: Map<String, StarUnread>, entrance: Entrance, scroll: LazyListState,
    onChat: (Channel) -> Unit, onCalendar: (Channel) -> Unit, onSetup: (channelId: String) -> Unit, onPupil: () -> Unit, onShare: (String) -> Unit,
) {
    FollowGuide(account, star)
    val guides by account.guides.all.collectAsStateWithLifecycle()
    val stay by account.rooms.now.collectAsStateWithLifecycle()
    val guide = guides[star.id]
    var shown by rememberSaveable { mutableStateOf<String?>(null) }
    var deciding by rememberSaveable { mutableStateOf<String?>(null) }
    var linking by remember { mutableStateOf(false) }
    val view = CabinetView(star, guide, stay?.takeIf { it.starId == star.id }?.channelId, unread.mapValues { it.value.count })
    Cabinet(view, object : CabinetActs {
        override fun enter(channelId: String) = entrance.enter(star.id, channelId)
        override fun decide(entry: QueueEntry) { deciding = entry.id }
        override fun room(room: Channel) { shown = room.id }
        override fun link() { linking = true }
        override fun add() = onPupil()
    }, scroll)
    if (guide != null) deciding?.let { DecideSheet(account, app, star, guide, it, view.here, entrance) { deciding = null } }
    if (guide != null && linking) GuideLinkSheet(account, app, star, guide, { linking = false }, onShare)
    star.rooms.firstOrNull { it.id == shown }?.let { room ->
        fun then(go: () -> Unit) = { shown = null; go() }
        Sheet({ shown = null }) { GuideRoomBody(view, room, then { entrance.enter(star.id, room.id) }, then { onChat(room) }, then { onCalendar(room) }, then { onSetup(room.id) }) }
    }
}

@Composable
fun StarsScreen(state: StarsState, act: StarsActs, cabinet: @Composable (Star, LazyListState) -> Unit = { _, _ -> }) = Column(Modifier.fillMaxSize()) {
    Box(Modifier.weight(1f)) {
        val star = state.star
        when {
            state.list?.isEmpty() == true -> Centered {
                Planet("пусто", 96.dp, true)
                Text("Здесь будут ваши Звёзды", fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
                Hint("Звезда — общее место команды: Комнаты для разговоров и Спутники для переписки.", center = true)
                state.teachers.take(3).forEach { t -> SecondButton("Учитель: ${t.teacher}", { act.visit(t) }) }
                MainButton("Создать Звезду", act::newStar)
                SecondButton("Вступить по ссылке", act::joinStar)
            }
            star == null -> Centered { if (state.error == null) CircularProgressIndicator(Modifier.size(32.dp), colors.accent, 3.dp) else Hint(state.error, center = true) }
            else -> Column(Modifier.fillMaxSize().statusBarsPadding()) {
                Header(state, star, act)
                // Другая Звезда открывается с начала, а не там, где пролистали прежнюю.
                key(star.id) {
                    val list = rememberLazyListState()
                    Box(Modifier.fillMaxSize()) { if (star.isGuide) cabinet(star, list) else Content(state, star, act, list); TopFade(list::scrolled) }
                }
            }
        }
    }
    BottomMenu(Tab.Stars, state.chatsUnread, act::tab)
}

@Composable
private fun Header(state: StarsState, star: Star, act: StarsActs) = Row(Modifier.fillMaxWidth().heightIn(min = 72.dp).padding(start = 8.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
    val many = state.list.orEmpty().size > 1
    Row(
        Modifier.weight(1f).clip(RoundedCornerShape(16.dp)).clickable(onClickLabel = "Выбрать Звезду", role = Role.Button, onClick = act::pickStar).padding(8.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        StarFace(star.name, star.id, star.avatarUrl, 44.dp)
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(star.name, Modifier.weight(1f, fill = false), fontSize = 19.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Icon(Icons.Down, null, Modifier.size(18.dp), colors.muted)
            }
            Text(if (state.connected && star.isGuide) "Кабинет" else if (state.connected) "${star.members.size} ${plural(star.members.size, "участник", "участника", "участников")}" else "соединяемся…", color = colors.muted, fontSize = 13.sp, lineHeight = 17.sp)
        }
        // В другой Звезде что-то новое: иначе об этом не узнать, не открыв список.
        if (many && state.unread.values.any { it.starId != star.id && it.count > 0 }) Box(Modifier.size(9.dp).background(colors.online, CircleShape).semantics { contentDescription = "Новое в другой Звезде" })
    }
    state.silent?.let { IconAction(if (it) Icons.BellOff else Icons.Bell, "О чём уведомлять", act::notices, tint = if (it) colors.accentText else colors.text) }
    // В «Путеводной» участник один, а ученики — в «Кабинете».
    if (!star.isGuide) IconAction(Icons.People, "Участники", act::people)
}

@Composable
private fun Content(state: StarsState, star: Star, act: StarsActs, list: LazyListState) = LazyColumn(Modifier.fillMaxSize(), list, contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    // Позвать людей в новую Звезду — первое, что в ней нужно.
    if (star.members.size == 1 && star.canInvite) item("alone") {
        Column(Modifier.fillMaxWidth().clip(CardShape).background(colors.surface).padding(16.dp), Arrangement.spacedBy(12.dp)) {
            Text("Пока здесь только вы", fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
            SecondButton("Пригласить людей", act::invite)
        }
    }
    if (star.satellites.isNotEmpty() || star.canBuild) item("chats") {
        Section("Чаты", Icons.Chats, "chats", star, state, act, "Новый Спутник".takeIf { star.canBuild }, { act.build(false) }, fresh = star.satellites.any { (state.unread[it.id]?.count ?: 0) > 0 }) {
            star.satellites.forEach { SatelliteRow(it, state.unread[it.id], it.id in state.quiet) { act.open(it) } }
            if (star.satellites.isEmpty()) Hint("Спутников пока нет", Modifier.padding(horizontal = 16.dp, vertical = 12.dp))
        }
    }
    if (star.isWork) item("tasks") { SectionLink("Задачи", Icons.Tasks, act::tasks) }
    if (star.stargazer) item("stargazer") { SectionLink("Звездочёт", Icons.Stargazer, act::stargazer) }
    if (star.rooms.isNotEmpty() || star.floors.size > 1 || star.canBuild) item("rooms") {
        val people = star.rooms.sumOf { star.people(it).size }
        val add = (if (star.isWork) "Новая Комната" else "Новая Планета").takeIf { star.canBuild }
        Section(if (star.isWork) "Офис" else "Планеты", if (star.isWork) Icons.Office else Icons.Planet, "rooms", star, state, act, add, { act.build(true) }, people) {
            val floors = if (star.isWork) star.byFloor() else emptyList()
            if (floors.isEmpty()) {
                star.rooms.forEach { RoomRow(star, it) { act.room(it) } }
                if (star.rooms.isEmpty()) Hint(if (star.isWork) "Комнат пока нет" else "Планет пока нет", Modifier.padding(horizontal = 16.dp, vertical = 12.dp))
            } else Column(Modifier.padding(horizontal = 8.dp).padding(bottom = 2.dp), Arrangement.spacedBy(8.dp)) {
                // Единственный этаж сворачивать незачем.
                floors.forEach { (floor, rooms) -> FloorPlate(star, floor, rooms, floors.size > 1, floor?.id !in state.folded, act) }
            }
        }
    }
}

private val CardShape = RoundedCornerShape(24.dp)
private val PlateShape = RoundedCornerShape(16.dp)

/** Раздел Звезды карточкой: крупное название, под ним содержимое. */
@Composable
private fun Section(
    title: String, icon: ImageVector, key: String, star: Star, state: StarsState, act: StarsActs, addLabel: String?, onAdd: () -> Unit, people: Int = 0, fresh: Boolean = false,
    content: @Composable () -> Unit,
) {
    val id = "${star.id}/$key"
    val open = id !in state.folded
    Column(Modifier.fillMaxWidth().clip(CardShape).background(colors.surface).border(1.dp, colors.line, CardShape).padding(bottom = if (open) 8.dp else 0.dp)) {
        Row(Modifier.padding(end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier.weight(1f).clickable(onClickLabel = if (open) "Свернуть" else "Развернуть", role = Role.Button) { act.fold(id) }.semantics { heading() }.heightIn(min = 56.dp).padding(start = 16.dp, end = 8.dp),
                Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
            ) {
                Icon(icon, null, Modifier.size(23.dp), colors.accentText)
                Text(title, Modifier.weight(1f), fontSize = 19.sp, lineHeight = 24.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (!open && fresh) Box(Modifier.size(9.dp).background(colors.online, CircleShape).semantics { contentDescription = "Есть непрочитанное" })
                if (!open && people > 0) Headcount(people)
                Icon(Icons.Down, null, Modifier.size(20.dp).rotate(if (open) 0f else -90f), colors.muted)
            }
            if (addLabel != null) IconAction(Icons.Attach, addLabel, onAdd, tint = colors.accentText)
        }
        if (open) content()
    }
}

/** Раздел, который открывается своим экраном. */
@Composable
private fun SectionLink(title: String, icon: ImageVector, onClick: () -> Unit) = Row(
    Modifier.fillMaxWidth().clip(CardShape).background(colors.surface).border(1.dp, colors.line, CardShape).clickable(role = Role.Button, onClick = onClick).heightIn(min = 56.dp).padding(horizontal = 16.dp),
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    Icon(icon, null, Modifier.size(23.dp), colors.accentText)
    Text(title, Modifier.weight(1f), fontSize = 19.sp, lineHeight = 24.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

/** Этаж плашкой внутри «Офиса»: цветная шапка, под ней его Комнаты. */
@Composable
private fun FloorPlate(star: Star, floor: Floor?, rooms: List<Channel>, foldable: Boolean, unfolded: Boolean, act: StarsActs) {
    val open = !foldable || floor == null || unfolded
    Column(Modifier.fillMaxWidth().clip(PlateShape).background(colors.surfaceHigh)) {
        Row(Modifier.background(colors.selected), verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier.weight(1f).then(if (foldable && floor != null) Modifier.clickable(onClickLabel = if (open) "Свернуть этаж" else "Развернуть этаж", role = Role.Button) { act.fold(floor.id) } else Modifier)
                    .heightIn(min = 48.dp).padding(horizontal = 14.dp),
                Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
            ) {
                if (foldable && floor != null) Icon(Icons.Down, null, Modifier.size(17.dp).rotate(if (open) 0f else -90f), colors.onSelected)
                Text(floor?.name ?: "Без этажа", Modifier.weight(1f), colors.onSelected, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val people = rooms.sumOf { star.people(it).size }
                if (people > 0) Headcount(people) else if (!open) Text("${rooms.size}", color = colors.onSelected, fontSize = 14.sp)
            }
            if (star.canBuild && floor != null) IconAction(Icons.Attach, "Новая Комната: ${floor.name}", { act.buildOn(floor) }, tint = colors.onSelected)
        }
        if (open) {
            rooms.forEach { RoomRow(star, it) { act.room(it) } }
            if (rooms.isEmpty()) Hint("На этом этаже пока нет Комнат", Modifier.padding(horizontal = 14.dp, vertical = 12.dp))
        }
    }
}

@Composable
private fun Headcount(people: Int) = Row(Modifier.semantics(true) { contentDescription = "людей: $people" }, Arrangement.spacedBy(3.dp), Alignment.CenterVertically) {
    Icon(Icons.Person, null, Modifier.size(14.dp), colors.online)
    Text("$people", color = colors.online, fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold)
}

@Composable
private fun RoomRow(star: Star, room: Channel, onClick: () -> Unit) {
    val people = star.people(room)
    Column(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 14.dp, vertical = 6.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            Planet(room.id, 38.dp, people.isNotEmpty())
            Column(Modifier.weight(1f)) {
                Text(room.name, fontSize = 16.sp, lineHeight = 21.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(seats(room, people.size), color = if (people.isEmpty()) colors.muted else colors.online, fontSize = 13.sp, lineHeight = 17.sp)
            }
            if (room.access != "open") Icon(Icons.Lock, if (room.access == "personal") "Кабинет" else "По приглашениям", Modifier.size(17.dp), colors.muted)
        }
        if (people.isNotEmpty()) Inside(star, people)
    }
}

/** Кто сидит в Комнате: по строке на человека, справа — поднятая рука, выключенные микрофон и звук. */
@Composable
private fun Inside(star: Star, people: List<Occupant>) = Column(Modifier.fillMaxWidth().padding(start = 64.dp, end = 14.dp, bottom = 8.dp)) {
    val (hidden, known) = people.partition { star.nameOf(it) == null }
    known.forEach { who ->
        val name = star.nameOf(who).orEmpty()
        Row(Modifier.fillMaxWidth().heightIn(min = 32.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
            Avatar(name, who.userId, star.faceOf(who), 24.dp)
            Text(name, Modifier.weight(1f), fontSize = 14.sp, lineHeight = 19.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (who.isGuest) Text("гость", color = colors.muted, fontSize = 13.sp)
            QuietMarks(who)
        }
    }
    if (hidden.isNotEmpty()) Row(Modifier.fillMaxWidth().heightIn(min = 32.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
        Box(Modifier.size(24.dp).background(colors.surfaceHigh, CircleShape), Alignment.Center) { Icon(Icons.Person, null, Modifier.size(13.dp), colors.muted) }
        Text(if (known.isEmpty()) "Кто внутри, скрыто" else "и ещё ${hidden.size}, скрыто", color = colors.muted, fontSize = 14.sp, lineHeight = 19.sp)
    }
}

private fun seats(room: Channel, inside: Int) = if (room.capacity == null) "$inside ${plural(inside, "человек", "человека", "человек")}" else "$inside из ${room.capacity}"

@Composable
private fun SatelliteRow(channel: Channel, unread: StarUnread?, quiet: Boolean, onClick: () -> Unit) = Row(
    Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 6.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
) {
    val fresh = (unread?.count ?: 0) > 0
    Icon(if (channel.announcement) Icons.Megaphone else Icons.Hash, null, Modifier.size(22.dp), if (fresh) colors.accentText else colors.muted)
    Column(Modifier.weight(1f)) {
        Text(channel.name, fontSize = 16.sp, lineHeight = 21.sp, fontWeight = if (fresh) FontWeight.SemiBold else FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        channel.sharedFrom?.let { Text("Из Звезды «${it.name}»", color = colors.muted, fontSize = 13.sp, lineHeight = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
    }
    if (quiet) Icon(Icons.BellOff, "Уведомления выключены", Modifier.size(17.dp), colors.muted)
    if ((unread?.mentions ?: 0) > 0) Text("@", Modifier.semantics { contentDescription = "Вас упомянули" }, colors.online, fontSize = 17.sp, fontWeight = FontWeight.Bold)
    if (fresh) Counter(unread!!.count)
}

/** Как попасть в Комнату. */
enum class Way { Open, Knock, Knocking, Full, Inside }

/** Кто в Комнате, вход и её чат. */
@Composable
fun RoomBody(star: Star, room: Channel, unread: Int, way: Way, onChat: () -> Unit, bookings: BookingsView? = null, onCalendar: (() -> Unit)? = null, onEnter: () -> Unit) = Column(Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
    val people = star.people(room)
    Row(Modifier.fillMaxWidth().padding(horizontal = 24.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
        Planet(room.id, 64.dp, people.isNotEmpty())
        Column(Modifier.weight(1f)) {
            Text(room.name, fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold)
            Text(
                listOfNotNull(seats(room, people.size), when (room.access) { "invite" -> "по приглашениям"; "personal" -> "кабинет"; "gathering" -> "сбор группы"; else -> if (room.listenOnly) "только слушать" else null }).joinToString(", "),
                color = if (people.isEmpty()) colors.muted else colors.online, fontSize = 14.sp, lineHeight = 19.sp,
            )
        }
        if (onCalendar != null) IconAction(Icons.Calendar, "Календарь броней", onCalendar, tint = colors.online)
    }
    LazyColumn(Modifier.weight(1f, fill = false).padding(vertical = 12.dp)) {
        if (people.isEmpty()) item { Hint("Сейчас здесь никого", Modifier.padding(horizontal = 24.dp, vertical = 8.dp)) }
        items(people, { it.userId }) { who ->
            Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 24.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
                val name = star.nameOf(who)
                if (name == null) Box(Modifier.size(40.dp).background(colors.surfaceHigh, CircleShape), Alignment.Center) { Icon(Icons.Person, null, Modifier.size(20.dp), colors.muted) }
                else Avatar(name, who.userId, star.faceOf(who), 40.dp)
                Text(name ?: "Имя скрыто", Modifier.weight(1f), if (name == null) colors.muted else colors.text, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (who.guestName != null) Text("гость", color = colors.muted, fontSize = 13.sp)
                QuietMarks(who)
            }
        }
        if (bookings != null) bookings(bookings)
    }
    Box(Modifier.padding(horizontal = 24.dp)) {
        MainButton(
            when (way) {
                Way.Open -> if (star.hasRooms) "Войти в Комнату" else "Отправиться на Планету"
                Way.Knock -> "Постучаться"
                Way.Knocking -> "Отменить стук"
                Way.Full -> if (star.hasRooms) "Комната заполнена" else "Планета заполнена"
                Way.Inside -> if (star.hasRooms) "Вернуться в Комнату" else "Вернуться на Планету"
            }, onEnter, enabled = way != Way.Full,
        )
    }
    if (!room.isLobby) Box(Modifier.padding(horizontal = 24.dp, vertical = 10.dp)) {
        val chat = if (star.hasRooms) "Чат Комнаты" else "Чат Планеты"
        SecondButton(if (unread > 0) "$chat, новых: $unread" else chat, onChat)
    }
}

@Composable
internal fun StarPicker(list: List<StarInfo>, chosen: String?, unread: Map<String, StarUnread>, teachers: List<SavedVisit>, onVisit: (SavedVisit) -> Unit, onNew: () -> Unit, onJoin: () -> Unit, onPick: (String) -> Unit) = LazyColumn(Modifier.selectableGroup(), contentPadding = PaddingValues(bottom = 12.dp)) {
    item { Text("Ваши Звёзды", Modifier.padding(horizontal = 24.dp, vertical = 8.dp), fontSize = 20.sp, fontWeight = FontWeight.SemiBold) }
    items(list, { it.id }) { star ->
        Row(
            Modifier.fillMaxWidth().selectable(star.id == chosen, role = Role.RadioButton) { onPick(star.id) }.heightIn(min = 64.dp).padding(horizontal = 24.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
        ) {
            StarFace(star.name, star.id, star.avatarUrl, 44.dp)
            Column(Modifier.weight(1f)) {
                Text(star.name, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(when { star.isGuide -> "Путеводная"; star.kind == "work" -> "Работа"; else -> "Игры" }, color = colors.muted, fontSize = 13.sp)
            }
            val fresh = unread.values.sumOf { if (it.starId == star.id) it.count else 0 }
            if (fresh > 0) Counter(fresh)
            if (star.id == chosen) Icon(Icons.Check, null, tint = colors.accentText)
        }
    }
    if (teachers.isNotEmpty()) item("teachers") { Text("Ваши учителя", Modifier.padding(horizontal = 24.dp).padding(top = 16.dp, bottom = 8.dp), fontSize = 20.sp, fontWeight = FontWeight.SemiBold) }
    items(teachers, { "visit-${it.starId}" }) { t ->
        Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { onVisit(t) }.heightIn(min = 64.dp).padding(horizontal = 24.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
            StarFace(t.starName, t.starId, null, 44.dp)
            Column(Modifier.weight(1f)) {
                Text(t.teacher, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(t.starName, color = colors.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
    item("more") {
        Column(Modifier.padding(horizontal = 24.dp).padding(top = 12.dp), Arrangement.spacedBy(10.dp)) {
            SecondButton("Создать Звезду", onNew)
            SecondButton("Вступить по ссылке", onJoin)
        }
    }
}

@Composable
private fun Members(star: Star, presence: Map<String, Presence>, onInvite: () -> Unit) = LazyColumn(contentPadding = PaddingValues(bottom = 12.dp)) {
    item { Text("Участники", Modifier.padding(horizontal = 24.dp, vertical = 8.dp), fontSize = 20.sp, fontWeight = FontWeight.SemiBold) }
    if (star.canInvite) item("invite") { SecondButton("Пригласить в Звезду", onInvite, Modifier.padding(horizontal = 24.dp, vertical = 8.dp)) }
    items(star.members, { it.user.id }) { m ->
        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 24.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
            Avatar(m.user.title, m.user.id, m.user.avatarUrl, 42.dp, online = presence[m.user.id]?.online == true, behind = colors.surface)
            Text(m.user.title, Modifier.weight(1f), fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val role = when (m.role) { "owner" -> "владелец"; "admin" -> "админ"; "moderator" -> "модератор"; else -> null }
            if (role != null) Text(role, color = colors.muted, fontSize = 13.sp)
        }
    }
}

/** У человека в Комнате поднята рука, выключены микрофон или звук. Всё как обычно — ничего. */
@Composable
private fun QuietMarks(who: Occupant) {
    if (who.mute || who.soundOff || who.hand == true) Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        if (who.hand == true) HandMark(22.dp)
        if (who.mute) Icon(Icons.MicOff, if (who.silenced) "Микрофон выключил модератор" else "Микрофон выключен", Modifier.size(18.dp), colors.danger)
        if (who.soundOff) Icon(Icons.SoundOff, "Звук выключен", Modifier.size(18.dp), colors.danger)
    }
}

@Composable
fun StarFace(name: String, id: String, path: String?, size: Dp) = Box(Modifier.size(size).clip(RoundedCornerShape(size * 0.28f)).background(colors.button), Alignment.Center) {
    val pictures = LocalPictures.current
    var image by remember(path) { mutableStateOf(path?.let(pictures::cachedAvatar)) }
    LaunchedEffect(path) { if (path != null && image == null) image = (pictures.avatar(path) as? Picture.Ready)?.image }
    image?.let { Image(it, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
        ?: Text(initials(name), color = colors.buttonText, fontSize = (size.value * 0.34f).sp, fontWeight = FontWeight.Bold)
}

private val PLANETS = listOf(Color(0xFF8B4DFF), Color(0xFF1F9E86), Color(0xFFD63B80), Color(0xFF2F7BFF), Color(0xFFD9772B))

/** Комната — планета с кольцом. Пустая — тусклая. */
@Composable
fun Planet(id: String, size: Dp, lit: Boolean) {
    val own = PLANETS[(id.hashCode() and Int.MAX_VALUE) % PLANETS.size]
    val base = if (lit) own else lerp(own, colors.background, 0.45f)
    val light = lerp(base, Color.White, if (lit) 0.55f else 0.2f)
    val dark = lerp(base, Color.Black, 0.55f)
    Canvas(Modifier.size(size, size * 0.72f)) {
        val radius = this.size.height * 0.46f
        val ring = Size(this.size.width * 0.98f, this.size.height * 0.34f)
        val corner = Offset(center.x - ring.width / 2, center.y - ring.height / 2)
        val line = Stroke(this.size.height * 0.05f)
        rotate(-16f) {
            drawArc(light.copy(alpha = 0.55f), 180f, 180f, false, corner, ring, style = line)
            drawCircle(Brush.radialGradient(listOf(light, base, dark), center - Offset(radius * 0.4f, radius * 0.4f), radius * 1.7f), radius)
            drawArc(light, 0f, 180f, false, corner, ring, style = line)
        }
    }
}

internal fun plural(n: Int, one: String, few: String, many: String) = when {
    n % 100 in 11..14 -> many
    n % 10 == 1 -> one
    n % 10 in 2..4 -> few
    else -> many
}
