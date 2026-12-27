package ru.quazarmsg.next.ui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.call.Call
import ru.quazarmsg.core.call.CallPhase
import ru.quazarmsg.core.call.Lost
import ru.quazarmsg.core.call.Voices
import ru.quazarmsg.core.room.Rooms
import kotlin.math.roundToInt
import kotlin.time.Clock
import kotlin.time.Duration
import kotlin.time.Instant

data class CallView(val call: Call, val name: String, val face: String?, val me: User, val speaker: Boolean = false)

/** Нарисовать видео: своё или собеседника. */
typealias Films = @Composable (mine: Boolean, fit: Fit, modifier: Modifier) -> Unit

interface CallActs {
    fun accept(camera: Boolean = false)
    fun hangUp()
    /** Отклонить и ответить сообщением. */
    fun reply(text: String)
    fun mute(on: Boolean)
    fun camera(on: Boolean)
    fun flip()
    fun speaker(on: Boolean)
    fun chat()
    fun again()
    fun minimize()
}

/** Слова — как на сайте (web/src/components/CallOverlay.tsx, QUICK_REPLIES). */
private val REPLIES = listOf(
    "Перезвоню через 10 мин" to "Не могу говорить, перезвоню через 10 минут",
    "Не могу, напиши" to "Не могу говорить, напиши, пожалуйста",
    "На встрече" to "Я на встрече, перезвоню позже",
)

internal val EndRed = Color(0xFFDC2F4B)
internal const val SPEAKS = Rooms.SPEAKS

/**
 * Личный звонок — «Двойная звезда»: собеседник и вы на общей орбите, у говорящего вспыхивает зелёная корона.
 * Всегда в тёмном виде, как космос.
 */
@Composable
fun CallScreen(view: CallView, voices: StateFlow<Voices>, act: CallActs, film: Films) = Box(Modifier.fillMaxSize().sky(60)) {
    when (view.call.phase) {
        CallPhase.Incoming -> Incoming(view, act)
        CallPhase.Ended -> Ended(view, act)
        else -> Talk(view, voices, act, film)
    }
}

@Composable
private fun Talk(view: CallView, voices: StateFlow<Voices>, act: CallActs, film: Films) = Box(Modifier.fillMaxSize()) {
    val call = view.call
    val levels by voices.collectAsStateWithLifecycle()
    // Касание убирает кнопки, чтобы не мешали смотреть. Без картинки они нужны всегда.
    var bare by remember(call.seen) { mutableStateOf(false) }
    if (call.seen) Zoomable(Modifier.fillMaxSize().background(Color.Black).semantics { contentDescription = if (call.peerScreen) "Экран собеседника" else "Видео собеседника" }, onTap = { bare = !bare }) { zoom ->
        film(false, if (call.peerScreen) Fit.Whole else Fit.Near, Modifier.fillMaxSize().then(zoom).alpha(if (call.lost != null) 0.45f else 1f))
    }
    Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
        if (!bare) Head(view, levels, act)
        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (!call.seen) Pair(view, levels, act, film)
            else if (call.camera) Box(Modifier.align(Alignment.BottomEnd).padding(12.dp).size(108.dp, 152.dp).clip(RoundedCornerShape(20.dp)).background(colors.surface).border(1.dp, colors.line, RoundedCornerShape(20.dp))) {
                film(true, Fit.Fill, Modifier.fillMaxSize())
                FlipCamera(act::flip, Modifier.align(Alignment.BottomEnd))
            }
        }
        if (call.lost != null) LostCard(call, Modifier.align(Alignment.CenterHorizontally))
        else if (call.cameraTrouble != null) Hint(call.cameraTrouble!!, Modifier.align(Alignment.CenterHorizontally).padding(horizontal = 16.dp).background(colors.surfaceHigh, RoundedCornerShape(18.dp)).padding(horizontal = 18.dp, vertical = 12.dp).semantics { liveRegion = LiveRegionMode.Polite }, center = true)
        if (!bare) Controls(view, act)
    }
}

