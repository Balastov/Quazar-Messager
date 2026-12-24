package ru.quazarmsg.next.ui

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.FileRef
import ru.quazarmsg.core.chat.ImageRef
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.chat.PhotoFile
import ru.quazarmsg.core.chat.VideoMeta
import ru.quazarmsg.next.Movie
import ru.quazarmsg.next.Pictures
import ru.quazarmsg.next.PickedFile
import ru.quazarmsg.next.RecordedVoice
import ru.quazarmsg.next.Shared
import ru.quazarmsg.next.VoiceRecorder
import java.io.File
import java.io.IOException

sealed interface Outgoing {
    data class Photos(val photos: List<PhotoFile>, val caption: String = "") : Outgoing
    data class Video(val file: PickedFile, val meta: VideoMeta, val cover: PhotoFile?) : Outgoing
    class Round(val bytes: ByteArray, val meta: VideoMeta, val cover: PhotoFile?) : Outgoing
    data class File(val file: PickedFile) : Outgoing
    data class Voice(val voice: RecordedVoice) : Outgoing
}

/** Отправка вложений по порядку: идёт, пока человек пишет дальше; не вышло — остаток ждёт решения. */
data class Upload(val what: List<Outgoing>, val replyTo: Message?, val error: String? = null)

/** Запись голосового: level — громкость сейчас, 0…1; live — ещё пишем, иначе ждём решения. */
data class Recording(val seconds: Double = 0.0, val level: Float = 0f, val live: Boolean = true)

/** Альбом, открытый на весь экран. */
data class Viewing(val images: List<ImageRef>, val index: Int)

/** Что человек набирает и делает в одном чате. Черновик живёт, пока открыто приложение. */
class ChatModel(val account: Account, val chatId: String, private val app: CoroutineScope, private val movie: (FileRef) -> Movie) : ViewModel() {
    var draft by mutableStateOf(TextFieldValue()); private set
    var replyTo by mutableStateOf<Message?>(null); private set
    var editing by mutableStateOf<Message?>(null); private set
    /** Выбранные фото, видео или файл, ещё не отправленные. */
    var picked by mutableStateOf<List<Outgoing>>(emptyList()); private set
    /** Выбранное ещё читаем и уменьшаем. */
    var preparing by mutableStateOf(false); private set
    var caption by mutableStateOf("")
    /** Открытое на весь экран: здесь, чтобы пережить поворот телефона. */
    var viewing by mutableStateOf<Viewing?>(null)
    var watching by mutableStateOf<Movie?>(null); private set
    var upload by mutableStateOf<Upload?>(null); private set
    /** Поиск в чате; null — не ищем. */
    var query by mutableStateOf<String?>(null)
    var deepening by mutableStateOf(false); private set
    /** Сообщение, к которому нужно перейти в ленте. */
    var target by mutableStateOf<String?>(null)
    var recording by mutableStateOf<Recording?>(null); private set
    private var recorder: VoiceRecorder? = null
    private var beforeEdit = TextFieldValue()

    private val _problems = Channel<String>(Channel.CONFLATED)
    /** Короткие сообщения о неудаче. */
    val problems = _problems.receiveAsFlow()

    fun type(value: TextFieldValue) {
        val changed = value.text != draft.text
        draft = value
        if (changed && value.text.isNotBlank() && editing == null) attempt { account.typing(chatId) }
    }

    fun reply(message: Message) { cancelEdit(); replyTo = message }

    fun edit(message: Message) {
        val text = (Payloads.open(message.payload).content as? Content.Text)?.text ?: return
        if (editing == null) beforeEdit = draft
        replyTo = null
        editing = message
        draft = TextFieldValue(text, TextRange(text.length))
    }

    fun cancelExtra() { if (editing != null) cancelEdit() else replyTo = null }
    private fun cancelEdit() { if (editing != null) { editing = null; draft = beforeEdit; beforeEdit = TextFieldValue() } }

    fun send() {
        val text = draft.text.trim()
        if (text.isEmpty()) return
        val edited = editing
        if (edited != null) {
            attempt {
                if (text != edited.payload) account.edit(edited, text)
                if (editing?.id == edited.id) cancelEdit()
            }
            return
        }
        val reply = replyTo
        draft = TextFieldValue()
        replyTo = null
        // Очередь пишется на диск: доводим до конца, даже если чат закрыли.
        app.launch { account.sendText(chatId, text, reply) }
    }

