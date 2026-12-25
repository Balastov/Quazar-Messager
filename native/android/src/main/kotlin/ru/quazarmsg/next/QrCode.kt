package ru.quazarmsg.next

import android.content.Context
import android.util.Size
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.EncodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.BitMatrix
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import kotlinx.coroutines.CancellationException
import java.util.concurrent.Executors

object QrCode {
    /** Квадратики без полей: поле рисует экран. */
    fun draw(text: String): BitMatrix =
        QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 0, EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M))

    /** Яркость кадра построчно, в строке stride байт. null — QR в кадре нет. */
    fun read(luma: ByteArray, stride: Int, width: Int, height: Int): String? = try {
        QRCodeReader().decode(BinaryBitmap(HybridBinarizer(PlanarYUVLuminanceSource(luma, stride, height, 0, 0, width, height, false))), mapOf(DecodeHintType.TRY_HARDER to true)).text
    } catch (_: ReaderException) { null }
}

/** Камера ищет QR. onText приходит на главном потоке, пока не позвали close(). */
class QrScanner(private val context: Context, private val onText: (String) -> Unit) {
    private val main = ContextCompat.getMainExecutor(context)
    private val worker = Executors.newSingleThreadExecutor()
    private var stop: (() -> Unit)? = null
    @Volatile private var closed = false

    /** null — камера включилась; иначе что сказать человеку. */
    suspend fun show(owner: LifecycleOwner, view: PreviewView): String? = try {
        val cameras = ProcessCameraProvider.awaitInstance(context)
        val camera = listOf(CameraSelector.DEFAULT_BACK_CAMERA, CameraSelector.DEFAULT_FRONT_CAMERA).firstOrNull(cameras::hasCamera)
        if (closed) null
        else if (camera == null) "На этом телефоне нет камеры. Сверьте цифры"
        else {
            val preview = Preview.Builder().build().apply { surfaceProvider = view.surfaceProvider }
            val size = ResolutionSelector.Builder().setResolutionStrategy(ResolutionStrategy(Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER)).build()
            val frames = ImageAnalysis.Builder().setResolutionSelector(size).build().apply { setAnalyzer(worker, ::look) }
            cameras.bindToLifecycle(owner, camera, preview, frames)
            stop = { cameras.unbind(preview, frames) }
            null
        }
    } catch (e: CancellationException) { throw e } catch (_: Exception) { "Камера не включилась. Возможно, она занята другим приложением" }

    private fun look(frame: ImageProxy) = frame.use {
        val plane = frame.planes[0]
        // В последней строке хвоста до stride может не быть.
        val luma = ByteArray(plane.rowStride * frame.height).also { plane.buffer.rewind(); plane.buffer.get(it, 0, minOf(it.size, plane.buffer.remaining())) }
        val text = QrCode.read(luma, plane.rowStride, frame.width, frame.height) ?: return@use
        main.execute { if (!closed) onText(text) }
    }

    fun close() { closed = true; stop?.invoke(); worker.shutdown() }
}
