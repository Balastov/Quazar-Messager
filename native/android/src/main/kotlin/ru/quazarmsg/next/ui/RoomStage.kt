package ru.quazarmsg.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ru.quazarmsg.core.room.Picture

/** Нарисовать чью-то камеру или экран. */
typealias RoomFilms = @Composable (picture: Picture, fit: Fit, modifier: Modifier) -> Unit

/** Человек в Комнате, каким его показываем. name — null, если скрыто. */
internal class Soul(val id: String, val name: String?, val face: String?, val level: Float, val quiet: Boolean, val status: String, val me: Boolean = false, val deaf: Boolean = false, val hand: Boolean = false) {
    val title get() = name ?: "Имя скрыто"
    val speaks get() = !quiet && level > SPEAKS
    /** Есть о чём рассказать: это не мы и не кто-то скрытый. */
    val known get() = !me && name != null
}

/** Плитка: человек с камерой или без неё либо показанный им экран. */
internal class Seat(val soul: Soul, val picture: Picture?) {
    val key get() = if (picture?.screen == true) "экран ${soul.id}" else soul.id
    val title get() = if (picture?.screen == true) "Экран, ${soul.title}" else soul.title
}

/** Экраны и камеры — первыми: их и пришли смотреть. */
internal fun seats(souls: List<Soul>, pictures: Set<Picture>): List<Seat> {
    val people = souls.map { Seat(it, Picture(it.id).takeIf(pictures::contains)) }
    return souls.filter { Picture(it.id, screen = true) in pictures }.map { Seat(it, Picture(it.id, screen = true)) } + people.sortedBy { it.picture == null }
}

/** Плитки заполняют всё место, а когда людей много, их можно листать. */
@Composable
internal fun Tiles(all: List<Seat>, film: RoomFilms, onFlip: () -> Unit, onPick: (Seat) -> Unit, onPerson: (Soul) -> Unit) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val wide = maxWidth > maxHeight
    val columns = when { all.size == 1 -> 1; wide -> minOf(all.size, 4); all.size == 2 -> 1; else -> 2 }
    val rows = (all.size + columns - 1) / columns
    val height = maxOf((maxHeight - GAP * (rows + 1)) / rows, 148.dp)
    LazyVerticalGrid(GridCells.Fixed(columns), Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 12.dp, vertical = GAP), verticalArrangement = Arrangement.spacedBy(GAP), horizontalArrangement = Arrangement.spacedBy(GAP)) {
        items(all, { it.key }) { Card(it, film, onFlip, onPick, onPerson, Modifier.fillMaxWidth().height(height), minOf(96.dp, height * 0.5f)) }
    }
}

/** Остальные — полоской под большим экраном. */
@Composable
internal fun Strip(all: List<Seat>, film: RoomFilms, onFlip: () -> Unit, onPick: (Seat) -> Unit, onPerson: (Soul) -> Unit) =
    LazyRow(Modifier.fillMaxWidth(), contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(GAP)) {
        items(all, { it.key }) { Card(it, film, onFlip, onPick, onPerson, Modifier.size(112.dp, 124.dp), 52.dp) }
    }

