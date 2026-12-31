package ru.quazarmsg.next.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale
import kotlin.math.cos
import kotlin.math.sin
import kotlin.time.Clock
import kotlin.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.star.Booking
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.Reminders
import ru.quazarmsg.core.star.RoomDays
import ru.quazarmsg.core.star.Slot
import ru.quazarmsg.core.star.Span
import ru.quazarmsg.core.star.Star

private val RU = Locale.forLanguageTag("ru")
private val WEEKDAYS = listOf("Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс")
private val HOUR = 60.dp

enum class CalendarMode(val title: String) { Day("День"), Week("Неделя"), Month("Месяц") }

/** «Среда, 23 декабря». */
internal fun dayTitle(day: Long): String = LocalDate.ofEpochDay(day).format(DateTimeFormatter.ofPattern("EEEE, d MMMM", RU)).replaceFirstChar(Char::uppercase)

private fun weekTitle(week: List<Long>): String {
    val from = LocalDate.ofEpochDay(week.first())
    val to = LocalDate.ofEpochDay(week.last())
    val short = DateTimeFormatter.ofPattern("d MMM", RU)
    return if (from.month == to.month) "${from.dayOfMonth}–${to.format(DateTimeFormatter.ofPattern("d MMMM", RU))}" else "${from.format(short)} – ${to.format(short)}"
}

private fun monthTitle(day: Long) = LocalDate.ofEpochDay(day).let { "${it.month.getDisplayName(TextStyle.FULL_STANDALONE, RU).replaceFirstChar(Char::uppercase)} ${it.year}" }

/** Недели месяца целиком — с хвостами соседних. */
private fun monthDays(day: Long): List<Long> {
    val first = LocalDate.ofEpochDay(day).withDayOfMonth(1)
    return (RoomDays.week(first.toEpochDay()).first()..RoomDays.week(first.plusMonths(1).toEpochDay() - 1).last()).toList()
}

/** bookings — брони этой Комнаты за показанные дни, null — ещё грузим; busy — Комнаты, занятые прямо сейчас. */
class CalendarView(
    val star: Star, val room: Channel, val myId: String, val day: Long, val mode: CalendarMode, val now: Instant,
    val bookings: List<Booking>?, val busy: Set<String> = emptySet(), val error: String? = null,
    /** Встречи в других Комнатах, если они мешают: в «Путеводной» учитель один на все. */
    val elsewhere: List<Booking> = emptyList(),
) {
    val today = RoomDays.day(now)
    fun slots(day: Long) = RoomDays.slots(bookings.orEmpty(), day)
    /** Когда бронировать уже нельзя. */
    fun taken(day: Long) = RoomDays.slots(bookings.orEmpty() + elsewhere, day)
    fun author(b: Booking) = if (b.createdBy == myId) "Вы" else star.members.firstOrNull { it.user.id == b.createdBy }?.user?.title ?: "бывший участник"
    fun live(b: Booking) = b.starts.let { it != null && it <= now } && !past(b)
    fun past(b: Booking) = b.ends.let { it != null && it <= now }
}

interface CalendarActs {
    fun back()
    fun room(id: String)
    fun day(day: Long)
    fun mode(mode: CalendarMode)
    fun show(booking: Booking)
    /** null — время подберём сами. */
    fun book(day: Long, span: Span?)
}

