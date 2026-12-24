package ru.quazarmsg.next.ui

import kotlinx.coroutines.flow.StateFlow
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.History
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.star.StarMessage

/** Куда уходит набранное и выбранное: личный чат, Спутник или ветка. Неудача — исключение с понятным текстом. */
interface Talk {
    /** Только там, где по истории ищут. */
    val history: StateFlow<History>
    /** Сколько фото помещается в одно сообщение. */
    val album: Int
    suspend fun typing() {}
    /** Сам не бросает: неотправленное остаётся в очереди с причиной. */
    suspend fun send(text: String, replyTo: Message?)
    suspend fun attach(what: Outgoing, replyTo: Message?)
    suspend fun edit(message: Message, text: String)
    suspend fun react(message: Message, emoji: String)
    suspend fun delete(message: Message)
    suspend fun hide(message: Message) {}
    suspend fun loadOlder()
    suspend fun retry(clientId: String)
    fun discard(clientId: String)
}

class ChatTalk(private val account: Account, private val id: String) : Talk {
    override val history get() = account.history(id)
    override val album = Payloads.ALBUM
    override suspend fun typing() = account.typing(id)
    override suspend fun send(text: String, replyTo: Message?) { account.sendText(id, text, replyTo) }
    override suspend fun attach(what: Outgoing, replyTo: Message?) {
        when (what) {
            is Outgoing.Photos -> account.sendPhotos(id, what.photos, what.caption, replyTo)
            is Outgoing.Video -> account.sendVideo(id, what.file.read(), what.file.name, what.file.mime, what.meta, what.cover, replyTo)
            is Outgoing.Round -> account.sendVideo(id, what.bytes, "Кружок.mp4", "video/mp4", what.meta, what.cover, replyTo)
            is Outgoing.File -> account.sendFile(id, what.file.read(), what.file.name, what.file.mime, replyTo)
            is Outgoing.Voice -> what.voice.run { account.sendVoice(id, bytes, mime, seconds, wave, replyTo) }
        }
    }
    override suspend fun edit(message: Message, text: String) { account.edit(message, text) }
    override suspend fun react(message: Message, emoji: String) { account.react(message, emoji) }
    override suspend fun delete(message: Message) { account.delete(message) }
    override suspend fun hide(message: Message) { account.hide(message) }
    override suspend fun loadOlder() { account.loadOlder(id) }
    override suspend fun retry(clientId: String) = account.retry(clientId)
    override fun discard(clientId: String) = account.discard(clientId)
}

/** Спутник, а с root — ветка в нём. */
class StarTalk(account: Account, private val starId: String, private val channelId: String, private val root: String?) : Talk {
    private val stars = account.stars
    private val feed = if (root == null) stars.feed(channelId) else stars.thread(root)
    override val history get() = throw UnsupportedOperationException("В Спутниках приложение пока не ищет")
    override val album = 1

    fun original(message: Message?): StarMessage? = feed.value.messages.firstOrNull { it.id == message?.id }

    override suspend fun send(text: String, replyTo: Message?) = stars.send(starId, channelId, text, replyTo, root)
    override suspend fun attach(what: Outgoing, replyTo: Message?) {
        when (what) {
            is Outgoing.Photos -> what.photos.single().let { stars.sendFile(starId, channelId, it.bytes, "Фото.jpg", it.mime, what.caption, replyTo = replyTo, threadId = root) }
            is Outgoing.Video -> stars.sendFile(starId, channelId, what.file.read(), what.file.name, what.file.mime, video = what.meta, cover = what.cover, replyTo = replyTo, threadId = root)
            is Outgoing.File -> stars.sendFile(starId, channelId, what.file.read(), what.file.name, what.file.mime, replyTo = replyTo, threadId = root)
            is Outgoing.Round, is Outgoing.Voice -> throw UnsupportedOperationException("В Звёздах такого нет")
        }
    }
    override suspend fun edit(message: Message, text: String) { original(message)?.let { stars.edit(it, text) } }
    override suspend fun react(message: Message, emoji: String) { original(message)?.let { stars.react(it, emoji) } }
    override suspend fun delete(message: Message) { original(message)?.let { stars.delete(it) } }
    override suspend fun loadOlder() { if (root == null) stars.loadOlder(starId, channelId) }
    override suspend fun retry(clientId: String) = stars.retry(starId, channelId, clientId)
    override fun discard(clientId: String) = stars.discard(clientId)
}
