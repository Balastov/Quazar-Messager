package ru.quazarmsg.next.ui

import android.content.ContentResolver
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
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.next.Pictures
import ru.quazarmsg.next.PreparedPhoto

/** Отправка фото: идёт, пока человек пишет дальше; не вышло — ждёт решения. */
data class PhotoUpload(val photo: PreparedPhoto, val replyTo: Message?, val error: String? = null)

/** Что человек набирает и делает в одном чате. Черновик живёт, пока открыто приложение. */
class ChatModel(val account: Account, val chatId: String, private val app: CoroutineScope) : ViewModel() {
    var draft by mutableStateOf(TextFieldValue()); private set
    var replyTo by mutableStateOf<Message?>(null); private set
    var editing by mutableStateOf<Message?>(null); private set
    /** Выбранное фото, ещё не отправленное. */
    var picked by mutableStateOf<PreparedPhoto?>(null); private set
    var upload by mutableStateOf<PhotoUpload?>(null); private set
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

    fun pick(resolver: ContentResolver, uri: Uri) = attempt { picked = Pictures.prepare(resolver, uri) }
    fun dropPicked() { picked = null }

    fun sendPicked() {
        val photo = picked ?: return
        picked = null
        upload(PhotoUpload(photo, replyTo))
        replyTo = null
    }

    fun retryUpload() { upload?.let { upload(it.copy(error = null)) } }
    fun dropUpload() { if (upload?.error != null) upload = null }

    private fun upload(next: PhotoUpload) {
        upload = next
        app.launch(Dispatchers.Default) {
            try {
                account.sendPhoto(chatId, next.photo.bytes, next.photo.mime, next.photo.width, next.photo.height, next.replyTo)
                upload = null
            } catch (e: CancellationException) { throw e } catch (e: Exception) { upload = next.copy(error = e.message ?: "Фото не отправлено") }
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
