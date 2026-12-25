package ru.quazarmsg.next

import android.annotation.SuppressLint
import android.content.Context
import android.util.Rational
import android.view.Surface
import androidx.camera.core.CameraSelector
import androidx.camera.core.Preview
import androidx.camera.core.UseCaseGroup
import androidx.camera.core.ViewPort
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.video.FallbackStrategy
import androidx.camera.video.FileOutputOptions
import androidx.camera.video.Quality
import androidx.camera.video.QualitySelector
import androidx.camera.video.Recorder
import androidx.camera.video.Recording
import androidx.camera.video.VideoCapture
import androidx.camera.video.VideoRecordEvent
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import java.io.File

/** ready — камера показывает картинку; done — записано и ждёт решения. */
data class RoundState(
    val ready: Boolean = false, val recording: Boolean = false, val done: Boolean = false, val seconds: Double = 0.0,
    val front: Boolean = true, val canFlip: Boolean = false, val error: String? = null,
)

/** Запись «кружка»: квадратное видео до минуты. Файл живёт в кэше только до отправки. Всё — на главном потоке. */
class RoundRecorder(private val context: Context) {
    private val _state = MutableStateFlow(RoundState())
    val state: StateFlow<RoundState> = _state
    private val file = File.createTempFile("round", ".mp4", context.cacheDir)
    private val main = ContextCompat.getMainExecutor(context)
    private val capture = VideoCapture.withOutput(
        Recorder.Builder()
            .setQualitySelector(QualitySelector.from(Quality.SD, FallbackStrategy.higherQualityOrLowerThan(Quality.SD)))
            .setTargetVideoEncodingBitRate(BITS).build(),
    )
    private var cameras: ProcessCameraProvider? = null
    private var recording: Recording? = null
    private var onReady: ((File) -> Unit)? = null
    private var closed = false

    suspend fun show(owner: LifecycleOwner, view: PreviewView) {
        try {
            val all = cameras ?: ProcessCameraProvider.awaitInstance(context).also { cameras = it }
            if (closed) return
            val front = all.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA)
            val back = all.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)
            if (!front && !back) { _state.update { it.copy(error = "На этом телефоне нет камеры") }; return }
            val useFront = if (_state.value.front) front else !back
            val preview = Preview.Builder().build().apply { surfaceProvider = view.surfaceProvider }
            // Квадрат вырезаем сразу при записи: лишнего не снимаем и не отправляем.
            val square = ViewPort.Builder(Rational(1, 1), view.display?.rotation ?: Surface.ROTATION_0).build()
            all.unbindAll()
            all.bindToLifecycle(
                owner, if (useFront) CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA,
                UseCaseGroup.Builder().setViewPort(square).addUseCase(preview).addUseCase(capture).build(),
            )
            _state.update { it.copy(ready = true, front = useFront, canFlip = front && back, error = null) }
        } catch (e: CancellationException) { throw e } catch (_: Exception) {
            _state.update { it.copy(ready = false, error = "Камера не включилась. Возможно, она занята другим приложением") }
        }
    }

    /** Только до записи: посреди неё камеру не меняем. */
    fun flip() { if (!_state.value.recording && !_state.value.done) _state.update { it.copy(front = !it.front, ready = false) } }

    @SuppressLint("MissingPermission") // Экран записи открывается только с разрешениями на камеру и микрофон.
    fun start() {
        if (!_state.value.ready || recording != null || _state.value.done) return
        val target = FileOutputOptions.Builder(file).setDurationLimitMillis(LIMIT * 1000L).build()
        _state.update { it.copy(recording = true, seconds = 0.0, error = null) }
        recording = capture.output.prepareRecording(context, target).withAudioEnabled().start(main) { event ->
            if (closed) { if (event is VideoRecordEvent.Finalize) file.delete(); return@start }
            val seconds = event.recordingStats.recordedDurationNanos / 1e9
            if (event is VideoRecordEvent.Finalize) finished(seconds) else _state.update { it.copy(seconds = seconds) }
        }
    }

    /** Остановить, если ещё идёт запись, и отдать файл. */
    fun send(give: (File) -> Unit) {
        if (_state.value.done) { closed = true; give(file) } else { onReady = give; recording?.stop() }
    }

    fun close() {
        cameras?.unbindAll()
        if (closed) return
        closed = true
        if (recording == null) file.delete() else recording?.stop()
    }

    /** Запись кончилась: сами остановили, вышла минута или приложение свернули. Записанное годится в любом случае. */
    private fun finished(seconds: Double) {
        recording = null
        val give = onReady
        onReady = null
        if (seconds < SHORTEST || file.length() == 0L) {
            _state.update { it.copy(recording = false, seconds = 0.0, error = "Слишком коротко. Попробуйте ещё раз") }
            return
        }
        _state.update { it.copy(recording = false, done = true, seconds = seconds) }
        if (give != null) { closed = true; give(file) }
    }

    companion object {
        /** Секунд, не больше. */
        const val LIMIT = 60
        private const val SHORTEST = 0.5
        private const val BITS = 1_200_000
    }
}