@Composable
fun CalendarRoute(account: Account, starId: String, roomId: String, app: CoroutineScope, onBack: () -> Unit) {
    val stars = account.stars
    val all by stars.stars.collectAsStateWithLifecycle()
    val star = all[starId]
    var shownRoom by rememberSaveable { mutableStateOf(roomId) }
    val room = star?.rooms?.firstOrNull { it.id == shownRoom && RoomDays.bookable(star, it) } ?: return LaunchedEffect(Unit) { onBack() }
    val now by produceState(Clock.System.now()) { while (true) { delay(20_000); value = Clock.System.now() } }
    var day by rememberSaveable { mutableStateOf(RoomDays.day(now)) }
    var mode by rememberSaveable { mutableStateOf(CalendarMode.Week) }
    fun pickDay(value: Long) { day = value }
    fun pickMode(value: CalendarMode) { mode = value }
    var changes by remember { mutableIntStateOf(0) }
    val connected by account.connected.collectAsStateWithLifecycle()
    LaunchedEffect(starId) { stars.bookingsChanged.collect { if (it == starId) changes++ } }
    LaunchedEffect(connected) { if (connected) changes++ }

    val days = if (mode == CalendarMode.Month) monthDays(day) else RoomDays.week(day)
    val range = days.first() to days.last()
    var loaded by remember { mutableStateOf<Pair<Pair<Long, Long>, List<Booking>>?>(null) }
    var near by remember { mutableStateOf(emptyList<Booking>()) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(starId, range, changes) {
        try { loaded = range to stars.bookings(starId, RoomDays.instant(range.first, 0), RoomDays.instant(range.second, RoomDays.DAY)); error = null }
        catch (e: ApiException) { error = e.message }
    }
    // Точка «сейчас занята» у соседних Комнат — без оглядки на то, какие дни открыты.
    LaunchedEffect(changes) { try { near = stars.bookings(starId) } catch (_: ApiException) {} }

    var shown by remember { mutableStateOf<Booking?>(null) }
    var form by remember { mutableStateOf<BookingForm?>(null) }
    var tuned by remember { mutableStateOf<Booking?>(null) }
    var doomed by remember { mutableStateOf<Booking?>(null) }
    val list = loaded?.takeIf { it.first == range }?.second
    val view = CalendarView(star, room, account.myId, day, mode, now, list?.filter { it.channelId == room.id }, near.filter { b -> b.starts.let { it != null && it <= now } && b.ends.let { it != null && it > now } }.mapTo(HashSet()) { it.channelId }, error, if (star.isGuide) list.orEmpty().filter { it.channelId != room.id } else emptyList())
    CalendarScreen(view, object : CalendarActs {
        override fun back() = onBack()
        override fun room(id: String) { shownRoom = id }
        override fun day(day: Long) = pickDay(day)
        override fun mode(mode: CalendarMode) = pickMode(mode)
        override fun show(booking: Booking) { shown = booking }
        override fun book(day: Long, span: Span?) { form = BookingForm.new(view, day, span) }
    })
    shown?.let { b -> BookingSheet(view, list?.firstOrNull { it.id == b.id } ?: b, { shown = null }, { shown = null; form = BookingForm.of(it) }, { shown = null; tuned = it }) { shown = null; doomed = it } }
    form?.let { f -> BookingFormSheet(account, view, f, app) { form = null; changes++ } }
    tuned?.let { b -> RemindSheet(b.title, b.startsAt, b.remind, Reminders.BOOKING, b.seriesId != null, app, { tuned = null }, Dates.MOSCOW) { value, scope -> stars.remind(starId, b, value, scope); changes++ } }
    doomed?.let { b -> CancelSheet(account, starId, b, app) { doomed = null; changes++ } }
}

@Composable
fun CalendarScreen(view: CalendarView, act: CalendarActs) = Column(Modifier.fillMaxSize()) {
    TopBar(act::back, {
        Column {
            Title("Календарь", Modifier.semantics { contentDescription = "Календарь: ${view.room.name}" })
            Text("Время московское", color = colors.muted, fontSize = 13.sp, lineHeight = 17.sp)
        }
    })
    Rooms(view, act)
    val week = RoomDays.week(view.day)
    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        fun step(n: Long) = act.day(when (view.mode) {
            CalendarMode.Day -> view.day + n
            CalendarMode.Week -> view.day + n * 7
            CalendarMode.Month -> LocalDate.ofEpochDay(view.day).plusMonths(n).toEpochDay()
        })
        IconAction(Icons.Earlier, "Раньше", { step(-1) })
        Text(
            when (view.mode) { CalendarMode.Day -> dayTitle(view.day); CalendarMode.Week -> weekTitle(week); CalendarMode.Month -> monthTitle(view.day) },
            Modifier.weight(1f, fill = false).semantics { liveRegion = LiveRegionMode.Polite }, fontSize = 18.sp, lineHeight = 23.sp, fontWeight = FontWeight.SemiBold,
        )
        IconAction(Icons.Later, "Позже", { step(1) })
        if (view.day != view.today) LinkButton("Сегодня", { act.day(view.today) })
    }
    Modes(view.mode, act::mode)
    if (view.error != null) Hint(view.error, Modifier.padding(horizontal = 20.dp, vertical = 6.dp), color = colors.danger)
    Box(Modifier.weight(1f)) {
        when (view.mode) {
            CalendarMode.Week -> Column { Strip(view, week, false, act::day); Grid(view, act) }
            CalendarMode.Day -> DayPage(view, week, act)
            CalendarMode.Month -> Month(view) { act.day(it); act.mode(CalendarMode.Day) }
        }
    }
    Legend()
    Box(Modifier.navigationBarsPadding().padding(horizontal = 16.dp).padding(bottom = 10.dp)) { GreenButton("Забронировать", { act.book(view.day, null) }) }
}

