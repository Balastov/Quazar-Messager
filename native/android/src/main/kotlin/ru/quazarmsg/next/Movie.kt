package ru.quazarmsg.next

import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.net.Uri
import android.view.Surface
import androidx.core.graphics.scale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ru.quazarmsg.core.chat.FileRef
import ru.quazarmsg.core.chat.PhotoFile
import ru.quazarmsg.core.chat.VideoMeta
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlin.math.max
import kotlin.math.roundToInt

/** ready — видео расшифровано и открылось; error — почему нет. */
data class MovieState(
    val ready: Boolean = false, val playing: Boolean = false, val seconds: Double = 0.0, val total: Double = 0.0,
    val width: Int = 0, val height: Int = 0, val error: String? = null,
)

/** Одно открытое видео. Играет из памяти: расшифрованное на диск не попадает. Всё — на главном потоке. */
class Movie(
    context: Context, private val scope: CoroutineScope, val file: FileRef,
    /**
     * Заиграть, как только будут готовы и видео, и экран: подключать картинку к уже идущему видео
     * плеер умеет плохо, может и встать. Если экран скрыли раньше — само не заиграет.
     */
    private var autoplay: Boolean = true, load: suspend () -> ByteArray,
) {
    private val _state = MutableStateFlow(MovieState(total = file.video?.dur ?: 0.0))
    val state: StateFlow<MovieState> = _state
    private var player: MediaPlayer? = null
    private var surface: Surface? = null
    private var ticks: Job? = null
    private val audio = context.getSystemService(AudioManager::class.java)
    private val sound = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setAudioAttributes(sound).setOnAudioFocusChangeListener { if (it < 0) pause() }.build()
    /** Есть куда показывать. */
    val shown get() = surface != null
    /** Громкость самого видео, 0…1. */
    var volume = 1f
        set(value) { field = value; player?.setVolume(value, value) }

    private val opening = scope.launch(Dispatchers.Main) {
        try {
            val bytes = load()
            val fresh = MediaPlayer().also { player = it }
            fresh.setAudioAttributes(sound)
            fresh.setOnErrorListener { _, _, _ -> fail(UNSUPPORTED); true }
            fresh.setOnCompletionListener { ended() }
            try { withContext(Dispatchers.IO) { fresh.setDataSource(Memory(bytes)); fresh.prepare() } }
            catch (e: CancellationException) { throw e } catch (_: Exception) { throw IOException(UNSUPPORTED) }
            if (fresh.videoWidth <= 0) throw IOException(UNSUPPORTED)
            fresh.setSurface(surface)
            fresh.setVolume(volume, volume)
            _state.update { it.copy(ready = true, total = fresh.duration.coerceAtLeast(0) / 1000.0, width = fresh.videoWidth, height = fresh.videoHeight) }
            if (autoplay && surface != null) play()
        } catch (e: CancellationException) { throw e }
        catch (_: OutOfMemoryError) { fail("Телефону не хватило памяти на такое большое видео") }
        catch (e: Exception) { fail(e.message ?: "Видео не открылось") }
    }

    /** Экран для картинки; null — его больше нет (поворот, закрытие). */
    fun show(next: Surface?) {
        surface = next
        val live = player?.takeIf { _state.value.ready } ?: return
        live.setSurface(next)
        if (next != null && autoplay) return play()
        // На паузе новый экран был бы чёрным: просим кадр заново.
        if (next != null && !live.isPlaying) live.seekTo(live.currentPosition.toLong(), MediaPlayer.SEEK_CLOSEST)
    }

    fun toggle() = if (_state.value.playing) pause() else play()

    fun play() {
        val live = player?.takeIf { _state.value.ready } ?: return
        if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return
        if (_state.value.run { total > 0 && seconds >= total }) live.seekTo(0)
        autoplay = false
        live.start()
        _state.update { it.copy(playing = true) }
        ticks?.cancel()
        ticks = scope.launch(Dispatchers.Main) { while (true) { _state.update { it.copy(seconds = live.currentPosition / 1000.0) }; delay(200) } }
    }

    fun pause() {
        autoplay = false
        ticks?.cancel(); ticks = null
        player?.takeIf { _state.value.ready && it.isPlaying }?.pause()
        audio.abandonAudioFocusRequest(focus)
        _state.update { it.copy(playing = false) }
    }

    fun seek(seconds: Double) {
        val live = player?.takeIf { _state.value.ready } ?: return
        live.seekTo((seconds * 1000).toLong(), MediaPlayer.SEEK_CLOSEST)
        _state.update { it.copy(seconds = seconds) }
    }

    fun close() {
        opening.cancel()
        ticks?.cancel(); ticks = null
        player?.release(); player = null
        audio.abandonAudioFocusRequest(focus)
    }

    private fun ended() { pause(); _state.update { it.copy(seconds = it.total) } }

    private fun fail(why: String) {
        ticks?.cancel(); ticks = null
        player?.release(); player = null
        audio.abandonAudioFocusRequest(focus)
        _state.update { it.copy(ready = false, playing = false, error = why) }
    }

    companion object {
        const val UNSUPPORTED = "Телефон не умеет играть такое видео"
        private const val COVER = 480

        /** Размеры, длительность и кадр для обложки. null — видео не разобрать, тогда оно уходит обычным файлом. */
        suspend fun probe(resolver: ContentResolver, uri: Uri): Pair<VideoMeta, PhotoFile?>? = withContext(Dispatchers.IO) {
            val source = MediaMetadataRetriever()
            try {
                resolver.openFileDescriptor(uri, "r")!!.use { source.setDataSource(it.fileDescriptor) }
                fun number(key: Int) = source.extractMetadata(key)?.toDoubleOrNull() ?: 0.0
                val w = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
                val h = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
                if (w <= 0 || h <= 0) return@withContext null
                val lying = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION).toInt() % 180 != 0
                val seconds = number(MediaMetadataRetriever.METADATA_KEY_DURATION) / 1000
                // Не самый первый кадр: он часто чёрный. Как на сайте (web/src/attachments/video.ts).
                val frame = runCatching { source.getFrameAtTime((minOf(1.0, seconds / 4) * 1_000_000).toLong()) }.getOrNull()
                VideoMeta(if (lying) h else w, if (lying) w else h, seconds) to frame?.let(::cover)
            } catch (e: CancellationException) { throw e } catch (_: Exception) { null } finally { source.release() }
        }

        private fun cover(frame: Bitmap): PhotoFile {
            val k = minOf(1f, COVER.toFloat() / max(frame.width, frame.height))
            val small = frame.scale((frame.width * k).roundToInt().coerceAtLeast(1), (frame.height * k).roundToInt().coerceAtLeast(1))
            val out = ByteArrayOutputStream()
            small.compress(Bitmap.CompressFormat.JPEG, 75, out)
            return PhotoFile(out.toByteArray(), "image/jpeg", small.width, small.height)
        }
    }
}
