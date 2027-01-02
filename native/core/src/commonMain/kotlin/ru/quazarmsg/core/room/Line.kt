package ru.quazarmsg.core.room

import kotlinx.coroutines.flow.StateFlow

/** Пропуск в голосовую комнату LiveKit от сервера Quazar. */
@kotlinx.serialization.Serializable
data class RoomTicket(val url: String, val token: String)

/** Почему разговор закончился без нас. */
enum class RoomEnd { Removed, Closed, OtherDevice, Broken }

/** Чья-то камера или показанный экран. */
data class Picture(val userId: String, val screen: Boolean = false)

/** Голос и видео одной Комнаты. На Android и Apple это LiveKit, в проверках — подмена. Зовём по очереди, не одновременно. */
interface RoomLine {
    /** Громкость голосов по людям, 0…1; молчащих может не быть. */
    val voices: StateFlow<Map<String, Float>>
    /** У кого из остальных включён микрофон. */
    val open: StateFlow<Set<String>>
    /** Кто ещё внутри и как его зовут: нужно тем, кому состав Комнаты не присылает сервер. */
    val people: StateFlow<Map<String, String>>
    /** Что можно посмотреть, вместе со своей камерой. */
    val pictures: StateFlow<Set<Picture>>
    /** Возвращается, когда мы внутри; не вышло — исключение. */
    suspend fun connect(ticket: RoomTicket)
    /** Своего голоса не было — начать, дальше — включать и выключать. */
    suspend fun microphone(on: Boolean)
    /**
     * Включить или выключить свою камеру; не вышло — исключение. Мест для камер мало, и раздаёт их сервер:
     * seat занимает место перед включением и отдаёт после выключения.
     */
    suspend fun camera(on: Boolean, seat: suspend () -> Unit)
    /** Другая камера телефона. */
    fun flip()
    /** Никого не слышать. */
    fun deaf(on: Boolean)
    /** Кого слышно тише или громче обычного: 0 — совсем не слышно, 2 — вдвое громче. Остальных — как есть. */
    fun volumes(levels: Map<String, Float>)
    /** Не слышать этих людей: мы их заблокировали. */
    fun hush(people: Set<String>)
    fun close()
}

/** Мы в Комнате не участник Звезды, а ученик «Путеводной»: code — по какой ссылке, id — под каким именем нас знает связь. */
data class RoomGuest(val code: String, val id: String, val name: String)

/** Пропуск ученика: всё, что участник просит у сервера как участник, он просит по ключу своего устройства. */
internal interface RoomPass {
    val guest: RoomGuest
    suspend fun ticket(): RoomTicket
    suspend fun camera(on: Boolean)
    suspend fun screen(on: Boolean)
    suspend fun quiet(micOff: Boolean, soundOff: Boolean)
    suspend fun hand(up: Boolean)
    /** Войти не вышло. */
    fun failed()
    /** null — вышли сами. */
    fun left(why: RoomEnd?)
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
    /** Камера погасла сама; why — почему, словами для человека, null — забрали право. */
    fun dark(why: String?)
}

fun interface RoomLines { fun open(events: RoomEvents): RoomLine }
