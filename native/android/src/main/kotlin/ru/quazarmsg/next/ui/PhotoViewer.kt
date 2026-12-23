package ru.quazarmsg.next.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import ru.quazarmsg.core.chat.ImageRef
import ru.quazarmsg.next.Picture

/** Фото на весь экран: щипок и двойное касание — увеличить, касание или «Назад» — закрыть. */
@Composable
fun PhotoViewer(chatId: String, ref: ImageRef, onClose: () -> Unit) = Dialog(onClose, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
    val pictures = LocalPictures.current
    var picture by remember { mutableStateOf<Picture?>(pictures.cachedPhoto(ref, FEED_SIDE)?.let(Picture::Ready)) }
    LaunchedEffect(ref.id) { pictures.photo(chatId, ref, FULL_SIDE).let { if (it is Picture.Ready || picture == null) picture = it } }
    var scale by remember { mutableFloatStateOf(1f) }
    var shift by remember { mutableStateOf(Offset.Zero) }
    var area by remember { mutableStateOf(IntSize.Zero) }
    fun limit(offset: Offset): Offset {
        val x = area.width * (scale - 1) / 2
        val y = area.height * (scale - 1) / 2
        return Offset(offset.x.coerceIn(-x, x), offset.y.coerceIn(-y, y))
    }
    val gesture = rememberTransformableState { zoom, pan, _ -> scale = (scale * zoom).coerceIn(1f, 6f); shift = limit(shift + pan) }
    Box(
        Modifier.fillMaxSize().background(Color.Black).onSizeChanged { area = it }
            .pointerInput(Unit) { detectTapGestures(onDoubleTap = { if (scale > 1f) { scale = 1f; shift = Offset.Zero } else scale = 2.5f }, onTap = { if (scale == 1f) onClose() }) }
            .transformable(gesture),
        Alignment.Center,
    ) {
        when (val p = picture) {
            is Picture.Ready -> Image(p.image, "Фото", Modifier.fillMaxSize().graphicsLayer { scaleX = scale; scaleY = scale; translationX = shift.x; translationY = shift.y }, contentScale = ContentScale.Fit)
            null -> CircularProgressIndicator(Modifier.size(36.dp), Color.White, 3.dp)
            else -> Text("Фото не открылось", color = Color.White)
        }
        IconAction(Icons.Close, "Закрыть", onClose, Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(8.dp), tint = Color.White)
    }
}

private const val FULL_SIDE = 2048
