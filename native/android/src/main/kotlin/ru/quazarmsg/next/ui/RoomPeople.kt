package ru.quazarmsg.next.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ru.quazarmsg.core.api.Presence
import ru.quazarmsg.core.room.Rooms
import ru.quazarmsg.core.room.hosts
import ru.quazarmsg.core.room.moderates
import ru.quazarmsg.core.room.stopsScreen
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.Occupant
import ru.quazarmsg.core.star.Star
import kotlin.math.roundToInt

/** Что можно сделать с тем, кто рядом в Комнате. */
interface PersonActs {
    fun volume(level: Float)
    fun silence(on: Boolean)
    fun unfilm(on: Boolean)
    fun stopScreen()
    fun crown()
    fun expel()
}

/** Человек в Комнате: его громкость для нас, а модератору и главному — ещё и порядок. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PersonSheet(star: Star, room: Channel, who: Occupant, myId: String, volume: Float, sharing: Boolean, act: PersonActs, onClose: () -> Unit) =
    ModalBottomSheet(onClose, containerColor = colors.surface) { PersonBody(star, room, who, myId, volume, sharing, act, onClose) }

/** sharing — показывает экран. onDone — закрыть: дело сделано. */
@Composable
fun PersonBody(star: Star, room: Channel, who: Occupant, myId: String, volume: Float, sharing: Boolean, act: PersonActs, onDone: () -> Unit) =
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(bottom = 12.dp)) {
        val name = star.nameOf(who) ?: "Имя скрыто"
        var sure by rememberSaveable { mutableStateOf<Sure?>(null) }
        Row(Modifier.fillMaxWidth().padding(horizontal = 24.dp).padding(bottom = 12.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
            Avatar(name, who.userId, star.faceOf(who), 56.dp, behind = colors.surface)
            Column(Modifier.weight(1f)) {
                Text(name, fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                val about = listOfNotNull(
                    "гость".takeIf { who.isGuest }, "главный".takeIf { star.hosts(room, who.userId) },
                    "микрофон выключил модератор".takeIf { who.silenced }, "микрофон выключен".takeIf { !who.silenced && who.mute }, "звук выключен".takeIf { who.soundOff }, "рука поднята".takeIf { who.hand == true }, "показывает экран".takeIf { sharing },
                )
                if (about.isNotEmpty()) Text(about.joinToString(", ").replaceFirstChar(Char::uppercase), color = colors.muted, fontSize = 14.sp, lineHeight = 19.sp)
            }
        }
        Loudness(volume, act::volume)
        val may = star.moderates(room, who, myId)
        // Где только слушают, выключать нечего.
        if (may && !room.listenOnly) {
            Deed(if (who.silenced) Icons.Mic else Icons.MicOff, if (who.silenced) "Вернуть микрофон" else "Выключить микрофон") { act.silence(!who.silenced); onDone() }
            if (who.camera || who.unfilmed) Deed(if (who.unfilmed) Icons.Camera else Icons.CameraOff, if (who.unfilmed) "Разрешить камеру" else "Выключить камеру") { act.unfilm(!who.unfilmed); onDone() }
        }
        if (sharing && star.stopsScreen(room, who, myId)) Deed(Icons.Close, "Остановить показ экрана") { act.stopScreen(); onDone() }
        if (star.hosts(room, myId) && !who.isGuest) Deed(Icons.Person, "Сделать главным") { sure = Sure.Crown }
        if (may) Deed(Icons.Exit, if (star.hasRooms) "Вывести из Комнаты" else "Вывести с Планеты", danger = true) { sure = Sure.Expel }
        sure?.let { what ->
            val crown = what == Sure.Crown
            AlertDialog(
                { sure = null },
                title = { Text(if (crown) "Сделать главным?" else if (star.hasRooms) "Вывести из Комнаты?" else "Вывести с Планеты?") },
                text = { Text(if (crown) "Впускать и звать сюда сможет $name, а вы уже нет." else "$name больше не будет в разговоре.") },
                confirmButton = { TextButton({ if (crown) act.crown() else act.expel(); sure = null; onDone() }) { Text(if (crown) "Сделать главным" else "Вывести", color = if (crown) colors.accentText else colors.danger) } },
                dismissButton = { TextButton({ sure = null }) { Text("Отмена", color = colors.accentText) } },
            )
        }
    }

private enum class Sure { Crown, Expel }

@Composable
private fun Deed(icon: ImageVector, text: String, danger: Boolean = false, onClick: () -> Unit) =
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).heightIn(min = 56.dp).padding(horizontal = 24.dp), Arrangement.spacedBy(18.dp), Alignment.CenterVertically) {
        val color = if (danger) colors.danger else colors.text
        Icon(icon, null, Modifier.size(22.dp), color)
        Text(text, color = color, fontWeight = FontWeight.Medium)
    }

