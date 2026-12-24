package ru.quazarmsg.next

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaDataSource
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import android.os.SystemClock
import android.widget.Toast
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.VoiceRef
import java.io.File
import java.io.IOException

/** Что звучит: одно голосовое на всё приложение. */
data class Playback(val id: String, val seconds: Double = 0.0, val playing: Boolean = false, val loading: Boolean = false)

/** Проигрывает голосовые прямо из памяти: расшифрованный звук на диск не попадает. Всё — на главном потоке. */
class Voices(private val app: QuazarApp) {
    private val _now = MutableStateFlow<Playback?>(null)
    val now: StateFlow<Playback?> = _now
    private var player: MediaPlayer? = null
    private var work: Job? = null
    private val audio = app.getSystemService(AudioManager::class.java)
    private val speech = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(speech)
        .setOnAudioFocusChangeListener { if (it < 0) pause() }.build()

    fun toggle(account: Account, chatId: String, ref: VoiceRef) {
        val current = _now.value
        when {
            current?.id != ref.id -> start(account, chatId, ref)
            current.loading -> stop()
            current.playing -> pause()
            else -> resume()
        }
    }

    fun stop() {
        work?.cancel(); work = null
        player?.release(); player = null
        audio.abandonAudioFocusRequest(focus)
        _now.value = null
    }

    private fun start(account: Account, chatId: String, ref: VoiceRef) {
        stop()
        _now.value = Playback(ref.id, loading = true)
        work = app.scope.launch(Dispatchers.Main) {
            try {
                val bytes = account.attachment(chatId, ref.id, ref.key) ?: throw IOException("Голосовое больше не хранится на сервере")
                val fresh = MediaPlayer().also { player = it }
                fresh.setAudioAttributes(speech)
                fresh.setDataSource(Memory(bytes))
                withContext(Dispatchers.IO) { fresh.prepare() }
                fresh.setOnCompletionListener { stop() }
                resume()
            } catch (e: CancellationException) { throw e } catch (e: Exception) {
                stop()
                val why = if (e is IOException && e.message?.startsWith("Prepare") == true) "Телефон не смог проиграть этот звук" else e.message ?: "Голосовое не открылось"
                Toast.makeText(app, why, Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun resume() {
        val live = player ?: return
        if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { Toast.makeText(app, "Сейчас звук занят другим приложением", Toast.LENGTH_SHORT).show(); pause(); return }
        live.start()
        val id = _now.value?.id ?: return
        work = app.scope.launch(Dispatchers.Main) {
            while (player === live) { _now.value = Playback(id, live.currentPosition / 1000.0, playing = true); delay(100) }
        }
    }

    private fun pause() {
        work?.cancel(); work = null
        val live = player ?: return
        if (live.isPlaying) live.pause()
        audio.abandonAudioFocusRequest(focus)
        _now.value = _now.value?.copy(playing = false, loading = false)
    }
}

/** Звук и видео плеер читает прямо из памяти. */
internal class Memory(private val bytes: ByteArray) : MediaDataSource() {
    override fun getSize() = bytes.size.toLong()
    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (position >= bytes.size) return -1
        val n = minOf(size.toLong(), bytes.size - position).toInt()
        bytes.copyInto(buffer, offset, position.toInt(), position.toInt() + n)
        return n
    }
    override fun close() {}
}

class RecordedVoice(val bytes: ByteArray, val seconds: Double, val wave: List<Double>) { val mime get() = "audio/mp4" }

/** Запись голосового: AAC в MP4 — его играют и сайт, и айфоны. Файл живёт в кэше только до конца записи. */
class VoiceRecorder(context: Context) {
    private val file = File.createTempFile("voice", ".m4a", context.cacheDir)
    private val recorder = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else @Suppress("DEPRECATION") MediaRecorder()
    private val levels = ArrayList<Int>()
    private val startedAt: Long
    var running = true; private set
    var seconds = 0.0; private set

    init {
        try {
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            recorder.setAudioChannels(1)
            recorder.setAudioSamplingRate(44_100)
            recorder.setAudioEncodingBitRate(48_000)
            recorder.setOutputFile(file.path)
            recorder.prepare()
            recorder.start()
        } catch (e: Exception) { recorder.release(); file.delete(); throw IOException("Микрофон не включился. Возможно, он занят другим приложением", e) }
        startedAt = SystemClock.elapsedRealtime()
    }

    /** Громкость с прошлого раза, 0…1; звать раз в 100 мс. Сама остановится на пределе. */
    fun sample(): Float {
        if (!running) return 0f
        seconds = (SystemClock.elapsedRealtime() - startedAt) / 1000.0
        val level = recorder.maxAmplitude
        levels += level
        if (seconds >= MAX_SECONDS) halt()
        return (level / 32767f).coerceIn(0f, 1f)
    }

    /** Прекратить запись, но сохранить записанное. */
    fun halt() {
        if (!running) return
        running = false
        seconds = (SystemClock.elapsedRealtime() - startedAt) / 1000.0
        // Слишком короткую запись Android завершает ошибкой: в ней ничего нет.
        try { recorder.stop() } catch (_: RuntimeException) { seconds = 0.0 } finally { recorder.release() }
    }

    /** null — слишком коротко, случайное нажатие. */
    fun finish(): RecordedVoice? {
        halt()
        return try { if (seconds < MIN_SECONDS) null else RecordedVoice(file.readBytes(), seconds, VoiceRef.wave(levels)) } finally { file.delete() }
    }

    fun cancel() { halt(); file.delete() }

    private companion object { const val MAX_SECONDS = 600.0; const val MIN_SECONDS = 0.5 }
}
