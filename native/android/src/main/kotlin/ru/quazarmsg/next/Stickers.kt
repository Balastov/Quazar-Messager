package ru.quazarmsg.next

import android.util.LruCache
import com.airbnb.lottie.LottieComposition
import com.airbnb.lottie.LottieCompositionFactory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.Content

/** Разобранные анимации стикеров. */
class Stickers {
    private val memory = LruCache<String, LottieComposition>(48)
    /** В панели стикеров десятки: разбираем по нескольку, чтобы не задерживать остальное. */
    private val gate = Semaphore(3)

    fun cached(sticker: Content.Sticker): LottieComposition? = memory[key(sticker)]

    /** null — такого стикера нет или он не загрузился. */
    suspend fun load(account: Account, sticker: Content.Sticker): LottieComposition? {
        cached(sticker)?.let { return it }
        return withContext(Dispatchers.Default) {
            gate.withPermit {
                try {
                    if (find(account, sticker) == null) account.loadStickers()
                    find(account, sticker)?.let { parse(account.stickerFile(it)) }?.also { memory.put(key(sticker), it) }
                } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
            }
        }
    }

    private fun find(account: Account, sticker: Content.Sticker) = account.stickers.value.firstOrNull { it.id == sticker.pack }?.stickers?.firstOrNull { it.id == sticker.id }
    private fun key(sticker: Content.Sticker) = "${sticker.pack}/${sticker.id}"

    companion object {
        fun parse(bytes: ByteArray): LottieComposition? = LottieCompositionFactory.fromJsonInputStreamSync(bytes.inputStream(), null).value
    }
}
