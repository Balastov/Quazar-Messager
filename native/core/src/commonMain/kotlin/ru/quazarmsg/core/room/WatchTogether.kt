package ru.quazarmsg.core.room

import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.QuazarApi
import ru.quazarmsg.core.api.QuazarJson
import ru.quazarmsg.core.star.Channel as Planet
import ru.quazarmsg.core.star.Star
import kotlin.concurrent.Volatile
import kotlin.time.Clock
import kotlin.time.Duration
import kotlin.time.DurationUnit
import kotlin.time.Instant

/** Ролик на другом сайте; provider — youtube, rutube, vk, vimeo или file (прямая ссылка). titled — название настоящее, а не имя сайта. */
@Serializable
data class WatchLink(val provider: String, val ref: String, val url: String, val titled: Boolean = false)

/** Ролик в очереди. link == null — файл, загруженный в Звезду. */
@Serializable
data class WatchItem(
    val id: String, val name: String, val mime: String = "", val size: Double = 0.0, val duration: Double? = null,
    @SerialName("uploader_id") val addedBy: String? = null, val link: WatchLink? = null,
)

/** Что и с какого места сейчас идёт у всех. position — на время at по часам сервера. */
@Serializable
data class WatchState(
    val version: Int = 0, @SerialName("owner_id") val ownerId: String? = null, @SerialName("file_id") val itemId: String? = null,
    val playing: Boolean = false, val position: Double = 0.0, val duration: Double? = null,
    @SerialName("updated_at") val at: Instant, @SerialName("shared_controls") val shared: Boolean = false,
)

/** Состояние целиком, каким его отдаёт сервер (backend/app/api/room_activities.py, snapshot); остальные активности телефону не нужны. */
@Serializable
data class Watching(
    @SerialName("star_id") val starId: String, @SerialName("channel_id") val channelId: String, val revision: Long = 0,
    @SerialName("server_time") val serverTime: Instant, val video: WatchState? = null, val videos: List<WatchItem> = emptyList(),
    /** Насколько часы сервера впереди наших. */
    val ahead: Duration = Duration.ZERO,
) {
    val current: WatchItem? get() = videos.firstOrNull { it.id == video?.itemId }

    /** Общая позиция сейчас, секунды. */
    fun position(now: Instant = Clock.System.now()): Double {
        val state = video ?: return 0.0
        val passed = if (state.playing) (now + ahead - state.at).toDouble(DurationUnit.SECONDS).coerceAtLeast(0.0) else 0.0
        return (state.position + passed).coerceIn(0.0, state.duration ?: DAY)
    }

    companion object { private const val DAY = 86_400.0 }
}

/** Что рассказывает страница плеера (web/src/watch/protocol.ts). type: hello, status, user или ended. */
@Serializable
data class SiteNews(
    val type: String = "", val ready: Boolean = false, val title: String? = null, val duration: Double? = null,
    /** Плеер ждёт нажатия на само видео. */
    val tap: Boolean = false,
    /** Сайт не отзывается. */
    val silent: Boolean = false,
    val error: String? = null,
    /** user: play, pause или seek — человек нажал в самом плеере. */
    val action: String? = null, val position: Double = 0.0,
) {
    companion object {
        fun read(text: String?): SiteNews? = text?.let { runCatching { QuazarJson.decodeFromString<SiteNews>(it) }.getOrNull() }
    }
}

/** Ведущий, модератор или главный; ведущий ушёл — управление может взять любой (backend/app/api/room_activities.py, controls). */
fun Star.leadsWatching(room: Planet, watching: Watching, myId: String): Boolean {
    val owner = watching.video?.ownerId ?: return true
    return owner == myId || isStaff || hosts(room, myId) || people(room).none { it.userId == owner }
}

fun Star.controlsWatching(room: Planet, watching: Watching, myId: String) = watching.video?.shared == true || leadsWatching(room, watching, myId)

/**
 * «Совместный просмотр» Комнаты, в которой мы сейчас. Очередь и позицию хранит сервер, правила общие с сайтом
 * (web/src/components/constellation/RoomVideo.tsx). Ролики по ссылкам играет страница /watch.html.
 */