@Composable
private fun Card(seat: Seat, film: RoomFilms, onFlip: () -> Unit, onPick: (Seat) -> Unit, onPerson: (Soul) -> Unit, modifier: Modifier, face: Dp) {
    val soul = seat.soul
    val shape = RoundedCornerShape(20.dp)
    val loud = soul.speaks && seat.picture?.screen != true
    Box(modifier.clip(shape).background(colors.surface)) {
        if (seat.picture != null) film(seat.picture, Fit.Fill, Modifier.fillMaxSize())
        else Box(Modifier.align(Alignment.Center).padding(bottom = 22.dp)) {
            if (soul.name == null) Box(Modifier.size(face).background(colors.surfaceHigh, CircleShape), Alignment.Center) { Icon(Icons.Person, null, Modifier.size(face * 0.45f), colors.muted) }
            else Avatar(soul.name, soul.id, soul.face, face)
        }
        Box(
            Modifier.fillMaxSize().border(if (loud) 3.dp else 1.dp, if (loud) colors.online else colors.line, shape)
                .then(when {
                    seat.picture != null -> Modifier.combinedClickable(onClickLabel = "Показать крупно", role = Role.Button, onLongClickLabel = ABOUT.takeIf { soul.known }, onLongClick = { onPerson(soul) }.takeIf { soul.known }) { onPick(seat) }
                    soul.known -> Modifier.clickable(onClickLabel = ABOUT, role = Role.Button) { onPerson(soul) }
                    else -> Modifier
                })
                .semantics(true) { if (seat.picture?.screen == false) contentDescription = "Камера, ${soul.title}" },
        ) { Label(seat, Modifier.align(Alignment.BottomStart).padding(8.dp)) }
        if (soul.hand && seat.picture?.screen != true) HandMark(28.dp, Modifier.align(Alignment.TopStart).padding(10.dp))
        if (soul.me && seat.picture?.screen == false) FlipCamera(onFlip, Modifier.align(Alignment.TopEnd))
    }
}

@Composable
private fun Label(seat: Seat, modifier: Modifier) = Row(modifier.background(colors.surfaceHigh.copy(alpha = 0.85f), CircleShape).padding(horizontal = 10.dp, vertical = 4.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
    val screen = seat.picture?.screen == true
    if (seat.soul.quiet && !screen) Icon(Icons.MicOff, "Микрофон выключен", Modifier.size(13.dp), colors.danger)
    if (seat.soul.deaf && !screen) Icon(Icons.SoundOff, "Звук выключен", Modifier.size(13.dp), colors.danger)
    Text(seat.title, Modifier.weight(1f, fill = false), if (seat.soul.speaks && !screen) colors.online else colors.text, fontSize = 13.sp, lineHeight = 17.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

/** Большой экран: показанный экран или чья-то камера. Увеличивается пальцами, а касание прячет всё остальное. */
@Composable
internal fun Stage(seat: Seat, film: RoomFilms, bare: Boolean, onTap: () -> Unit, onFlip: () -> Unit, onPerson: (Soul) -> Unit, onClose: () -> Unit, modifier: Modifier) = Box(modifier.background(Color.Black)) {
    val picture = seat.picture ?: return@Box
    Zoomable(Modifier.fillMaxSize().semantics { contentDescription = "Крупно: ${seat.title}" }, onTap = onTap) { zoom -> film(picture, if (picture.screen) Fit.Whole else Fit.Near, Modifier.fillMaxSize().then(zoom)) }
    if (bare) return@Box
    Label(seat, Modifier.align(Alignment.BottomStart).padding(12.dp))
    if (seat.soul.hand && !picture.screen) HandMark(32.dp, Modifier.align(Alignment.TopStart).padding(12.dp))
    Row(Modifier.align(Alignment.TopEnd)) {
        if (seat.soul.me && !picture.screen) FlipCamera(onFlip, Modifier)
        if (seat.soul.known) Round(Icons.Person, "$ABOUT, ${seat.soul.title}") { onPerson(seat.soul) }
        Round(Icons.Close, "Показать всех", onClose)
    }
}

/** Рука поднята: ярко-жёлтая, как «Катапультирование». */
@Composable
internal fun HandMark(size: Dp, modifier: Modifier = Modifier) = Box(modifier.size(size).background(EjectYellow, CircleShape), Alignment.Center) {
    Icon(Icons.Hand, "Рука поднята", Modifier.size(size * 0.64f), OnEjectYellow)
}

@Composable
private fun Round(icon: ImageVector, label: String, onClick: () -> Unit) = Box(Modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onClick), Alignment.Center) {
    Box(Modifier.size(34.dp).background(colors.surfaceHigh.copy(alpha = 0.9f), CircleShape), Alignment.Center) { Icon(icon, label, Modifier.size(18.dp), colors.text) }
}

internal const val ABOUT = "Громкость и действия"
private val GAP = 10.dp
