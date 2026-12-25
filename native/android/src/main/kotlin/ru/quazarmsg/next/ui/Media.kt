package ru.quazarmsg.next.ui

import android.net.Uri
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.FileRef
import ru.quazarmsg.core.chat.ImageRef
import ru.quazarmsg.core.chat.VideoMeta
import ru.quazarmsg.core.chat.VoiceRef
import ru.quazarmsg.next.Movie
import ru.quazarmsg.next.Picture
import ru.quazarmsg.next.Pictures
import ru.quazarmsg.next.Playback

/** Файлы и звук из сообщений. */
interface MediaSource {
    /** Файлы, которые сейчас скачиваются. */
    val busy: StateFlow<Set<String>>
    val playback: StateFlow<Playback?>
    fun open(chatId: String, file: FileRef)
    fun save(chatId: String, file: FileRef, target: Uri)
    fun toggle(chatId: String, voice: VoiceRef)
    fun stop()

    object None : MediaSource {
        override val busy = MutableStateFlow(emptySet<String>())
        override val playback = MutableStateFlow<Playback?>(null)
        override fun open(chatId: String, file: FileRef) {}
        override fun save(chatId: String, file: FileRef, target: Uri) {}
        override fun toggle(chatId: String, voice: VoiceRef) {}
        override fun stop() {}
    }
}