/** Три вида в одной полосе: на узком телефоне с крупным шрифтом подписи остаются в одну строку. */
@Composable
private fun Modes(now: CalendarMode, onMode: (CalendarMode) -> Unit) = Row(
    Modifier.fillMaxWidth().padding(horizontal = 16.dp).background(colors.surfaceHigh, CircleShape).padding(3.dp).selectableGroup(),
) {
    val size = with(LocalDensity.current) { minOf(14.sp.toDp(), 18.dp).toSp() }
    CalendarMode.entries.forEach { m ->
        val on = m == now
        Box(Modifier.weight(1f).clip(CircleShape).background(if (on) colors.selected else Color.Transparent).selectable(on, role = Role.RadioButton) { onMode(m) }.heightIn(min = 44.dp), Alignment.Center) {
            Text(m.title, color = if (on) colors.onSelected else colors.muted, fontSize = size, fontWeight = FontWeight.SemiBold, maxLines = 1)
        }
    }
}

/** Главное действие календаря — зелёное, как свободное время в нём. */
@Composable
internal fun GreenButton(text: String, onClick: () -> Unit, enabled: Boolean = true, busy: Boolean = false) = Box(
    Modifier.fillMaxWidth().heightIn(min = 56.dp).alpha(if (enabled) 1f else 0.45f).clip(RoundedCornerShape(28.dp)).background(colors.online)
        .clickable(enabled && !busy, role = Role.Button, onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp), Alignment.Center,
) { Text(if (busy) "Сохраняем…" else text, color = colors.onOnline, fontWeight = FontWeight.SemiBold, fontSize = 17.sp, textAlign = TextAlign.Center) }

