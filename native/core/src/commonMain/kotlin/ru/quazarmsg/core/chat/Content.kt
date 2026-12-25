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

/** Картинка, готовая к отправке. */
class PhotoFile(val bytes: ByteArray, val mime: String, val width: Int, val height: Int)

/** Видео внутри файла: размеры, длительность в секундах (0 — неизвестна) и кадр для обложки. round — «кружок»: показываем круглым. */
@Serializable
data class VideoMeta(val w: Double, val h: Double, val dur: Double = 0.0, val thumb: ImageRef? = null, val round: Boolean = false)

private val VIDEO = Regex("\\.(mp4|m4v|mov|webm|mkv|3gp)$", RegexOption.IGNORE_CASE)

/** Файл. mime — со слов отправителя, верить ему нельзя. */
@Serializable
data class FileRef(val id: String, val key: String, val name: String, val mime: String = "", val size: Double, val video: VideoMeta? = null) {
    /** Стоит попробовать открыть плеером: у старых сообщений поля video нет, судим по имени и типу. */
    val isVideo get() = video != null || VIDEO.containsMatchIn(name) || mime.startsWith("video/", ignoreCase = true)
}

/** Голосовое: wave — столбики громкости 0…31, dur — секунды. */
@Serializable
data class VoiceRef(val id: String, val key: String, val mime: String = "", val dur: Double, val size: Double = 0.0, val wave: List<Double> = emptyList()) {
    companion object {
        const val BARS = 48
        const val TOP = 31

        /** Громкость во время записи → столбики; тихая запись тоже выглядит волной. Как buildWave на сайте. */
        fun wave(levels: List<Int>): List<Double> {
            if (levels.isEmpty()) return List(BARS) { 0.0 }
            val peaks = List(BARS) { i ->
                val from = i * levels.size / BARS
                levels.subList(from, maxOf(from + 1, (i + 1) * levels.size / BARS)).max()
            }
            val top = peaks.max()
            return peaks.map { if (top <= 0) 0.0 else (it.toDouble() / top * TOP).roundToInt().toDouble() }
        }
    }
}

@Serializable
data class LinkPreview(val url: String, val title: String, val description: String = "", val site: String = "")

/** Что показывать в пузыре. Форматы — web/src/attachments/, web/src/stickers/, web/src/chat/. */
sealed interface Content {
    data class Text(val text: String) : Content
    data class Photos(val images: List<ImageRef>, val caption: String) : Content
    data class Voice(val ref: VoiceRef) : Content
    data class File(val ref: FileRef, val caption: String = "") : Content
    /** Анимация из набора: сам рисунок берём из каталога (Account.stickers). */
    data class Sticker(val pack: String, val id: String) : Content {
        /** В наборе Noto Emoji имя стикера — это коды самого эмодзи: его видно и без каталога. */
        val emoji: String? get() = if (pack != "noto") null else id.split('_').map { it.toIntOrNull(16)?.takeIf { code -> code in 0x20..0x1ffff && code !in 0xd800..0xdfff } ?: return null }
            .joinToString("") { code -> if (code < 0x10000) code.toChar().toString() else charArrayOf(Char(0xd7c0 + (code shr 10)), Char(0xdc00 + (code and 0x3ff))).concatToString() }
    }
    /** Зашифровано ключом, которого на этом устройстве нет. */
    data object Locked : Content
    /** Служебный формат, который эта версия ещё не показывает. */
    data object Unsupported : Content

