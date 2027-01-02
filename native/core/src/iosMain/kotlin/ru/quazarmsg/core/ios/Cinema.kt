package ru.quazarmsg.core.ios

import kotlin.time.Instant
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import platform.Foundation.NSData
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.room.WatchItem
import ru.quazarmsg.core.room.Watching

/** «Совместный просмотр» Комнаты: can — можно ли нам управлять; leads — мы ведущий или модератор; leader — имя ведущего. */
data class CinemaNow(val watching: Watching, val can: Boolean, val leads: Boolean, val leader: String?)

/** «Совместный просмотр» глазами Swift. done(null) — получилось, иначе почему нет. length — сколько длится ролик по словам плеера, 0 — не знаем. */
class CinemaDesk internal constructor(private val talks: Talks) {
    private val together get() = talks.account.rooms.watch

    fun play(on: Boolean, at: Double, length: Double, done: (String?) -> Unit) = act(done) { together.play(on, at, length.known()) }
    fun seek(at: Double, length: Double, done: (String?) -> Unit) = act(done) { together.seek(at, length.known()) }
    fun next(done: (String?) -> Unit) = act(done) { together.next() }
    fun select(item: WatchItem, done: (String?) -> Unit) = act(done) { together.select(item.id) }
    fun share(on: Boolean, done: (String?) -> Unit) = act(done) { together.share(on) }
    fun add(url: String, done: (String?) -> Unit) = act(done) { together.add(url.trim()) }
    fun remove(item: WatchItem, done: (String?) -> Unit) = act(done) { together.remove(item) }

    /** Мелочи, о которых человеку знать незачем: не вышло — и ладно. */
    fun ended(item: WatchItem) = quietly { together.ended(item.id) }
    fun describe(item: WatchItem, title: String?, length: Double) = quietly { together.describe(item, title, length.known()) }

    /** Ролик, загруженный в Звезду. */
    fun file(item: WatchItem, done: (NSData?, String?) -> Unit) = talks.ask(done) { together.file(item).toData() }

    fun position(watching: Watching): Double = watching.position()

    /** Приказ странице /watch.html: куда плееру стремиться. at — время телефона, на которое верна позиция. */
    fun order(watching: Watching, can: Boolean, volume: Double, at: Long): String = buildJsonObject {
        val video = watching.video
        put("quazar", "watch"); put("can", can); put("volume", volume); put("muted", volume <= 0)
        putJsonObject("target") {
            put("version", video?.version ?: 0); put("playing", video?.playing == true); put("at", at)
            put("position", watching.position(Instant.fromEpochMilliseconds(at)))
        }
    }.toString()

    private fun Double.known() = takeIf { it > 0 }
    private fun act(done: (String?) -> Unit, work: suspend () -> Unit) = talks.ask(done = { ok: Unit?, error -> done(if (ok != null) null else error ?: "Не получилось. Попробуйте ещё раз") }, work)
    private fun quietly(work: suspend () -> Unit) = talks.ask(done = { _: Unit?, _ -> }) { try { work() } catch (_: ApiException) {} }
}