/** Соседние Комнаты: жёлтая точка — занята прямо сейчас, зелёная — свободна. */
@Composable
private fun Rooms(view: CalendarView, act: CalendarActs) = Row(Modifier.horizontalScroll(rememberScrollState()).selectableGroup().padding(horizontal = 16.dp), Arrangement.spacedBy(8.dp)) {
    val rooms = view.star.rooms.filter { RoomDays.bookable(view.star, it) }
    // Открытая Комната первой: иначе в большом офисе её не видно, пока не пролистаешь.
    (rooms.filter { it.id == view.room.id } + rooms.filter { it.id != view.room.id }).forEach { r ->
        val on = r.id == view.room.id
        Box(Modifier.heightIn(min = 48.dp).clip(CircleShape).selectable(on, role = Role.RadioButton) { act.room(r.id) }, Alignment.Center) {
            Row(
                Modifier.background(if (on) colors.online.copy(alpha = 0.14f) else Color.Transparent, CircleShape).border(1.dp, if (on) colors.online else colors.line, CircleShape).padding(horizontal = 14.dp, vertical = 8.dp),
                Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
            ) {
                val busy = r.id in view.busy
                Box(Modifier.size(8.dp).background(if (busy) EjectYellow else colors.online, CircleShape).semantics { contentDescription = if (busy) "Занята сейчас" else "Свободна сейчас" })
                Text(r.name, Modifier.widthIn(max = 220.dp), if (on) colors.text else colors.muted, fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
private fun tone(view: CalendarView, b: Booking) = if (view.live(b)) EjectYellow else if (b.of(view.myId)) colors.online else colors.accent

/** Дни недели: в «Неделе» — с точками встреч, в «Дне» — с маленькими циферблатами. */
@Composable
private fun Strip(view: CalendarView, week: List<Long>, dials: Boolean, onDay: (Long) -> Unit) = Row(Modifier.fillMaxWidth().selectableGroup().padding(horizontal = 10.dp, vertical = 6.dp)) {
    week.forEachIndexed { i, d ->
        val on = d == view.day
        val slots = view.slots(d)
        val shape = RoundedCornerShape(16.dp)
        Column(
            Modifier.weight(1f).clip(shape).background(if (on) colors.online.copy(alpha = 0.14f) else Color.Transparent).border(1.dp, if (on) colors.online else Color.Transparent, shape)
                .selectable(on, role = Role.RadioButton) { onDay(d) }.semantics { contentDescription = "${dayTitle(d)}, встреч: ${slots.size}" }.padding(vertical = 7.dp),
            Arrangement.spacedBy(3.dp), Alignment.CenterHorizontally,
        ) {
            Text(WEEKDAYS[i], Modifier.clearAndSetSemantics {}, colors.muted, fontSize = 12.sp, lineHeight = 15.sp, maxLines = 1)
            if (dials) Box(Modifier.fillMaxWidth().padding(horizontal = 2.dp).widthIn(max = 52.dp).aspectRatio(1f), Alignment.Center) { Dial(view, slots, d, RoomDays.WORK, false); DayNumber(d, d == view.today) }
            else {
                DayNumber(d, d == view.today)
                Row(Modifier.height(5.dp), Arrangement.spacedBy(3.dp)) { slots.take(3).forEach { Box(Modifier.size(5.dp).background(tone(view, it.booking), CircleShape)) } }
            }
        }
    }
}

@Composable
private fun DayNumber(day: Long, today: Boolean, muted: Boolean = false) = Box(Modifier.clearAndSetSemantics {}.background(if (today) colors.online else Color.Transparent, CircleShape).padding(horizontal = 5.dp, vertical = 1.dp)) {
    val size = with(LocalDensity.current) { minOf(15.sp.toDp(), 17.dp).toSp() }
    Text("${LocalDate.ofEpochDay(day).dayOfMonth}", color = if (today) colors.onOnline else if (muted) colors.muted else colors.text, fontSize = size, lineHeight = size * 1.25f, fontWeight = FontWeight.SemiBold, maxLines = 1, softWrap = false)
}

/** Сутки сеткой: нажали на свободное — час, подержали и потянули — сколько нужно. */
@Composable
private fun Grid(view: CalendarView, act: CalendarActs) {
    val slots = view.slots(view.day)
    val density = LocalDensity.current
    val hour = with(density) { HOUR.toPx() }
    val scroll = rememberScrollState()
    // Открываем на рабочем утре, а сегодня — рядом с «сейчас».
    LaunchedEffect(view.day, view.room.id) {
        val at = if (view.day == view.today) (RoomDays.minutes(view.now) - 90) else RoomDays.WORK.from - 15
        scroll.scrollTo((at.coerceAtLeast(0) / 60f * hour).toInt())
    }
    var draft by remember(view.day, view.room.id) { mutableStateOf<Span?>(null) }
    val fresh by rememberUpdatedState(view)
    val line = colors.line
    val shape = RoundedCornerShape(20.dp)
    Box(Modifier.fillMaxSize().padding(horizontal = 12.dp).clip(shape).background(colors.surface).border(1.dp, line, shape).verticalScroll(scroll)) {
        Row(Modifier.fillMaxWidth().height(HOUR * 24)) {
            val label = with(density) { minOf(12.sp.toDp(), 16.dp).toSp() }
            Column(Modifier.width(52.dp).clearAndSetSemantics {}) { repeat(24) { h -> Text(if (h == 0) "" else "$h:00", Modifier.fillMaxWidth().height(HOUR).offset(y = (-8).dp).padding(end = 8.dp), colors.muted, fontSize = label, lineHeight = label * 1.3f, textAlign = TextAlign.End, maxLines = 1) } }
            Box(
                Modifier.weight(1f).height(HOUR * 24).testTag("grid").drawBehind {
                    repeat(24) { drawLine(line, Offset(0f, it * hour), Offset(size.width, it * hour), 1f) }
                    drawLine(line, Offset.Zero, Offset(0f, size.height), 1f)
                }.pointerInput(view.day, view.room.id, view.bookings == null) {
                    fun minute(y: Float) = (y / hour * 60).toInt().coerceIn(0, RoomDays.DAY - 1)
                    if (fresh.bookings != null) detectTapGestures { p -> RoomDays.pick(fresh.slots(fresh.day), fresh.day, fresh.now, minute(p.y))?.let { act.book(fresh.day, it) } }
                }.pointerInput(view.day, view.room.id, view.bookings == null) {
                    fun minute(y: Float) = (y / hour * 60).toInt().coerceIn(0, RoomDays.DAY - 1)
                    var from = 0
                    if (fresh.bookings != null) detectDragGesturesAfterLongPress(
                        { p -> from = minute(p.y); draft = RoomDays.pick(fresh.slots(fresh.day), fresh.day, fresh.now, from) },
                        { draft?.let { act.book(fresh.day, it) }; draft = null }, { draft = null },
                    ) { change, _ -> change.consume(); if (draft != null) draft = RoomDays.pick(fresh.slots(fresh.day), fresh.day, fresh.now, from, minute(change.position.y)) }
                },
            ) {
                if (view.day == view.today) Box(Modifier.fillMaxWidth().offset(y = HOUR * (RoomDays.minutes(view.now) / 60f) - 1.dp).height(2.dp).background(EjectYellow))
                slots.forEach { Meeting(view, it) { act.show(it.booking) } }
                draft?.let { d ->
                    Box(Modifier.fillMaxWidth().offset(y = HOUR * (d.from / 60f)).height(HOUR * (d.length / 60f)).padding(horizontal = 4.dp, vertical = 1.dp).background(colors.online.copy(alpha = 0.18f), RoundedCornerShape(10.dp)).border(1.5.dp, colors.online, RoundedCornerShape(10.dp)), Alignment.Center) {
                        Text(RoomDays.clock(d), color = colors.online, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                    }
                }
            }
        }
        if (view.day == view.today) Box(
            Modifier.offset(x = 6.dp, y = HOUR * (RoomDays.minutes(view.now) / 60f) - 10.dp).height(20.dp).background(EjectYellow, CircleShape).padding(horizontal = 6.dp).semantics(true) { contentDescription = "Сейчас ${RoomDays.clock(RoomDays.minutes(view.now))}" }, Alignment.Center,
        ) { with(density) { Text(RoomDays.clock(RoomDays.minutes(view.now)), color = OnEjectYellow, fontSize = 12.dp.toSp(), lineHeight = 14.dp.toSp(), fontWeight = FontWeight.Bold, maxLines = 1) } }
    }
}

@Composable
private fun Meeting(view: CalendarView, slot: Slot, onClick: () -> Unit) {
    val b = slot.booking
    val tone = tone(view, b)
    val base = if (b.of(view.myId)) colors.online else colors.accent
    val shape = RoundedCornerShape(10.dp)
    val short = slot.span.length < 40
    Row(
        Modifier.fillMaxWidth().offset(y = HOUR * (slot.span.from / 60f)).height(HOUR * (slot.span.length / 60f)).padding(horizontal = 4.dp, vertical = 1.dp).alpha(if (view.past(b)) 0.55f else 1f)
            .clip(shape).background(colors.surface).background(base.copy(alpha = if (colors.dark) 0.28f else 0.16f)).border(if (view.live(b)) 2.dp else 0.dp, if (view.live(b)) EjectYellow else Color.Transparent, shape)
            .clickable(onClickLabel = "Открыть", role = Role.Button, onClick = onClick),
    ) {
        Box(Modifier.width(4.dp).height(HOUR * (slot.span.length / 60f)).background(tone))
        Column(Modifier.padding(horizontal = 8.dp, vertical = if (short) 0.dp else 5.dp)) {
            val times = RoomDays.clock(slot.span)
            Text(if (short) "${b.title}, $times" else b.title, fontSize = if (short) 12.sp else 14.sp, lineHeight = if (short) 14.sp else 18.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (!short) Text("$times · ${view.author(b)}", color = colors.muted, fontSize = 12.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** День «Орбитой»: циферблат, а под ним встречи и свободные окна. */
@Composable
private fun DayPage(view: CalendarView, week: List<Long>, act: CalendarActs) = Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 12.dp), Arrangement.spacedBy(10.dp)) {
    val slots = view.slots(view.day)
    val today = view.day == view.today
    val at = RoomDays.minutes(view.now)
    Strip(view, week, true, act::day)
    var night by rememberSaveable(view.day) { mutableStateOf(today && (at < RoomDays.WORK.from || at >= RoomDays.WORK.to)) }
    val window = if (night) Span(RoomDays.WORK.to, RoomDays.WORK.from) else RoomDays.WORK
    val shape = RoundedCornerShape(24.dp)
    Column(Modifier.fillMaxWidth().clip(shape).background(colors.surface).border(1.dp, colors.line, shape).padding(12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.widthIn(max = 340.dp).fillMaxWidth().aspectRatio(1f), Alignment.Center) {
            Dial(view, slots, view.day, window, true)
            Column(Modifier.fillMaxWidth(0.52f).semantics(true) { liveRegion = LiveRegionMode.Polite }, Arrangement.spacedBy(2.dp), Alignment.CenterHorizontally) {
                val (title, sub, next) = dayState(view, slots, at)
                Icon(Icons.Planet, null, Modifier.size(30.dp), colors.accentText)
                Text(title, fontSize = 22.sp, lineHeight = 27.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
                Text(sub, fontSize = 15.sp, lineHeight = 19.sp, textAlign = TextAlign.Center)
                if (next.isNotEmpty()) Text(next, color = colors.online, fontSize = 13.sp, lineHeight = 17.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
            }
        }
        val hidden = slots.count { if (night) it.span.to > RoomDays.WORK.from && it.span.from < RoomDays.WORK.to else it.span.from < RoomDays.WORK.from || it.span.to > RoomDays.WORK.to }
        LinkButton((if (night) "День, 8–20" else "Вечер и ночь") + if (hidden > 0) ", встреч: $hidden" else "", { night = !night })
    }
    val rows = (slots.map { it.span.from to it } + (if (view.bookings == null) emptyList() else RoomDays.free(slots, view.day, view.now)).map { it.from to it }).sortedBy { it.first }
    rows.forEach { (_, row) -> if (row is Slot) ListedMeeting(view, row) { act.show(row.booking) } else FreeTime(row as Span) { act.book(view.day, Span(row.from, minOf(row.from + 60, row.to))) } }
    if (rows.isEmpty() && view.bookings != null) Hint(if (view.day > view.today + RoomDays.AHEAD) "Бронировать можно на ${RoomDays.AHEAD} дней вперёд" else "Встреч нет", Modifier.fillMaxWidth().padding(12.dp), center = true)
}

/** Середина циферблата: главное, подробность и что дальше. */
private fun dayState(view: CalendarView, slots: List<Slot>, at: Int): Triple<String, String, String> {
    if (view.bookings == null) return Triple("…", "", "")
    if (view.day < view.today) return Triple("Прошло", if (slots.isEmpty()) "встреч не было" else "встреч: ${slots.size}", "")
    if (view.day > view.today) {
        if (RoomDays.openFrom(view.day, view.now) >= RoomDays.DAY) return Triple("Рано", "бронь за ${RoomDays.AHEAD} дней", "")
        if (slots.isEmpty()) return Triple("Свободна", "весь день", "")
        val free = RoomDays.free(slots, view.day, view.now).sumOf { it.length }
        return Triple(if (free > 0) "Есть места" else "Занята", "встреч: ${slots.size}", if (free > 0) "днём свободно ${RoomDays.duration(free)}" else "")
    }
    val live = slots.firstOrNull { it.span.from <= at && it.span.to > at }
        ?: return Triple("Свободна", slots.firstOrNull { it.span.from > at }?.let { "до ${RoomDays.clock(it.span.from)}" } ?: "до конца дня", "")
    // Встречи встык — одна сплошная занятость.
    val end = slots.fold(live.span.to) { end, x -> if (x.span.from <= end) maxOf(end, x.span.to) else end }
    val next = slots.firstOrNull { it.span.from >= end }
    return Triple("Занята", "до ${RoomDays.clock(end)}", if (end >= RoomDays.DAY) "" else if (next == null) "потом свободна" else "потом свободна ${RoomDays.duration(next.span.from - end)}")
}

/** Полсуток кругом, как на обычных часах: 12 наверху. window от большего к меньшему — через полночь. */
@Composable
private fun Dial(view: CalendarView, slots: List<Slot>, day: Long, window: Span, big: Boolean) {
    val track = if (colors.dark) Color.White.copy(alpha = 0.10f) else colors.text.copy(alpha = 0.10f)
    val parts = if (window.from < window.to) listOf(window) else listOf(Span(0, window.to), Span(window.from, RoomDays.DAY))
    val arcs = slots.flatMap { s -> parts.mapNotNull { p -> Span(maxOf(p.from, s.span.from), minOf(p.to, s.span.to)).takeIf { it.length > 0 }?.let { it to tone(view, s.booking).copy(alpha = if (view.past(s.booking)) 0.45f else 1f) } } }
    val at = RoomDays.minutes(view.now)
    val hand = if (day == view.today && parts.any { at >= it.from && at < it.to }) at else null
    val handColor = colors.text
    Box(Modifier.fillMaxSize(), Alignment.Center) {
        Canvas(Modifier.fillMaxSize().padding(if (big) 26.dp else 2.dp)) {
            val wide = if (big) 20.dp.toPx() else 4.dp.toPx()
            val side = Size(size.width - wide, size.height - wide)
            val corner = Offset(wide / 2, wide / 2)
            drawCircle(track, side.width / 2, style = Stroke(wide))
            arcs.forEach { (s, color) -> drawArc(color, s.from / 2f - 90, maxOf(s.length / 2f - (if (big) 0.8f else 2f), 2f), false, corner, side, style = Stroke(wide)) }
            if (hand != null) {
                val angle = Math.toRadians(hand / 2.0 - 90)
                val way = Offset(cos(angle).toFloat(), sin(angle).toFloat())
                drawLine(handColor, center + way * (size.width / 2 - wide * 1.45f), center + way * (size.width / 2 + wide * 0.3f), if (big) 3.dp.toPx() else 1.5.dp.toPx(), StrokeCap.Round)
            }
        }
        if (big) BoxWithConstraints(Modifier.fillMaxSize().clearAndSetSemantics {}, Alignment.Center) {
            val radius = maxWidth / 2 - 11.dp
            val label = with(LocalDensity.current) { minOf(12.sp.toDp(), 14.dp).toSp() }
            repeat(12) { i ->
                val angle = Math.toRadians(i * 30.0 - 90)
                val h = i + if (window == RoomDays.WORK) (if (i < 8) 12 else 0) else (if (i < 8) 0 else 12)
                Text(if (i == 8) (if (window == RoomDays.WORK) "8·20" else "20·8") else "$h", Modifier.offset(radius * cos(angle).toFloat(), radius * sin(angle).toFloat()), colors.muted, fontSize = label, maxLines = 1)
            }
        }
    }
}

@Composable
private fun ListedMeeting(view: CalendarView, slot: Slot, onClick: () -> Unit) {
    val b = slot.booking
    val shape = RoundedCornerShape(16.dp)
    val base = if (b.of(view.myId)) colors.online else colors.accent
    Row(
        Modifier.fillMaxWidth().alpha(if (view.past(b)) 0.55f else 1f).clip(shape).background(base.copy(alpha = if (colors.dark) 0.20f else 0.12f))
            .border(if (view.live(b)) 2.dp else 1.dp, if (view.live(b)) EjectYellow else colors.line, shape).clickable(role = Role.Button, onClick = onClick).heightIn(min = 60.dp).padding(horizontal = 16.dp, vertical = 9.dp),
        Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
    ) {
        Column { Text(RoomDays.clock(slot.span.from), fontSize = 15.sp, lineHeight = 19.sp, fontWeight = FontWeight.SemiBold); Text(RoomDays.clock(slot.span.to), color = colors.muted, fontSize = 13.sp, lineHeight = 17.sp) }
        Column(Modifier.weight(1f)) {
            Text(b.title, fontSize = 16.sp, lineHeight = 21.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Hint(listOfNotNull(if (view.live(b)) "Идёт сейчас" else null, view.author(b), if (b.seriesId != null) "повторяется" else null).joinToString(" · "))
        }
    }
}

@Composable
private fun FreeTime(span: Span, onClick: () -> Unit) {
    val shape = RoundedCornerShape(16.dp)
    Row(Modifier.fillMaxWidth().clip(shape).border(1.dp, colors.online.copy(alpha = 0.55f), shape).clickable(onClickLabel = "Забронировать", role = Role.Button, onClick = onClick).heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
        Text("${RoomDays.clock(span)}, свободно ${RoomDays.duration(span.length)}", Modifier.weight(1f), colors.online, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold)
        Icon(Icons.Attach, null, Modifier.size(20.dp), colors.online)
    }
}

@Composable
private fun Month(view: CalendarView, onDay: (Long) -> Unit) = Column(Modifier.fillMaxSize().padding(horizontal = 12.dp).padding(top = 6.dp)) {
    val month = LocalDate.ofEpochDay(view.day).month
    val shape = RoundedCornerShape(20.dp)
    Row { WEEKDAYS.forEach { Text(it, Modifier.weight(1f).padding(bottom = 6.dp).clearAndSetSemantics {}, colors.muted, fontSize = 13.sp, textAlign = TextAlign.Center, maxLines = 1) } }
    BoxWithConstraints(Modifier.weight(1f).clip(shape).background(colors.surface).border(1.dp, colors.line, shape)) { val weeks = monthDays(view.day).chunked(7); val tall = maxOf(maxHeight / weeks.size - 1.dp, 64.dp); Column(Modifier.verticalScroll(rememberScrollState())) {
        weeks.forEachIndexed { i, week ->
            if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(colors.line))
            Row(Modifier.fillMaxWidth()) {
                week.forEach { d ->
                    val slots = view.slots(d)
                    Column(
                        Modifier.weight(1f).heightIn(min = tall).clickable(role = Role.Button) { onDay(d) }.semantics { contentDescription = "${dayTitle(d)}, встреч: ${slots.size}" }.padding(horizontal = 3.dp, vertical = 6.dp),
                        Arrangement.spacedBy(3.dp), Alignment.CenterHorizontally,
                    ) {
                        DayNumber(d, d == view.today, LocalDate.ofEpochDay(d).month != month)
                        slots.take(3).forEach { Box(Modifier.fillMaxWidth().height(5.dp).alpha(if (view.past(it.booking)) 0.45f else 1f).background(tone(view, it.booking), CircleShape)) }
                        if (slots.size > 3) Text("+${slots.size - 3}", Modifier.clearAndSetSemantics {}, colors.muted, fontSize = 11.sp, lineHeight = 13.sp, maxLines = 1)
                    }
                }
            }
        }
    } }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Legend() = FlowRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(12.dp), Arrangement.spacedBy(2.dp)) {
    listOf(colors.online to "Мои", colors.accent to "Коллег", EjectYellow to "Идёт сейчас").forEach { (color, text) ->
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) { Box(Modifier.size(9.dp).background(color, CircleShape)); Text(text, color = colors.muted, fontSize = 12.sp) }
    }
}