class WatchTogether internal constructor(private val api: QuazarApi) {
    private val _now = MutableStateFlow<Watching?>(null)
    /** null — не в Комнате или ещё не знаем. */
    val now: StateFlow<Watching?> = _now
    @Volatile private var place: Pair<String, String>? = null
    private val loading = Mutex()
    /** Последний скачанный ролик: поворот телефона не должен качать его заново. */
    private var file: Pair<String, ByteArray>? = null

    /** Пока сервер не увидел нас внутри (об этом ему сообщает LiveKit), состояние он не отдаёт. */
    internal suspend fun follow(starId: String, channelId: String) {
        place = starId to channelId
        for (wait in generateSequence(500L) { minOf(it * 2, 15_000L) }) {
            try { return load(starId, channelId) } catch (e: ApiException) { if (e.status == 404) return }
            delay(wait)
        }
    }

    internal suspend fun refresh() { val (star, room) = place ?: return; try { load(star, room) } catch (_: ApiException) {} }

    internal fun clear() { place = null; file = null; _now.value = null }

    private suspend fun load(starId: String, channelId: String) {
        val before = Clock.System.now()
        val fresh = api.watching(starId, channelId)
        val after = Clock.System.now()
        // Сервер ответил где-то посередине.
        take(fresh.copy(ahead = fresh.serverTime - before - (after - before) / 2), true)
    }

    /** Поздний ответ не затирает того, что пришло после него. */
    internal fun take(fresh: Watching, exact: Boolean = false) {
        if (place != fresh.starId to fresh.channelId) return
        _now.update { old ->
            // Событие сколько-то шло до нас, поэтому часы по нему сверяем, только если больше не по чему.
            val ahead = if (exact) fresh.ahead else old?.ahead ?: (fresh.serverTime - Clock.System.now())
            if (old != null && old.revision > fresh.revision) old.copy(ahead = ahead) else fresh.copy(ahead = ahead)
        }
    }

    // Ошибки — ApiException со словами для человека.

    suspend fun play(on: Boolean, position: Double? = null, duration: Double? = null) = act(if (on) "play" else "pause", position = position, duration = duration)
    suspend fun seek(position: Double, duration: Double? = null) = act("seek", position = position, duration = duration)
    suspend fun select(itemId: String) = act("select", itemId = itemId)
    suspend fun next() = act("next")
    suspend fun share(on: Boolean) = act("share", shared = on)

    /** Ролик кончился, а его длительности сервер не знает. Двое сообщат об этом разом — перейдём один раз. */
    suspend fun ended(itemId: String) { val state = _now.value?.video ?: return; if (state.duration == null && state.itemId == itemId) act("next", itemId = itemId) }

    suspend fun add(url: String) { val (star, room) = place ?: return; take(api.addWatchLink(star, room, url)) }
    suspend fun remove(item: WatchItem) { val (star, room) = place ?: return; take(if (item.link != null) api.removeWatchLink(star, room, item.id) else api.removeWatchFile(star, room, item.id)) }

    /** Название и длительность узнаёт плеер; сервер без длительности не перейдёт к следующему ролику сам. */
    suspend fun describe(item: WatchItem, title: String?, duration: Double?) {
        val (star, room) = place ?: return
        val name = title?.trim()?.take(300)?.takeIf { it.isNotEmpty() && item.link?.titled == false }
        val length = duration?.takeIf { it > 0 && item.duration == null }
        if (name != null || length != null) take(api.describeWatchLink(star, room, item.id, name, length))
    }

    suspend fun file(item: WatchItem): ByteArray = loading.withLock {
        file?.takeIf { it.first == item.id }?.let { return it.second }
        file = null
        val (star, room) = place ?: throw ApiException(0, "Вы уже не в Комнате")
        api.watchFile(star, room, item.id).also { if (place == star to room) file = item.id to it }
    }

    private suspend fun act(action: String, itemId: String? = null, position: Double? = null, duration: Double? = null, shared: Boolean? = null) {
        val (star, room) = place ?: return
        val state = _now.value?.video
        suspend fun send(version: Int) = take(api.watch(star, room, action, version, itemId, position, duration, shared))
        try { send(state?.version ?: 0) } catch (e: ApiException) {
            if (e.status != 409) throw e
            // Кто-то успел раньше. Если на экране тот же ролик, выполняем и нашу просьбу; иначе она уже ни к чему.
            load(star, room)
            val now = _now.value?.video
            if (action == "next" || now?.itemId != state?.itemId || now?.version == state?.version) return
            send(now?.version ?: 0)
        }
    }
}