@Composable
private fun Head(view: CallView, levels: Voices, act: CallActs) = Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
    val call = view.call
    IconAction(Icons.Minimize, "Свернуть звонок", act::minimize, if (call.seen) Modifier.background(colors.surfaceHigh.copy(alpha = 0.85f), CircleShape) else Modifier)
    // Пока видна картинка, имя и «говорит» живут здесь: звезды на экране нет.
    Box(Modifier.weight(1f)) { if (call.seen) Text(
        view.name, Modifier.background(colors.surfaceHigh.copy(alpha = 0.85f), CircleShape).padding(horizontal = 14.dp, vertical = 8.dp),
        if (levels.peer > SPEAKS && call.lost == null) colors.online else colors.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis,
    ) }
    Row(
        Modifier.padding(end = 8.dp).background(colors.surfaceHigh, CircleShape).padding(horizontal = 14.dp, vertical = 8.dp).semantics { liveRegion = LiveRegionMode.Polite },
        Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
    ) {
        val since = call.since
        Box(Modifier.size(8.dp).background(if (since != null && call.lost == null) colors.online else EjectYellow, CircleShape))
        if (since != null) Ticking { Text(clock(it - since), fontSize = 15.sp, fontWeight = FontWeight.SemiBold) }
        else Text(status(call), fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
    }
}

