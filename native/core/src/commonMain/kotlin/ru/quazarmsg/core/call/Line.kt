package ru.quazarmsg.core.call

import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonTransformingSerializer

/** Адреса STUN и TURN: через них телефоны находят дорогу друг к другу. */
@Serializable
data class IceServer(
    @Serializable(with = OneOrMany::class) val urls: List<String>,
    val username: String? = null, val credential: String? = null,
)

@Serializable
data class IceServers(val iceServers: List<IceServer> = emptyList())

/** Сервер присылает и список, и одну строку. */
internal object OneOrMany : JsonTransformingSerializer<List<String>>(ListSerializer(String.serializer()) as KSerializer<List<String>>) {
    override fun transformDeserialize(element: JsonElement): JsonElement = element as? JsonArray ?: JsonArray(listOf(element))
}

/** Один из возможных путей для звука; поля — как в браузере (RTCIceCandidateInit). */
@Serializable
data class IceCandidate(val candidate: String, val sdpMid: String? = null, val sdpMLineIndex: Int? = null)

enum class Link { Connecting, Connected, Lost, Failed }

/** Громкость голосов, 0…1. */
data class Voices(val peer: Float = 0f, val mine: Float = 0f)

/** Звук и видео одного звонка. На Android и Apple это WebRTC, в проверках — подмена. Зовём по очереди, не одновременно. */
interface CallLine {
    val voices: StateFlow<Voices>
    /** restart — искать путь заново: сменилась сеть. */
    suspend fun offer(restart: Boolean): String
    suspend fun answer(offer: String): String
    suspend fun accept(answer: String)
    fun candidate(candidate: IceCandidate)
    fun mute(on: Boolean)
    /** Видеоканал есть в каждом звонке, поэтому камеру можно включить и посреди разговора. */
    fun camera(on: Boolean)
    /** Сменить переднюю камеру на заднюю и обратно. */
    fun flip()
    fun close()
}

/** Что сообщает связь; зовут с любого потока. */
interface LineEvents {
    fun candidate(candidate: IceCandidate)
    fun link(link: Link)
    /** Звука не будет: например, микрофон занят. */
    fun broken(message: String)
    /** Камера не включилась или её отобрали; разговор продолжается. */
    fun blind(message: String)
}

fun interface CallLines { fun open(servers: List<IceServer>, events: LineEvents): CallLine }
