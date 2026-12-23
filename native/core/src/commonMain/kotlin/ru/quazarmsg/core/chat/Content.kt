package ru.quazarmsg.core.chat

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import ru.quazarmsg.core.api.QuazarJson
import ru.quazarmsg.core.crypto.Envelope
import kotlin.math.roundToInt

@Serializable
data class ImageRef(val id: String, val key: String, val mime: String, val w: Double, val h: Double, val size: Double = 0.0)

@Serializable
data class LinkPreview(val url: String, val title: String, val description: String = "", val site: String = "")

/** Что показывать в пузыре. Форматы — web/src/attachments/, web/src/stickers/, web/src/chat/. */
sealed interface Content {
    data class Text(val text: String) : Content
    data class Photos(val images: List<ImageRef>, val caption: String) : Content
    data class Voice(val seconds: Double) : Content
    data class File(val name: String, val size: Long) : Content
    data object Sticker : Content
    /** Зашифровано ключом, которого на этом устройстве нет. */
    data object Locked : Content
    /** Служебный формат, который эта версия ещё не показывает. */
    data object Unsupported : Content

    /** Одна строка для списка чатов, цитаты и уведомления. */
    fun preview(): String = when (this) {
        is Text -> Markup.plain(text).replace('\n', ' ').trim()
        is Photos -> (if (images.size > 1) "📷 ${images.size} фото" else "📷 Фото") + if (caption.isBlank()) "" else " · ${caption.trim()}"
        is Voice -> "🎤 Голосовое ${duration(seconds)}"
        is File -> "📎 $name"
        Sticker -> "Стикер"
        Locked -> "🔒 Сообщение пока не читается"
        Unsupported -> "Сообщение нового вида"
    }

    companion object {
        fun duration(seconds: Double): String {
            val s = seconds.roundToInt().coerceAtLeast(0)
            return "${s / 60}:${(s % 60).toString().padStart(2, '0')}"
        }
    }
}

/** Сообщение без обёрток пересылки и превью ссылки. */
data class Opened(val content: Content, val forwardedFrom: String? = null, val link: LinkPreview? = null)

object Payloads {
    private val ID = Regex("^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
    private val STICKER = Regex("^STK1:[a-z0-9_]{2,32}/[A-Za-z0-9_-]{1,64}$")
    private val IMAGE_TYPES = setOf("image/jpeg", "image/png", "image/gif", "image/webp")

    @Serializable private data class Forward(val from: String, val body: String)
    @Serializable private data class Linked(val body: String, val preview: LinkPreview? = null)
    @Serializable private data class Album(val images: List<ImageRef>, val text: String = "")
    @Serializable private data class VoiceBody(val id: String, val dur: Double)
    @Serializable private data class FileBody(val id: String, val name: String, val size: Double)

    fun open(payload: String): Opened {
        if (Envelope.isEncrypted(payload)) return Opened(Content.Locked)
        val forward = body<Forward>(payload, "FWD1:")?.takeIf { it.body.isNotEmpty() && !it.body.startsWith("FWD1:") }
        val inner = forward?.body ?: payload
        val linked = body<Linked>(inner, "LNK1:")?.takeIf { !it.body.startsWith("LNK1:") }
        val link = linked?.preview?.takeIf { it.title.isNotEmpty() && (it.url.startsWith("https://") || it.url.startsWith("http://")) }
        return Opened(content(linked?.body ?: inner), forward?.from?.take(64), link)
    }

    fun encodeImage(ref: ImageRef): String = "IMG1:" + QuazarJson.encodeToString(ref)

    private fun content(p: String): Content {
        body<ImageRef>(p, "IMG1:")?.takeIf(::valid)?.let { return Content.Photos(listOf(it), "") }
        body<Album>(p, "IMG2:")?.takeIf { it.images.size in 1..6 && it.images.all(::valid) }?.let { return Content.Photos(it.images, it.text) }
        body<VoiceBody>(p, "VOC1:")?.takeIf { ID.matches(it.id) && it.dur > 0 }?.let { return Content.Voice(it.dur) }
        body<FileBody>(p, "FILE1:")?.takeIf { ID.matches(it.id) && it.size >= 0 }?.let { return Content.File(fileName(it.name), it.size.toLong()) }
        if (STICKER.matches(p)) return Content.Sticker
        // Обращение в поддержку: показываем текст из него.
        if (p.startsWith("TKT1:")) {
            val text = body<JsonObject>(p, "TKT1:")?.get("text")?.let { runCatching { it.jsonPrimitive.contentOrNull }.getOrNull() }
            return if (text.isNullOrBlank()) Content.Unsupported else Content.Text(text)
        }
        return Content.Text(p)
    }

    private fun valid(ref: ImageRef) = ID.matches(ref.id) && ref.mime in IMAGE_TYPES && ref.w > 0 && ref.h > 0

    private fun fileName(name: String): String =
        name.replace('\\', '/').substringAfterLast('/').filter { it >= ' ' && it != '\u007f' }.trim().trim('.').ifEmpty { "file" }.take(255)

    private inline fun <reified T> body(payload: String, prefix: String): T? =
        if (!payload.startsWith(prefix)) null
        else try { QuazarJson.decodeFromString<T>(payload.substring(prefix.length)) } catch (_: IllegalArgumentException) { null }
}
