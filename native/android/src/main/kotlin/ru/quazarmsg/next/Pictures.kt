package ru.quazarmsg.next

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.exifinterface.media.ExifInterface
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.ImageRef
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlin.math.max
import kotlin.math.roundToInt

/** Фото, готовое к отправке. */
class PreparedPhoto(val bytes: ByteArray, val width: Int, val height: Int) { val mime get() = "image/jpeg" }

sealed interface Picture {
    data class Ready(val image: ImageBitmap) : Picture
    /** Вложения больше нет на сервере. */
    data object Gone : Picture
    data object Failed : Picture
}

/** Расшифрованные картинки держим только в памяти. */
class Pictures {
    private val memory = object : LruCache<String, ImageBitmap>((Runtime.getRuntime().maxMemory() / 6 / 1024).toInt()) {
        override fun sizeOf(key: String, value: ImageBitmap) = value.width * value.height * 4 / 1024 + 1
    }
    /** Расшифровка и разбор больших фото: не больше двух сразу, чтобы хватило памяти. */
    private val gate = Semaphore(2)

    fun cachedPhoto(ref: ImageRef, side: Int): ImageBitmap? = memory["${ref.id}@$side"]
    fun cachedAvatar(path: String): ImageBitmap? = memory[path]

    suspend fun photo(account: Account, chatId: String, ref: ImageRef, side: Int): Picture = load("${ref.id}@$side", side) { account.image(chatId, ref) }
    suspend fun avatar(account: Account, path: String): Picture = load(path, AVATAR_SIDE) { account.avatar(path) }

    private suspend fun load(name: String, side: Int, bytes: suspend () -> ByteArray?): Picture {
        memory[name]?.let { return Picture.Ready(it) }
        return withContext(Dispatchers.Default) {
            gate.withPermit {
                try {
                    val data = bytes() ?: return@withPermit Picture.Gone
                    val image = decode(data, side)?.asImageBitmap() ?: return@withPermit Picture.Gone
                    memory.put(name, image)
                    Picture.Ready(image)
                } catch (e: CancellationException) { throw e } catch (_: Exception) { Picture.Failed }
            }
        }
    }

    fun clear() = memory.evictAll()

    companion object {
        private const val AVATAR_SIDE = 256
        private const val SEND_SIDE = 2048

        /** Не меньше side по большой стороне (если исходник не меньше), но без лишних мегапикселей. */
        private fun decode(data: ByteArray, side: Int): Bitmap? {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
            return BitmapFactory.decodeByteArray(data, 0, data.size, BitmapFactory.Options().apply { inSampleSize = sample(bounds, side) })
        }

        private fun sample(bounds: BitmapFactory.Options, side: Int): Int {
            var step = 1
            while (max(bounds.outWidth, bounds.outHeight) / (step * 2) >= side) step *= 2
            return step
        }

        /**
         * Фото перед отправкой: повёрнуто как надо, до 2048 точек, JPEG. Сведения о съёмке (место, камера)
         * при этом пропадают — и должны.
         */
        suspend fun prepare(resolver: ContentResolver, uri: Uri): PreparedPhoto = withContext(Dispatchers.IO) {
            fun open() = resolver.openInputStream(uri) ?: throw IOException("Не удалось открыть фото")
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            open().use { BitmapFactory.decodeStream(it, null, bounds) }
            val options = BitmapFactory.Options().apply { inSampleSize = sample(bounds, SEND_SIDE) }
            val source = open().use { BitmapFactory.decodeStream(it, null, options) } ?: throw IOException("Этот формат фото не поддерживается")
            val exif = runCatching { open().use(::ExifInterface) }.getOrNull()
            val scale = minOf(1f, SEND_SIDE.toFloat() / max(source.width, source.height))
            val matrix = Matrix().apply {
                postScale(scale, scale)
                if (exif?.isFlipped == true) postScale(-1f, 1f)
                postRotate(exif?.rotationDegrees?.toFloat() ?: 0f)
            }
            val turned = Bitmap.createBitmap(source, 0, 0, source.width, source.height, matrix, true)
            // Прозрачное ложится на белое: в JPEG прозрачности нет.
            val flat = Bitmap.createBitmap(turned.width, turned.height, Bitmap.Config.ARGB_8888)
            android.graphics.Canvas(flat).apply { drawColor(android.graphics.Color.WHITE); drawBitmap(turned, 0f, 0f, null) }
            val out = ByteArrayOutputStream()
            flat.compress(Bitmap.CompressFormat.JPEG, 85, out)
            PreparedPhoto(out.toByteArray(), flat.width, flat.height)
        }

        fun thumbnail(photo: PreparedPhoto): ImageBitmap? = decode(photo.bytes, 1024)?.asImageBitmap()

        /** Размер на экране в точках: по ширине до maxWidth, по высоте до maxHeight. */
        fun fit(w: Double, h: Double, maxWidth: Int, maxHeight: Int): Pair<Int, Int> {
            val k = minOf(maxWidth / w, maxHeight / h)
            return (w * k).roundToInt().coerceIn(minOf(72, maxWidth), maxWidth) to (h * k).roundToInt().coerceIn(72, maxHeight)
        }
    }
}
