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
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.next.Pictures
import ru.quazarmsg.next.PickedFile
import ru.quazarmsg.next.PreparedPhoto
import ru.quazarmsg.next.RecordedVoice
import ru.quazarmsg.next.VoiceRecorder
import java.io.IOException

sealed interface Outgoing {
    data class Photo(val photo: PreparedPhoto) : Outgoing
    data class File(val file: PickedFile) : Outgoing
    data class Voice(val voice: RecordedVoice) : Outgoing
}

/** Отправка вложения: идёт, пока человек пишет дальше; не вышло — ждёт решения. */
data class Upload(val what: Outgoing, val replyTo: Message?, val error: String? = null)

/** Запись голосового: level — громкость сейчас, 0…1; live — ещё пишем, иначе ждём решения. */
data class Recording(val seconds: Double = 0.0, val level: Float = 0f, val live: Boolean = true)

/** Что человек набирает и делает в одном чате. Черновик живёт, пока открыто приложение. */
class ChatModel(val account: Account, val chatId: String, private val app: CoroutineScope) : ViewModel() {
    var draft by mutableStateOf(TextFieldValue()); private set
    var replyTo by mutableStateOf<Message?>(null); private set
    var editing by mutableStateOf<Message?>(null); private set
    /** Выбранное фото или файл, ещё не отправленные. */
    var picked by mutableStateOf<Outgoing?>(null); private set
    var upload by mutableStateOf<Upload?>(null); private set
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

    fun pick(resolver: ContentResolver, uri: Uri) = attempt { picked = Outgoing.Photo(Pictures.prepare(resolver, uri)) }
    fun pickFile(resolver: ContentResolver, uri: Uri) = attempt { picked = Outgoing.File(PickedFile.of(resolver, uri)) }
    fun dropPicked() { picked = null }

    fun sendPicked() {
        val what = picked ?: return
        picked = null
        attach(what)
    }

    private fun attach(what: Outgoing) {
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
        attempt { attach(Outgoing.Voice(done.finish() ?: throw IOException("Слишком коротко. Говорите и нажмите «Отправить»"))) }
    }

    fun dropRecording() { recorder?.cancel(); recorder = null; recording = null }
    override fun onCleared() = dropRecording()

    fun retryUpload() { upload?.let { upload(it.copy(error = null)) } }
    fun dropUpload() { if (upload?.error != null) upload = null }

    private fun upload(next: Upload) {
        upload = next
        app.launch(Dispatchers.Default) {
            try {
                when (val what = next.what) {
                    is Outgoing.Photo -> what.photo.run { account.sendPhoto(chatId, bytes, mime, width, height, next.replyTo) }
                    is Outgoing.File -> account.sendFile(chatId, what.file.read(), what.file.name, what.file.mime, next.replyTo)
                    is Outgoing.Voice -> what.voice.run { account.sendVoice(chatId, bytes, mime, seconds, wave, next.replyTo) }
                }
                upload = null
            } catch (e: CancellationException) { throw e }
            catch (_: OutOfMemoryError) { upload = next.copy(error = "телефону не хватило памяти") }
            catch (e: Exception) { upload = next.copy(error = e.message ?: "попробуйте ещё раз") }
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
}
