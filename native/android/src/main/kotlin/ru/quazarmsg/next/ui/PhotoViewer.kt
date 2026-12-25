package ru.quazarmsg.next.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import ru.quazarmsg.core.chat.ImageRef
import ru.quazarmsg.next.Picture

/** Фото на весь экран: соседние из альбома — листать, щипок и двойное касание — увеличить, касание или «Назад» — закрыть. */
@Composable
fun PhotoViewer(chatId: String, open: Viewing, onClose: () -> Unit) = Dialog(onClose, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
    val pager = rememberPagerState(open.index) { open.images.size }
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        HorizontalPager(pager, Modifier.fillMaxSize(), key = { it }) { page -> FullPhoto(chatId, open.images[page], page == pager.currentPage, onClose) }
        if (open.images.size > 1) Text("${pager.currentPage + 1} из ${open.images.size}", Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(top = 22.dp), Color.White, fontSize = 15.sp)
        IconAction(Icons.Close, "Закрыть", onClose, Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(8.dp), tint = Color.White)
    }
}

@Composable
private fun FullPhoto(chatId: String, ref: ImageRef, current: Boolean, onClose: () -> Unit) {
    val pictures = LocalPictures.current
    var picture by remember { mutableStateOf<Picture?>(pictures.cachedPhoto(ref, FEED_SIDE)?.let(Picture::Ready)) }
    LaunchedEffect(ref.id) { pictures.photo(chatId, ref, FULL_SIDE).let { if (it is Picture.Ready || picture == null) picture = it } }
    Zoomable(Modifier.fillMaxSize(), current, onClose) { zoom ->
        when (val p = picture) {
            is Picture.Ready -> Image(p.image, "Фото", Modifier.fillMaxSize().then(zoom), contentScale = ContentScale.Fit)
            null -> CircularProgressIndicator(Modifier.size(36.dp), Color.White, 3.dp)
            else -> Text("Фото не открылось", color = Color.White)
        }
    }
}

/** Щипок и двойное касание увеличивают, палец двигает увеличенное. Одиночное касание целой картинки — onTap. */
@Composable
fun Zoomable(modifier: Modifier, current: Boolean = true, onTap: () -> Unit, content: @Composable BoxScope.(Modifier) -> Unit) {
    var scale by remember { mutableFloatStateOf(1f) }
    var shift by remember { mutableStateOf(Offset.Zero) }
    var area by remember { mutableStateOf(IntSize.Zero) }
    // Перелистнули — вернёмся уже к целой картинке.
    LaunchedEffect(current) { if (!current) { scale = 1f; shift = Offset.Zero } }
    fun limit(offset: Offset): Offset {
        val x = area.width * (scale - 1) / 2
        val y = area.height * (scale - 1) / 2
        return Offset(offset.x.coerceIn(-x, x), offset.y.coerceIn(-y, y))
    }
    /** Увеличить вокруг точки: то, что под пальцами, там и остаётся. */
    fun zoom(point: Offset, by: Float, pan: Offset = Offset.Zero) {
        val next = (scale * by).coerceIn(1f, 6f)
        val from = point - Offset(area.width / 2f, area.height / 2f)
        shift = from + (shift - from) * (next / scale) + pan
        scale = next
        shift = limit(shift)
    }
    val tapped by rememberUpdatedState(onTap)
    val gesture = rememberTransformableState { centroid, by, pan, _ -> zoom(centroid, by, pan) }
    Box(
        modifier.onSizeChanged { area = it }
            .pointerInput(Unit) { detectTapGestures(onDoubleTap = { if (scale > 1f) { scale = 1f; shift = Offset.Zero } else zoom(it, 2.5f) }, onTap = { if (scale == 1f) tapped() }) }
            // Целую картинку не двигаем: движение пальца листает альбом.
            .transformable(gesture, canPan = { scale > 1f }),
        Alignment.Center,
    ) { content(Modifier.graphicsLayer { scaleX = scale; scaleY = scale; translationX = shift.x; translationY = shift.y }) }
}

private const val FULL_SIDE = 2048
