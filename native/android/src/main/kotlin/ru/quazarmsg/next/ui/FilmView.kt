package ru.quazarmsg.next.ui

import android.content.Context
import android.graphics.SurfaceTexture
import android.view.TextureView
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import livekit.org.webrtc.EglBase
import livekit.org.webrtc.EglRenderer
import livekit.org.webrtc.GlRectDrawer
import livekit.org.webrtc.VideoFrame
import livekit.org.webrtc.VideoSink
import ru.quazarmsg.next.Reel
import ru.quazarmsg.next.Sight

/** Как вписать кадр: Whole — целиком, Fill — заполнить всё место, Near — заполнить, если срезать придётся немного. */
enum class Fit { Whole, Fill, Near }

/** Видео звонка или Комнаты. */
@Composable
fun FilmView(film: Reel, graphics: EglBase.Context, fit: Fit, mirror: Boolean, modifier: Modifier = Modifier) = BoxWithConstraints(modifier, Alignment.Center) {
    var shape by remember(film) { mutableFloatStateOf(16f / 9) }
    val area = maxWidth / maxHeight
    val crop = fit == Fit.Fill || fit == Fit.Near && minOf(area / shape, shape / area) > 0.65f
    AndroidView(
        { FilmTexture(it, film, graphics, Sight(detailed = fit == Fit.Whole)) { now -> shape = now } },
        if (crop) Modifier.fillMaxSize() else Modifier.aspectRatio(shape, matchHeightConstraintsFirst = area > shape),
        onRelease = FilmTexture::close,
        update = { it.mirror(mirror) },
    )
}

/** TextureView, а не SurfaceView: его можно скруглить, увеличить щипком и положить под кнопки. */
private class FilmTexture(context: Context, private val film: Reel, graphics: EglBase.Context, private val sight: Sight, private val onShape: (Float) -> Unit) : TextureView(context), TextureView.SurfaceTextureListener, VideoSink {
    private val drawer = EglRenderer("QuazarFilm")
    private var shape = 0f
    private var closed = false

    init {
        drawer.init(graphics, EglBase.CONFIG_PLAIN, GlRectDrawer())
        surfaceTextureListener = this
        film.add(this, sight)
    }

    fun mirror(on: Boolean) = drawer.setMirror(on)

    override fun onFrame(frame: VideoFrame) {
        val now = frame.rotatedWidth.toFloat() / frame.rotatedHeight
        if (now != shape) { shape = now; post { onShape(now) } }
        drawer.onFrame(frame)
    }

    override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) { if (closed) return; drawer.setLayoutAspectRatio(width.toFloat() / height); drawer.createEglSurface(surface); sight.change(width, height) }
    override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) { drawer.setLayoutAspectRatio(width.toFloat() / height); sight.change(width, height) }
    override fun onWindowVisibilityChanged(visibility: Int) { super.onWindowVisibilityChanged(visibility); sight.change(shown = visibility == VISIBLE) }
    override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}
    /** Отпускаем поверхность сами, когда рисующий поток с ней закончит. */
    override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
        if (closed) return true
        drawer.releaseEglSurface { surface.release() }
        return false
    }

    fun close() { if (closed) return; closed = true; film.remove(this); drawer.release() }
}
