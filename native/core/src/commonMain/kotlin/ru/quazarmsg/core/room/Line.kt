package ru.quazarmsg.core.room

import kotlinx.coroutines.flow.StateFlow

/** Пропуск в голосовую комнату LiveKit от сервера Quazar. */
@kotlinx.serialization.Serializable
data class RoomTicket(val url: String, val token: String)

/** Почему разговор закончился без нас. */
enum class RoomEnd { Removed, Closed, OtherDevice, Broken }

/** Голос одной Комнаты. На Android и Apple это LiveKit, в проверках — подмена. Зовём по очереди, не одновременно. */
interface RoomLine {
    /** Громкость голосов по людям, 0…1; молчащих может не быть. */
    val voices: StateFlow<Map<String, Float>>
    /** У кого из остальных включён микрофон. */
    val open: StateFlow<Set<String>>
    /** Возвращается, когда мы внутри; не вышло — исключение. */
    suspend fun connect(ticket: RoomTicket)
    /** Своего голоса не было — начать, дальше — включать и выключать. */
    suspend fun microphone(on: Boolean)
    /** Никого не слышать. */
    fun deaf(on: Boolean)
    /** Не слышать этих людей: мы их заблокировали. */
    fun hush(people: Set<String>)
    fun close()
}

/** Что сообщает связь; зовут с любого потока. */
interface RoomEvents {
    fun lost()
    fun back()
    fun ended(why: RoomEnd)
    /** Можно ли нам говорить: модератор выключает микрофон, отбирая это право. */
    fun allowed(speak: Boolean)
    /** Микрофон занят или сломан. */
    fun voiceless()
}

fun interface RoomLines { fun open(events: RoomEvents): RoomLine }