/** 0–200 %, шагами по пять. Около ста ползунок прилипает: вернуть «как есть» должно быть легко. */
@Composable
private fun Loudness(volume: Float, onVolume: (Float) -> Unit) = Column(Modifier.fillMaxWidth().padding(start = 24.dp, end = 12.dp).padding(bottom = 8.dp)) {
    val percent = (volume * 100).roundToInt()
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("Громкость", fontWeight = FontWeight.Medium)
            Text("Меняется только для вас", color = colors.muted, fontSize = 13.sp, lineHeight = 18.sp)
        }
        Text("$percent %", Modifier.padding(end = 12.dp), color = if (percent == 100) colors.muted else colors.accentText, fontWeight = FontWeight.SemiBold)
    }
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
        Slider(
            volume, { at -> onVolume(((at * 20).roundToInt() / 20f).let { if (it in 0.93f..1.07f) 1f else it }) },
            Modifier.weight(1f).semantics { contentDescription = "Громкость"; stateDescription = "$percent %" }, valueRange = 0f..Rooms.LOUDEST,
            colors = SliderDefaults.colors(thumbColor = colors.accent, activeTrackColor = colors.accent, inactiveTrackColor = colors.surfaceHigh),
        )
        LinkButton(if (percent == 100) "Не слышать" else "Как было", { onVolume(if (percent == 100) 0f else 1f) })
    }
}

/** Кого позвать: участники Звезды, которых здесь нет. Кто в сети — первыми. */
@Composable
fun CallInScreen(star: Star, room: Channel, myId: String, presence: Map<String, Presence>, called: Set<String>, query: String, onQuery: (String) -> Unit, onBack: () -> Unit, onCall: (String) -> Unit) =
    Column(Modifier.fillMaxSize().imePadding()) {
        TopBar(onBack, { Title("Позвать в «${room.name}»") })
        val inside = star.people(room).mapTo(HashSet()) { it.userId }
        val absent = star.members.filter { it.user.id != myId && it.user.id !in inside }
        if (absent.size > SEARCHABLE) SearchField(query, onQuery, "Имя или никнейм", Modifier.padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 12.dp))
        val text = query.trim().removePrefix("@")
        val shown = absent.filter { it.user.title.contains(text, true) || it.user.username.contains(text, true) }
            .sortedWith(compareBy({ presence[it.user.id]?.online != true }, { it.user.title.lowercase() }))
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
            if (shown.isEmpty()) item("none") { Hint(if (absent.isEmpty()) "Все участники Звезды уже здесь." else "Такого участника нет.", Modifier.padding(horizontal = 24.dp, vertical = 16.dp)) }
            items(shown, { it.user.id }) { m ->
                val seen = presence[m.user.id]
                Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(start = 24.dp, end = 12.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
                    Avatar(m.user.title, m.user.id, m.user.avatarUrl, 44.dp, online = seen?.online == true)
                    Column(Modifier.weight(1f)) {
                        Text(m.user.title, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(Dates.presence(seen).ifEmpty { "@${m.user.username}" }, color = if (seen?.online == true) colors.online else colors.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    if (m.user.id in called) Text("Позвали", Modifier.padding(horizontal = 12.dp), colors.online, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    else LinkButton("Позвать", { onCall(m.user.id) }, Modifier.semantics { contentDescription = "Позвать, ${m.user.title}" })
                }
            }
        }
    }

/** Столько людей видно и без поиска. */
private const val SEARCHABLE = 8