    fun sendSticker(sticker: Content.Sticker) {
        val reply = replyTo
        replyTo = null
        app.launch { account.sendText(chatId, Payloads.encodeSticker(sticker.pack, sticker.id), reply) }
    }

    /** Искать дальше в прошлом: десять страниц за раз. */
    fun deeper() {
        if (deepening) return
        deepening = true
        attempt {
            try {
                val history = account.history(chatId)
                repeat(10) {
                    val before = history.first { !it.loading }
                    if (before.complete) return@attempt
                    account.loadOlder(chatId)
                    val after = history.first { !it.loading }
                    if (after.messages.size == before.messages.size && !after.complete) throw IOException(after.error ?: "Не удалось загрузить историю")
                }
            } finally { deepening = false }
        }
    }

    /** Фото уйдут одним альбомом, каждое видео — своим сообщением. */
    fun pick(resolver: ContentResolver, uris: List<Uri>) = prepare { gather(resolver, uris, Payloads.ALBUM) }

    /** Из другого приложения: текст встаёт в поле ввода, остальное — на последний взгляд перед отправкой. */
    fun take(resolver: ContentResolver, shared: Shared) {
        cancelEdit()
        if (shared.text.isNotEmpty()) listOf(draft.text, shared.text).filter { it.isNotBlank() }.joinToString("\n").let { draft = TextFieldValue(it, TextRange(it.length)) }
        if (shared.uris.isNotEmpty()) prepare { gather(resolver, shared.uris, SHARED) }
    }

    private suspend fun gather(resolver: ContentResolver, uris: List<Uri>, limit: Int) {
        val photos = ArrayList<PhotoFile>()
        val others = ArrayList<Outgoing>()
        // Старые телефоны без системного выбора фото предела не знают.
        if (uris.size > limit) _problems.send("За раз можно отправить $limit, остальные не взяли")
        for (uri in uris.take(limit)) {
            try { if (resolver.getType(uri)?.startsWith("image/") == true) photos += Pictures.prepare(resolver, uri) else others += fileOrVideo(resolver, uri) }
            catch (e: IOException) { _problems.send(e.message ?: "Не удалось открыть выбранное") }
            catch (_: SecurityException) { _problems.send("Другое приложение не дало прочитать файл") }
        }
        if (photos.isNotEmpty()) caption = if (editing == null) draft.text else ""
        picked = photos.chunked(Payloads.ALBUM).map { Outgoing.Photos(it) } + others
    }

    fun pickFile(resolver: ContentResolver, uri: Uri) = prepare { picked = listOf(fileOrVideo(resolver, uri)) }

    private suspend fun fileOrVideo(resolver: ContentResolver, uri: Uri): Outgoing {
        val file = PickedFile.of(resolver, uri)
        val (meta, cover) = (if (file.mime.startsWith("video/")) Movie.probe(resolver, uri) else null) ?: return Outgoing.File(file)
        return Outgoing.Video(file, meta, cover)
    }

    private fun prepare(block: suspend () -> Unit) {
        preparing = true
        attempt { try { block() } finally { preparing = false } }
    }

    fun dropPicked() { picked = emptyList(); caption = "" }

    fun sendPicked() {
        // Подпись одна, даже если фото не поместились в один альбом.
        val captioned = picked.indexOfFirst { it is Outgoing.Photos }
        val what = picked.mapIndexed { i, it -> if (i == captioned) (it as Outgoing.Photos).copy(caption = caption.trim()) else it }
        if (what.isEmpty()) return
        // Набранное в поле сообщения стало подписью.
        if (editing == null && what.any { it is Outgoing.Photos }) draft = TextFieldValue()
        dropPicked()
        attach(what)
    }

