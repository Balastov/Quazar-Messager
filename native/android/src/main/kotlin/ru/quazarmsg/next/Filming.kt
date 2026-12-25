package ru.quazarmsg.next

import android.content.Context
import android.util.Log
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import livekit.org.webrtc.Camera2Enumerator
import livekit.org.webrtc.CameraVideoCapturer
import livekit.org.webrtc.EglBase
import livekit.org.webrtc.PeerConnectionFactory
import livekit.org.webrtc.SurfaceTextureHelper
import livekit.org.webrtc.VideoSource
import livekit.org.webrtc.VideoTrack
import ru.quazarmsg.core.call.LineEvents

/** Камеры телефона: какая выбрана и что с ней случилось, словами для человека. */
internal class Lens(private val context: Context, private val trouble: (String) -> Unit) {
    private val _front = MutableStateFlow(true)
    val front: StateFlow<Boolean> = _front

    /** null — камер на телефоне нет. */
    fun open(): CameraVideoCapturer? {
        val cameras = Camera2Enumerator(context)
        val names = cameras.deviceNames
        val name = names.firstOrNull { cameras.isFrontFacing(it) == _front.value } ?: names.firstOrNull() ?: return null
        _front.value = cameras.isFrontFacing(name)
        return cameras.createCapturer(name, watcher)
    }

    fun flip(camera: CameraVideoCapturer) = camera.switchCamera(object : CameraVideoCapturer.CameraSwitchHandler {
        override fun onCameraSwitchDone(front: Boolean) { _front.value = front }
        override fun onCameraSwitchError(why: String?) { Log.w("QuazarCall", "Камера не переключилась: $why") }
    })

    private val watcher = object : CameraVideoCapturer.CameraEventsHandler {
        override fun onCameraError(why: String?) { Log.w("QuazarCall", "Камера: $why"); trouble(BUSY) }
        override fun onCameraDisconnected() = trouble("Камеру заняло другое приложение")
        override fun onCameraFreezed(why: String?) { Log.w("QuazarCall", "Камера замерла: $why"); trouble(BUSY) }
        override fun onCameraOpening(name: String?) {}
        override fun onFirstFrameAvailable() {}
        override fun onCameraClosed() {}
    }

    companion object {
        const val NONE = "На этом телефоне нет камеры"
        const val BUSY = "Камера не включилась. Возможно, она занята другим приложением"
        /** Ближайший размер, который умеет камера; при слабой сети WebRTC уменьшит его сам. */
        const val WIDTH = 1280
        const val HEIGHT = 720
        const val RATE = 30
    }
}

/** Своя камера в звонке. Выключена — значит отпущена: огонёк гаснет, другим приложениям она свободна. */
internal class Filming(private val context: Context, private val factory: PeerConnectionFactory, private val graphics: EglBase.Context, private val events: LineEvents) {
    val film = Film()
    private val lens = Lens(context, events::blind)
    val front get() = lens.front
    private var source: VideoSource? = null
    var track: VideoTrack? = null; private set
    private var camera: CameraVideoCapturer? = null
    private var frames: SurfaceTextureHelper? = null
    val on get() = camera != null

    fun run(on: Boolean) {
        if (on == this.on) return
        if (!on) return stop()
        try {
            val fresh = lens.open() ?: return events.blind(Lens.NONE)
            val into = source ?: factory.createVideoSource(false).also { made -> source = made; track = factory.createVideoTrack("camera", made).apply { addSink(film) } }
            camera = fresh
            frames = SurfaceTextureHelper.create("QuazarCamera", graphics).also { fresh.initialize(it, context, into.capturerObserver) }
            fresh.startCapture(Lens.WIDTH, Lens.HEIGHT, Lens.RATE)
        } catch (e: Exception) { Log.w("QuazarCall", "Камера не включилась", e); stop(); events.blind(Lens.BUSY) }
    }

    fun flip() { camera?.let(lens::flip) }

    fun stop() {
        val old = camera ?: return
        camera = null
        try { old.stopCapture() } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
        old.dispose()
        frames?.dispose(); frames = null
    }

    fun close() { stop(); track?.dispose(); track = null; source?.dispose(); source = null }
}