    /** Одна строка для списка чатов, цитаты и уведомления. */
    fun preview(): String = when (this) {
        is Text -> Markup.plain(text).replace('\n', ' ').trim()
        is Photos -> (if (images.size > 1) "📷 ${images.size} фото" else "📷 Фото") + if (caption.isBlank()) "" else " · ${caption.trim()}"
        is Voice -> "🎤 Голосовое ${duration(ref.dur)}"
        is File -> if (ref.video?.round == true) "🎬 Кружок ${duration(ref.video.dur)}" else (if (ref.isVideo) "🎬 " else "📎 ") + ref.name + if (caption.isBlank()) "" else " · ${caption.trim()}"
        is Sticker -> listOfNotNull("Стикер", emoji).joinToString(" ")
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
    /** Больше фото в одном сообщении сервер не примет. */
    const val ALBUM = 6

    private val ID = Regex("^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
    private val STICKER = Regex("^STK1:([a-z0-9_]{2,32})/([A-Za-z0-9_-]{1,64})$")
    internal val IMAGE_TYPES = setOf("image/jpeg", "image/png", "image/gif", "image/webp")

    @Serializable private data class Forward(val from: String, val body: String)
    @Serializable private data class Linked(val body: String, val preview: LinkPreview? = null)
    @Serializable private data class Captioned(val file: FileRef, val text: String)
    @Serializable private data class Album(val images: List<ImageRef>, val text: String = "")

    fun open(payload: String): Opened {
        if (Envelope.isEncrypted(payload)) return Opened(Content.Locked)
        val forward = body<Forward>(payload, "FWD1:")?.takeIf { it.body.isNotEmpty() && !it.body.startsWith("FWD1:") }
        val inner = forward?.body ?: payload
        val linked = body<Linked>(inner, "LNK1:")?.takeIf { !it.body.startsWith("LNK1:") }
        val link = linked?.preview?.takeIf { it.title.isNotEmpty() && (it.url.startsWith("https://") || it.url.startsWith("http://")) }
        return Opened(content(linked?.body ?: inner), forward?.from?.take(64), link)
    }

    fun encodeImage(ref: ImageRef): String = "IMG1:" + QuazarJson.encodeToString(ref)
    /** Одно фото без подписи — по-старому: его понимают и прежние версии. */
    fun encodeAlbum(images: List<ImageRef>, caption: String): String =
        if (images.size == 1 && caption.isEmpty()) encodeImage(images[0]) else "IMG2:" + QuazarJson.encodeToString(Album(images, caption))
    fun encodeFile(ref: FileRef): String = "FILE1:" + QuazarJson.encodeToString(ref)
    /** Файл с подписью — так бывает только в Звёздах. */
    fun encodeFile(ref: FileRef, caption: String): String = if (caption.isBlank()) encodeFile(ref) else "FILE2:" + QuazarJson.encodeToString(Captioned(ref, caption))
    /** Текст, который показываем буквально, даже если он похож на служебную запись. */
    fun encodeText(text: String): String = "TXT1:$text"
    fun encodeLink(body: String, link: LinkPreview): String = "LNK1:" + QuazarJson.encodeToString(Linked(body, link))
    fun encodeSticker(pack: String, id: String): String = "STK1:$pack/$id"
    fun encodeVoice(ref: VoiceRef): String = "VOC1:" + QuazarJson.encodeToString(ref)

    private fun content(p: String): Content {
        if (p.startsWith("TXT1:")) return Content.Text(p.substring(5))
        body<Captioned>(p, "FILE2:")?.let { both -> (content(encodeFile(both.file)) as? Content.File)?.let { return it.copy(caption = both.text) } }
        body<ImageRef>(p, "IMG1:")?.takeIf(::valid)?.let { return Content.Photos(listOf(it), "") }
        body<Album>(p, "IMG2:")?.takeIf { it.images.size in 1..ALBUM && it.images.all(::valid) }?.let { return Content.Photos(it.images, it.text) }
        body<VoiceRef>(p, "VOC1:")?.takeIf { ID.matches(it.id) && it.dur > 0 }?.let { return Content.Voice(it.copy(wave = it.wave.take(VoiceRef.BARS).map { v -> v.coerceIn(0.0, VoiceRef.TOP.toDouble()) })) }
        file(p)?.takeIf { ID.matches(it.id) && it.size >= 0 }?.let { return Content.File(it.copy(name = fileName(it.name), video = it.video?.let(::video))) }
        STICKER.matchEntire(p)?.destructured?.let { (pack, id) -> return Content.Sticker(pack, id) }
        // Обращение в поддержку: показываем текст из него.
        if (p.startsWith("TKT1:")) {
            val text = body<JsonObject>(p, "TKT1:")?.get("text")?.let { runCatching { it.jsonPrimitive.contentOrNull }.getOrNull() }
            return if (text.isNullOrBlank()) Content.Unsupported else Content.Text(text)
        }
        return Content.Text(p)
    }

    /** Испорченное поле video не мешает файлу остаться файлом. */
    private fun file(p: String): FileRef? = body<FileRef>(p, "FILE1:")
        ?: body<JsonObject>(p, "FILE1:")?.let { raw -> body<FileRef>("FILE1:" + JsonObject(raw - "video"), "FILE1:") }

    private fun video(meta: VideoMeta): VideoMeta? =
        if (meta.w !in 1.0..SIDE || meta.h !in 1.0..SIDE) null else meta.copy(dur = meta.dur.coerceAtLeast(0.0), thumb = meta.thumb?.takeIf(::valid))

    private const val SIDE = 16384.0
    private fun valid(ref: ImageRef) = ID.matches(ref.id) && ref.mime in IMAGE_TYPES && ref.w > 0 && ref.h > 0

    fun fileName(name: String): String =
        name.replace('\\', '/').substringAfterLast('/').filter { it >= ' ' && it != '\u007f' }.trim().trim('.').ifEmpty { "file" }.take(255)

    private inline fun <reified T> body(payload: String, prefix: String): T? =
        if (!payload.startsWith(prefix)) null
        else try { QuazarJson.decodeFromString<T>(payload.substring(prefix.length)) } catch (_: IllegalArgumentException) { null }
}