    /** Открыть видео; кружок, который уже открыт, — остановить или продолжить. */
    fun watch(file: FileRef) {
        watching?.let { if (it.file.id == file.id) return it.toggle() }
        closeMovie()
        val fresh = movie(file).also { watching = it }
        // Кружок играет прямо в ленте: доиграл или не открылся — снова обложка.
        if (file.video?.round == true) viewModelScope.launch {
            val last = fresh.state.first { it.error != null || it.ready && !it.playing && it.total > 0 && it.seconds >= it.total }
            last.error?.let { _problems.send(it) }
            if (watching === fresh) closeMovie()
        }
    }

    /** Записанный кружок: файл из кэша читаем и сразу стираем. */
    fun sendRound(resolver: ContentResolver, file: File) = prepare {
        val (bytes, probe) = try { withContext(Dispatchers.IO) { file.readBytes() } to Movie.probe(resolver, Uri.fromFile(file)) } finally { file.delete() }
        val (meta, cover) = probe ?: throw IOException("Кружок не записался. Попробуйте ещё раз")
        attach(listOf(Outgoing.Round(bytes, meta.copy(round = true), cover)))
    }
    fun closeMovie() { watching?.close(); watching = null }

    private fun attach(what: List<Outgoing>) {
        upload(Upload(what, replyTo))
        replyTo = null
    }

    fun record(context: Context) {
        if (recorder != null) return
        attempt {
            val live = VoiceRecorder(context).also { recorder = it }
            recording = Recording()
            while (recorder === live) { val level = live.sample(); recording = Recording(live.seconds, level, live.running); delay(100) }
        }
    }

    /** Ушли из приложения: в фоне микрофон всё равно молчит. Записанное остаётся и ждёт решения. */
    fun pauseRecording() { recorder?.halt() }

    fun sendRecording() {
        val done = recorder ?: return
        recorder = null
        recording = null
        attempt { attach(listOf(Outgoing.Voice(done.finish() ?: throw IOException("Слишком коротко. Говорите и нажмите «Отправить»")))) }
    }

    fun dropRecording() { recorder?.cancel(); recorder = null; recording = null }
    override fun onCleared() { dropRecording(); closeMovie() }

    fun retryUpload() { upload?.let { upload(it.copy(error = null)) } }
    fun dropUpload() { if (upload?.error != null) upload = null }

    private fun upload(next: Upload) {
        upload = next
        app.launch(Dispatchers.Default) {
            var left = next
            try {
                while (left.what.isNotEmpty()) {
                    upload = left
                    when (val what = left.what.first()) {
                        is Outgoing.Photos -> account.sendPhotos(chatId, what.photos, what.caption, left.replyTo)
                        is Outgoing.Video -> account.sendVideo(chatId, what.file.read(), what.file.name, what.file.mime, what.meta, what.cover, left.replyTo)
                        is Outgoing.Round -> account.sendVideo(chatId, what.bytes, "Кружок.mp4", "video/mp4", what.meta, what.cover, left.replyTo)
                        is Outgoing.File -> account.sendFile(chatId, what.file.read(), what.file.name, what.file.mime, left.replyTo)
                        is Outgoing.Voice -> what.voice.run { account.sendVoice(chatId, bytes, mime, seconds, wave, left.replyTo) }
                    }
                    // Ушедшее второй раз не отправляем, даже если дальше не получится.
                    left = Upload(left.what.drop(1), null)
                }
                upload = null
            } catch (e: CancellationException) { throw e }
            catch (_: OutOfMemoryError) { upload = left.copy(error = "телефону не хватило памяти") }
            catch (e: Exception) { upload = left.copy(error = e.message ?: "попробуйте ещё раз") }
        }
    }

    fun react(message: Message, emoji: String) = attempt { account.react(message, emoji) }
    fun delete(message: Message) = attempt { account.delete(message) }
    fun hide(message: Message) = attempt { account.hide(message) }
    fun loadOlder() = attempt { account.loadOlder(chatId) }
    fun retry(clientId: String) = account.retry(clientId)
    fun discard(clientId: String) = account.discard(clientId)

    private fun attempt(block: suspend () -> Unit) {
        viewModelScope.launch { try { block() } catch (e: CancellationException) { throw e } catch (e: Exception) { _problems.send(e.message ?: "Не получилось") } }
    }

    private companion object {
        /** Сколько вложений берём из другого приложения за раз. */
        const val SHARED = 30
    }
}