val LocalMedia = staticCompositionLocalOf<MediaSource> { MediaSource.None }

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun FileRow(file: FileRef, text: Color, quiet: Color, modifier: Modifier, onMenu: () -> Unit, onOpen: () -> Unit) {
    val media = LocalMedia.current
    val busy by media.busy.collectAsStateWithLifecycle()
    Row(
        Modifier.combinedClickable(role = Role.Button, onClickLabel = if (file.isVideo) "Смотреть видео" else "Открыть файл", onLongClick = onMenu, onClick = onOpen).then(modifier),
        Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
    ) {
        Round(SolidColor(text.copy(alpha = 0.14f))) { if (file.id in busy) CircularProgressIndicator(Modifier.size(22.dp), text, 2.dp) else Icon(if (file.isVideo) Icons.Play else Icons.File, null, Modifier.size(22.dp), text) }
        Column {
            Text(file.name, color = text, fontSize = 16.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.MiddleEllipsis)
            Text(if (file.id in busy) "Скачиваем…" else fileSize(file.size.toLong()), color = quiet, fontSize = 13.sp)
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun VoiceRow(chatId: String, voice: VoiceRef, text: Color, quiet: Color, modifier: Modifier, onMenu: () -> Unit) {
    val media = LocalMedia.current
    val playback by media.playback.collectAsStateWithLifecycle()
    val mine = playback?.takeIf { it.id == voice.id }
    Row(
        Modifier.combinedClickable(role = Role.Button, onLongClick = onMenu) { media.toggle(chatId, voice) }.then(modifier),
        Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
    ) {
        // На своём пузыре фиолетовая кнопка слилась бы с фоном.
        val mark = if (colors.dark && text == colors.outgoingText) text else colors.buttonText
        Round(if (mark == text) SolidColor(text.copy(alpha = 0.18f)) else colors.button) {
            if (mine?.loading == true) CircularProgressIndicator(Modifier.size(22.dp), mark, 2.dp)
            else if (mine?.playing == true) Icon(Icons.Pause, "Пауза", Modifier.size(20.dp), mark)
            else Icon(Icons.Play, "Слушать голосовое", Modifier.size(20.dp), mark)
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Wave(voice, ((mine?.seconds ?: 0.0) / voice.dur).toFloat(), text, quiet)
            Text(Content.duration(if (mine == null || mine.loading) voice.dur else mine.seconds), color = quiet, fontSize = 13.sp)
        }
    }
}

@Composable
private fun Round(background: Brush, content: @Composable () -> Unit) =
    Box(Modifier.size(44.dp).clip(CircleShape).background(background), Alignment.Center) { content() }

/** Кадр и «Смотреть». Обложка не открылась — обычная строка файла, само видео может быть цело. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun VideoCover(chatId: String, file: FileRef, video: VideoMeta, thumb: ImageRef, maxWidth: Int, text: Color, quiet: Color, onMenu: () -> Unit, onOpen: () -> Unit) {
    val pictures = LocalPictures.current
    var cover by remember(thumb.id) { mutableStateOf<Picture?>(pictures.cachedPhoto(thumb, FEED_SIDE)?.let(Picture::Ready)) }
    LaunchedEffect(thumb.id) { if (cover == null) cover = pictures.photo(chatId, thumb, FEED_SIDE) }
    if (cover == Picture.Gone || cover == Picture.Failed) return FileRow(file, text, quiet, Modifier.padding(horizontal = 8.dp, vertical = 5.dp), onMenu, onOpen)
    val (w, h) = Pictures.fit(video.w, video.h, minOf(maxWidth, 300), 360)
    Box(
        Modifier.padding(horizontal = 4.dp).size(w.dp, h.dp).clip(RoundedCornerShape(16.dp)).background(Color.Black)
            .combinedClickable(role = Role.Button, onClickLabel = "Смотреть видео", onLongClick = onMenu, onClick = onOpen).semantics { contentDescription = "Видео ${file.name}" },
        Alignment.Center,
    ) {
        (cover as? Picture.Ready)?.let { Image(it.image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
        PlayMark(video.dur, file.size)
    }
}

/** Кружок: играет на своём месте в ленте. Ушёл с экрана — замолчал. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun RoundVideo(chatId: String, file: FileRef, video: VideoMeta, thumb: ImageRef, movie: Movie?, text: Color, quiet: Color, onMenu: () -> Unit, onOpen: () -> Unit) {
    val pictures = LocalPictures.current
    var cover by remember(thumb.id) { mutableStateOf<Picture?>(pictures.cachedPhoto(thumb, FEED_SIDE)?.let(Picture::Ready)) }
    LaunchedEffect(thumb.id) { if (cover == null) cover = pictures.photo(chatId, thumb, FEED_SIDE) }
    if (movie == null && (cover == Picture.Gone || cover == Picture.Failed)) return FileRow(file, text, quiet, Modifier.padding(horizontal = 8.dp, vertical = 5.dp), onMenu, onOpen)
    val state = movie?.state?.collectAsStateWithLifecycle()?.value
    val activity = LocalContext.current.findActivity()
    if (movie != null) LifecycleStartEffect(movie) { onStopOrDispose { if (activity?.isChangingConfigurations != true) movie.pause() } }
    Box(
        Modifier.padding(horizontal = 4.dp).size(ROUND.dp).clip(CircleShape)
            .combinedClickable(role = Role.Button, onLongClick = onMenu, onClick = onOpen)
            .semantics { contentDescription = if (state?.playing == true) "Остановить кружок" else "Смотреть кружок" },
        Alignment.Center,
    ) {
        Box(Modifier.fillMaxSize().padding(5.dp).clip(CircleShape).background(Color.Black)) {
            (cover as? Picture.Ready)?.let { Image(it.image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
            if (movie != null && state?.ready == true) MoviePicture(movie, state.playing, Modifier.fillMaxSize())
        }
        if (state != null && state.total > 0) Ring((state.seconds / state.total).toFloat(), Modifier.fillMaxSize())
        if (state != null && !state.ready) CircularProgressIndicator(Modifier.size(36.dp), Color.White, 3.dp)
        else if (state?.playing != true) PlayMark(video.dur, null, Alignment.BottomCenter)
    }
}

private const val ROUND = 220

/** Знак «видео» поверх кадра, внизу — длительность и размер. */
@Composable
fun BoxScope.PlayMark(seconds: Double, size: Double?, corner: Alignment = Alignment.BottomStart) {
    Box(Modifier.align(Alignment.Center).size(48.dp).background(Color.Black.copy(alpha = 0.55f), CircleShape), Alignment.Center) { Icon(Icons.Play, null, Modifier.size(22.dp), Color.White) }
    val label = listOfNotNull(seconds.takeIf { it > 0 }?.let(Content::duration), size?.let { fileSize(it.toLong()) }).joinToString(" · ")
    if (label.isNotEmpty()) Text(label, Modifier.align(corner).padding(if (corner == Alignment.BottomStart) 6.dp else 14.dp).background(Color.Black.copy(alpha = 0.55f), CircleShape).padding(horizontal = 8.dp, vertical = 2.dp), Color.White, fontSize = 12.sp)
}

/** Прозвучавшее — ярче. */
@Composable
private fun Wave(voice: VoiceRef, played: Float, text: Color, quiet: Color) = Canvas(Modifier.width(170.dp).height(26.dp)) {
    val step = size.width / VoiceRef.BARS
    for (i in 0 until VoiceRef.BARS) {
        val k = (voice.wave.getOrElse(i) { 0.0 } / VoiceRef.TOP).toFloat()
        val half = maxOf(1.dp.toPx(), size.height / 2 * k)
        val x = step * (i + 0.5f)
        drawLine(if ((i + 0.5f) / VoiceRef.BARS <= played) text else quiet.copy(alpha = 0.6f), Offset(x, center.y - half), Offset(x, center.y + half), 2.dp.toPx(), StrokeCap.Round)
    }
}
