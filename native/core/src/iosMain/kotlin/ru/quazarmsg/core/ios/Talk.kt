package ru.quazarmsg.core.ios

import platform.Foundation.NSData
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.chat.VideoMeta

/** Переписка, открытая на экране чата: личный чат, группа, Спутник, чат Комнаты или ветка. Экран у них один. */
interface Talk {
    /** Сколько фото уходит одним сообщением. */
    val album: Int
    /** null — этой переписки больше нет. */
    fun watch(onEach: (ChatView?) -> Unit): Watch
    fun enter()
    fun leave()
    fun loadOlder()

    fun watchSearch(query: String, onEach: (Findings) -> Unit): Watch
    /** Искать дальше в прошлом. done(текст) — не вышло. */
    fun deeper(done: (String?) -> Unit)
    /** Долистать ленту до найденного. done(текст) — не вышло. */
    fun reach(id: String, done: (String?) -> Unit)

    fun send(text: String, replyTo: Message?)
    fun sendSticker(pack: String, id: String, replyTo: Message?)
    fun typing()
    fun edit(message: Message, text: String)
    fun delete(message: Message)
    fun hide(message: Message)
    fun react(message: Message, emoji: String)
    fun retry(key: String)
    fun discard(key: String)

    fun sendPhotos(shots: List<Shot>, caption: String, replyTo: Message?, done: (String?) -> Unit)
    /** video = null — просто файл. */
    fun sendFile(data: NSData, name: String, mime: String, video: VideoMeta?, cover: Shot?, replyTo: Message?, done: (String?) -> Unit)
    fun sendVoice(data: NSData, seconds: Double, levels: List<Int>, replyTo: Message?, done: (String?) -> Unit)
}

internal class ChatTalk(private val talks: Talks, private val chatId: String) : Talk {
    override val album = 6
    override fun watch(onEach: (ChatView?) -> Unit) = talks.watchChat(chatId, onEach)
    override fun enter() = talks.enter(chatId)
    override fun leave() = talks.leave(chatId)
    override fun loadOlder() = talks.loadOlder(chatId)
    override fun watchSearch(query: String, onEach: (Findings) -> Unit) = talks.watchSearch(chatId, query, onEach)
    override fun deeper(done: (String?) -> Unit) = talks.deeper(chatId, done)
    /** Искали в загруженном: листать некуда. */
    override fun reach(id: String, done: (String?) -> Unit) = done(null)
    override fun send(text: String, replyTo: Message?) = talks.send(chatId, text, replyTo)
    override fun sendSticker(pack: String, id: String, replyTo: Message?) = talks.sendSticker(chatId, pack, id, replyTo)
    override fun typing() = talks.typing(chatId)
    override fun edit(message: Message, text: String) = talks.edit(message, text)
    override fun delete(message: Message) = talks.delete(message)
    override fun hide(message: Message) = talks.hide(message)
    override fun react(message: Message, emoji: String) = talks.react(message, emoji)
    override fun retry(key: String) { talks.retry(key) }
    override fun discard(key: String) { talks.discard(key) }
    override fun sendPhotos(shots: List<Shot>, caption: String, replyTo: Message?, done: (String?) -> Unit) = talks.sendPhotos(chatId, shots, caption, replyTo, done)
    override fun sendFile(data: NSData, name: String, mime: String, video: VideoMeta?, cover: Shot?, replyTo: Message?, done: (String?) -> Unit) = talks.sendFile(chatId, data, name, mime, video, cover, replyTo, done)
    override fun sendVoice(data: NSData, seconds: Double, levels: List<Int>, replyTo: Message?, done: (String?) -> Unit) = talks.sendVoice(chatId, data, seconds, levels, replyTo, done)
}