/** Двойная звезда. Своя камера светится прямо в своей звезде. */
@Composable
private fun Pair(view: CallView, levels: Voices, act: CallActs, film: Films) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val call = view.call
    val films = call.camera && call.phase != CallPhase.Outgoing
    val peer = minOf(maxWidth * 0.44f, maxHeight * 0.36f, 190.dp)
    val mine = peer * if (films) 0.66f else 0.44f
    Orbit(call.since != null && call.lost == null)
    val peerLost = call.lost == Lost.Peer || call.lost == Lost.Unknown
    val speaks = levels.peer > SPEAKS && call.lost == null
    Column(Modifier.align(Alignment.TopCenter).offset(y = maxHeight * 0.1f).alpha(if (peerLost) 0.55f else 1f).padding(horizontal = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Crowned(view.name, call.peerId, view.face, peer, if (call.lost != null) 0f else levels.peer)
        Text(view.name, Modifier.padding(top = peer * 0.16f), fontSize = 26.sp, lineHeight = 32.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text(
            when { peerLost -> "нет связи"; call.since == null -> status(call); speaks -> "говорит"; else -> "" },
            Modifier.padding(top = 2.dp), if (speaks) colors.online else colors.muted, fontSize = 15.sp,
        )
    }
    Column(Modifier.offset(maxWidth * 0.72f - mine / 2, maxHeight * if (films) 0.68f else 0.74f).alpha(if (call.lost == Lost.Me) 0.55f else 1f), horizontalAlignment = Alignment.CenterHorizontally) {
        Box {
            Crowned(view.me.title, view.me.id, view.me.avatarUrl, mine, if (call.muted || call.lost != null) 0f else levels.mine)
            if (films) {
                film(true, Fit.Fill, Modifier.size(mine).clip(CircleShape))
                FlipCamera(act::flip, Modifier.align(Alignment.TopEnd).offset(14.dp, (-14).dp))
            }
            if (call.muted) Box(Modifier.align(Alignment.BottomEnd).offset(4.dp, 4.dp).size(28.dp).background(colors.surface, CircleShape).border(1.dp, colors.line, CircleShape), Alignment.Center) {
                Icon(Icons.MicOff, "Микрофон выключен", Modifier.size(15.dp), colors.danger)
            }
        }
        Text("Вы", Modifier.padding(top = 8.dp), colors.muted, fontSize = 13.sp)
    }
}

@Composable
internal fun FlipCamera(onFlip: () -> Unit, modifier: Modifier) =
    Box(modifier.size(48.dp).clip(CircleShape).clickable(onClickLabel = "Сменить камеру", role = Role.Button, onClick = onFlip), Alignment.Center) {
        Box(Modifier.size(34.dp).background(colors.surfaceHigh.copy(alpha = 0.9f), CircleShape), Alignment.Center) { Icon(Icons.Flip, "Сменить камеру", Modifier.size(18.dp), colors.text) }
    }

@Composable
private fun LostCard(call: Call, modifier: Modifier) = Column(
    modifier.padding(horizontal = 16.dp).background(colors.surfaceHigh, RoundedCornerShape(18.dp)).border(1.dp, EjectYellow.copy(alpha = 0.4f), RoundedCornerShape(18.dp))
        .padding(horizontal = 18.dp, vertical = 12.dp).semantics { liveRegion = LiveRegionMode.Polite },
    horizontalAlignment = Alignment.CenterHorizontally,
) {
    Ticking { now -> Text("Переподключаемся…" + (call.lostUntil?.let { " ${(it - now).inWholeSeconds.coerceAtLeast(0)} с" } ?: ""), color = EjectYellow, fontWeight = FontWeight.SemiBold) }
    val why = when (call.lost) { Lost.Me -> "Пропала связь с интернетом. Ждём, когда сеть вернётся"; Lost.Peer -> "У собеседника пропала связь"; else -> null }
    if (why != null) Hint(why, center = true)
}

@Composable
private fun Controls(view: CallView, act: CallActs) = Row(
    Modifier.fillMaxWidth().padding(12.dp).background(colors.surface, RoundedCornerShape(28.dp)).border(1.dp, colors.line, RoundedCornerShape(28.dp)).padding(horizontal = 6.dp, vertical = 12.dp),
    Arrangement.SpaceEvenly, Alignment.Top,
) {
    val call = view.call
    val white = Color(0xFFF4F1FF)
    Dock(if (call.muted) Icons.MicOff else Icons.Mic, "Микрофон", if (call.muted) "Включить микрофон" else "Выключить микрофон", if (call.muted) white else colors.surfaceHigh, if (call.muted) colors.background else colors.text, Modifier.weight(1f)) { act.mute(!call.muted) }
    Dock(if (call.camera) Icons.Camera else Icons.CameraOff, "Камера", if (call.camera) "Выключить камеру" else "Включить камеру", if (call.camera) colors.selected else colors.surfaceHigh, if (call.camera) colors.onSelected else colors.text, Modifier.weight(1f)) { act.camera(!call.camera) }
    Dock(Icons.Speaker, "Динамик", if (view.speaker) "Выключить динамик" else "Включить динамик", if (view.speaker) colors.selected else colors.surfaceHigh, if (view.speaker) colors.onSelected else colors.text, Modifier.weight(1f)) { act.speaker(!view.speaker) }
    Dock(Icons.Chats, "Чат", "Открыть чат", colors.surfaceHigh, colors.text, Modifier.weight(1f), onClick = act::chat)
    Dock(Icons.PhoneOff, "Завершить", "Завершить звонок", EndRed, Color.White, Modifier.weight(1f), onClick = act::hangUp)
}

private fun status(call: Call) = when {
    call.phase == CallPhase.Outgoing && call.ringing -> "Звоним…"
    call.phase == CallPhase.Outgoing -> "Вызов…"
    else -> "Соединяем…"
}

@Composable
private fun Orbit(together: Boolean) {
    val line = colors.ring.copy(alpha = if (together) 0.55f else 0.35f)
    Canvas(Modifier.fillMaxSize()) {
        val center = Offset(size.width * 0.5f, size.height * 0.5f)
        val half = Size(minOf(size.width * 0.27f, size.height * 0.24f), size.height * 0.42f)
        rotate(-14f, center) {
            drawOval(line, center - Offset(half.width, half.height), Size(half.width * 2, half.height * 2),
                style = Stroke(1.5.dp.toPx(), pathEffect = if (together) null else PathEffect.dashPathEffect(floatArrayOf(6.dp.toPx(), 8.dp.toPx()))))
        }
    }
}

/** Аватарка с короной: чем громче голос, тем она шире. */
@Composable
internal fun Crowned(name: String, id: String, face: String?, size: Dp, level: Float) {
    val speaks = level > SPEAKS
    val crown by animateFloatAsState(if (speaks) 0.5f + level / 2 else 0f, tween(160), label = "корона")
    val light = colors.online
    Avatar(name, id, face, size, Modifier.drawBehind {
        if (crown <= 0.01f) return@drawBehind
        val radius = this.size.width / 2
        drawCircle(Brush.radialGradient(listOf(light.copy(alpha = 0.45f * crown), Color.Transparent), center, radius * 2.1f), radius * 2.1f)
        drawCircle(light.copy(alpha = 0.3f * crown), radius * (1.05f + 0.16f * crown))
        drawCircle(light.copy(alpha = minOf(1f, crown * 1.6f)), radius * 1.05f)
    })
}

@Composable
internal fun Dock(icon: ImageVector, text: String, label: String, back: Color, tint: Color, modifier: Modifier, enabled: Boolean = true, onClick: () -> Unit) =
    Column(modifier.clip(RoundedCornerShape(20.dp)).clickable(enabled, onClickLabel = label, role = Role.Button, onClick = onClick).padding(vertical = 2.dp), Arrangement.spacedBy(6.dp), Alignment.CenterHorizontally) {
        Box(Modifier.size(52.dp).background(back, CircleShape), Alignment.Center) { Icon(icon, label, Modifier.size(24.dp), tint) }
        // Крупный шрифт на узком экране: самая длинная подпись всё равно помещается в пятую часть ряда.
        val fits = (LocalWindowInfo.current.containerDpSize.width - 36.dp) / 5 / 6f
        val size = with(LocalDensity.current) { minOf(12.sp.toDp(), fits).toSp() }
        Text(text, color = colors.muted, fontSize = size, lineHeight = 16.sp, maxLines = 1, softWrap = false)
    }

@Composable
private fun Incoming(view: CallView, act: CallActs) = Column(
    Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(horizontal = 20.dp), horizontalAlignment = Alignment.CenterHorizontally,
) {
    BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
        val star = minOf(maxWidth * 0.42f, maxHeight * 0.36f, 180.dp)
        Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
            val wave by rememberInfiniteTransition(label = "волны").animateFloat(0f, 1f, infiniteRepeatable(tween(2_400, easing = LinearEasing)), label = "волны")
            val ring = colors.ring
            Avatar(view.name, view.call.peerId, view.face, star, Modifier.drawBehind {
                for (i in 0..2) { val at = (wave + i / 3f) % 1f; drawCircle(ring.copy(alpha = 0.5f * (1 - at)), size.width / 2 * (1.04f + 0.6f * at), style = Stroke(1.5.dp.toPx())) }
            })
            Text(view.name, Modifier.padding(top = star * 0.24f), fontSize = 28.sp, lineHeight = 34.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(if (view.call.video) "Входящий видеозвонок" else "Входящий звонок", Modifier.padding(top = 6.dp), colors.muted, fontSize = 16.sp)
        }
    }
    if (view.call.video) Row(
        Modifier.padding(bottom = 14.dp).heightIn(min = 48.dp).clip(CircleShape).background(colors.surfaceHigh).border(1.dp, colors.online.copy(alpha = 0.5f), CircleShape)
            .clickable(role = Role.Button) { act.accept(camera = true) }.padding(horizontal = 20.dp, vertical = 12.dp),
        Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
    ) {
        Icon(Icons.Camera, null, Modifier.size(20.dp), colors.online)
        Text("Ответить с камерой", fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
    }
    Swipe(act)
    Replies(act)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Replies(act: CallActs) {
    val all: @Composable () -> Unit = {
        REPLIES.forEach { (label, text) ->
            Box(Modifier.heightIn(min = 48.dp).clip(CircleShape).clickable(onClickLabel = "Отклонить и ответить", role = Role.Button) { act.reply(text) }, Alignment.Center) {
                Text(label, Modifier.border(1.dp, colors.line, CircleShape).background(colors.surface, CircleShape).padding(horizontal = 16.dp, vertical = 9.dp), colors.accentText, fontSize = 14.sp)
            }
        }
    }
    val low = LocalWindowInfo.current.containerDpSize.height < 640.dp
    // На низком экране — одной строкой, которую можно листать: место нужнее имени.
    if (low) Row(Modifier.padding(vertical = 12.dp).horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) { all() }
    else FlowRow(Modifier.padding(top = 18.dp, bottom = 20.dp), Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), Arrangement.spacedBy(8.dp)) { all() }
}

/** Принять — вправо, отклонить — влево, или просто нажать кнопку. */
@Composable
private fun Swipe(act: CallActs) = BoxWithConstraints(Modifier.fillMaxWidth()) {
    var shift by remember { mutableFloatStateOf(0f) }
    val far = constraints.maxWidth * 0.3f
    Row(
        Modifier.fillMaxWidth().offset { IntOffset(shift.roundToInt(), 0) }
            .draggable(rememberDraggableState { shift = (shift + it).coerceIn(-far, far) }, Orientation.Horizontal, onDragStopped = {
                val at = shift
                shift = 0f
                if (at >= far * 0.95f) act.accept() else if (at <= -far * 0.95f) act.hangUp()
            })
            .background(colors.surface, CircleShape).border(1.dp, colors.line, CircleShape).padding(8.dp),
        Arrangement.SpaceBetween, Alignment.CenterVertically,
    ) {
        Answer(Icons.PhoneOff, "Отклонить", EndRed, Color.White, act::hangUp)
        Text("‹ отклонить · принять ›", Modifier.weight(1f), colors.muted, fontSize = 13.sp, textAlign = TextAlign.Center)
        Answer(Icons.Phone, "Принять", colors.online, colors.onOnline) { act.accept() }
    }
}

@Composable
private fun Answer(icon: ImageVector, label: String, back: Color, tint: Color, onClick: () -> Unit) =
    Box(Modifier.size(68.dp).clip(CircleShape).background(back).clickable(onClickLabel = label, role = Role.Button, onClick = onClick), Alignment.Center) { Icon(icon, label, Modifier.size(28.dp), tint) }

@Composable
private fun Ended(view: CallView, act: CallActs) = Box(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
    IconAction(Icons.Close, "Закрыть", act::minimize, Modifier.padding(8.dp))
    Column(Modifier.align(Alignment.Center).verticalScroll(rememberScrollState()).padding(horizontal = 32.dp, vertical = 56.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Avatar(view.name, view.call.peerId, view.face, 112.dp)
        Text(view.name, Modifier.padding(top = 20.dp), fontSize = 26.sp, lineHeight = 32.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
        Hint(listOfNotNull(view.call.end, view.call.talked?.let(::spoken)).joinToString(" · "), Modifier.padding(top = 6.dp).semantics { liveRegion = LiveRegionMode.Polite }, center = true)
        Spacer(Modifier.height(28.dp))
        MainButton("Перезвонить", act::again)
        SecondButton("Написать", act::chat, Modifier.padding(top = 10.dp))
    }
}

/** Полоска над всеми экранами, пока звонок свёрнут. */
@Composable
fun CallCapsule(name: String, face: String?, call: Call, onOpen: () -> Unit, onHangUp: () -> Unit, modifier: Modifier = Modifier) = Row(
    modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp).clip(CircleShape).background(colors.surfaceHigh).border(1.dp, colors.online.copy(alpha = 0.5f), CircleShape)
        .clickable(onClickLabel = "Вернуться к звонку", role = Role.Button, onClick = onOpen).padding(6.dp),
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    Avatar(name, call.peerId, face, 40.dp, behind = colors.surfaceHigh)
    Column(Modifier.weight(1f)) {
        Text(name, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        val since = call.since
        when {
            call.phase == CallPhase.Incoming -> Text("Входящий звонок", color = colors.online, fontSize = 13.sp, lineHeight = 18.sp)
            call.lost != null -> Text("Переподключаемся…", color = colors.muted, fontSize = 13.sp, lineHeight = 18.sp)
            since != null -> Ticking { Text(clock(it - since), color = colors.online, fontSize = 13.sp, lineHeight = 18.sp) }
            else -> Text(status(call), color = colors.muted, fontSize = 13.sp, lineHeight = 18.sp)
        }
    }
    Box(Modifier.size(48.dp).clip(CircleShape).background(EndRed).clickable(onClickLabel = "Завершить звонок", role = Role.Button, onClick = onHangUp), Alignment.Center) { Icon(Icons.PhoneOff, "Завершить звонок", Modifier.size(21.dp), Color.White) }
}

@Composable
private fun Ticking(content: @Composable (Instant) -> Unit) {
    var now by remember { mutableStateOf(Clock.System.now()) }
    LaunchedEffect(Unit) { while (true) { now = Clock.System.now(); delay(250) } }
    content(now)
}

/** 4:07 или 1:02:03. */
fun clock(time: Duration): String {
    val s = time.inWholeSeconds.coerceAtLeast(0)
    val tail = "%02d".format(s % 60)
    return if (s >= 3600) "${s / 3600}:${"%02d".format(s / 60 % 60)}:$tail" else "${s / 60}:$tail"
}

/** 14 мин 20 с, 45 с, 1 ч 2 мин. */
fun spoken(time: Duration): String {
    val s = time.inWholeSeconds.coerceAtLeast(0)
    val (h, m) = s / 3600 to s / 60 % 60
    return when { h > 0 -> "$h ч" + if (m > 0) " $m мин" else ""; m > 0 -> "$m мин" + if (s % 60 > 0) " ${s % 60} с" else ""; else -> "$s с" }
}
