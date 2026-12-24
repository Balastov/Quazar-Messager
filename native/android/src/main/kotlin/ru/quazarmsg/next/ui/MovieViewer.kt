package ru.quazarmsg.next.ui

import android.graphics.SurfaceTexture
import android.view.Surface
import android.view.TextureView
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.next.Movie
import ru.quazarmsg.next.MovieState

/** Видео на весь экран. Живёт в ChatModel, поэтому поворот телефона его не прерывает. */
@Composable
fun MovieViewer(movie: Movie, onSave: () -> Unit, onOpenElsewhere: () -> Unit, onClose: () -> Unit) {
    val activity = LocalContext.current.findActivity()
    LifecycleStartEffect(movie) { onStopOrDispose { if (activity?.isChangingConfigurations != true) movie.pause() } }
    Dialog(onClose, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val state by movie.state.collectAsStateWithLifecycle()
        MoviePanel(movie.file.name, state, movie::toggle, movie::seek, onSave, onOpenElsewhere, onClose) { modifier -> MoviePicture(movie, state.playing, modifier) }
    }
}

@Composable
fun MoviePicture(movie: Movie, playing: Boolean, modifier: Modifier) = AndroidView(
    { context ->
        TextureView(context).apply {
            surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                private var surface: Surface? = null
                override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) { surface = Surface(texture).also(movie::show) }
                override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) {}
                override fun onSurfaceTextureUpdated(texture: SurfaceTexture) {}
                override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean { movie.show(null); surface?.release(); return true }
            }
        }
    },
    modifier, update = { it.keepScreenOn = playing },
)

@Composable
fun MoviePanel(
    name: String, state: MovieState, onToggle: () -> Unit, onSeek: (Double) -> Unit, onSave: () -> Unit, onOpenElsewhere: () -> Unit, onClose: () -> Unit,
    picture: @Composable (Modifier) -> Unit,
) {
    var controls by remember { mutableStateOf(true) }
    var dragged by remember { mutableStateOf<Float?>(null) }
    // Пока играет, кнопки прячутся сами.
    LaunchedEffect(controls, state.playing, dragged != null) { if (controls && state.playing && dragged == null) { delay(3_000); controls = false } }
    Box(
        Modifier.fillMaxSize().background(Color.Black).clickable(remember { MutableInteractionSource() }, null, onClickLabel = "Показать или спрятать кнопки") { controls = !controls },
        Alignment.Center,
    ) {
        if (state.ready) picture(Modifier.aspectRatio(state.width.toFloat() / state.height).semantics { contentDescription = "Видео" })
        if (state.error != null) Column(Modifier.padding(32.dp), Arrangement.spacedBy(16.dp), Alignment.CenterHorizontally) {
            Text(state.error, color = Color.White, fontSize = 16.sp, textAlign = TextAlign.Center)
            if (state.error == Movie.UNSUPPORTED) SecondButton("Открыть другим приложением", onOpenElsewhere)
        }
        else if (!state.ready) Column(verticalArrangement = Arrangement.spacedBy(14.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            CircularProgressIndicator(Modifier.size(36.dp), Color.White, 3.dp)
            Text("Загружаем видео…", color = Color.White, fontSize = 15.sp)
        }
        if (controls || !state.playing) Box(Modifier.fillMaxSize().safeDrawingPadding()) {
            Row(Modifier.fillMaxWidth().background(SHADE).padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(name, Modifier.weight(1f), Color.White, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                IconAction(Icons.Save, "Сохранить видео", onSave, tint = Color.White)
                IconAction(Icons.Close, "Закрыть", onClose, tint = Color.White)
            }
            if (state.ready) {
                Box(
                    Modifier.align(Alignment.Center).size(68.dp).clip(CircleShape).background(SHADE).clickable(role = Role.Button, onClick = onToggle),
                    Alignment.Center,
                ) { Icon(if (state.playing) Icons.Pause else Icons.Play, if (state.playing) "Остановить видео" else "Продолжить видео", Modifier.size(30.dp), Color.White) }
                Row(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(SHADE).padding(horizontal = 16.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                    val total = state.total.toFloat().coerceAtLeast(0.1f)
                    val at = (dragged ?: state.seconds.toFloat()).coerceIn(0f, total)
                    Text(Content.duration(at.toDouble()), color = Color.White, fontSize = 14.sp)
                    Slider(
                        at, { dragged = it }, Modifier.weight(1f).semantics { contentDescription = "Перемотка" }, valueRange = 0f..total,
                        onValueChangeFinished = { dragged?.let { onSeek(it.toDouble()) }; dragged = null },
                        colors = SliderDefaults.colors(thumbColor = Color.White, activeTrackColor = Color.White, inactiveTrackColor = Color.White.copy(alpha = 0.35f)),
                    )
                    Text(Content.duration(state.total), color = Color.White, fontSize = 14.sp)
                }
            }
        }
    }
}

private val SHADE = Color.Black.copy(alpha = 0.55f)
