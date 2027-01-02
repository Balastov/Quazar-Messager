package ru.quazarmsg.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlin.random.Random

/** Уведомление по своей линии (backend/app/core/live.py). С title — готовое: его надо только показать. */
@Serializable
data class LivePush(
    val id: Long, val data: Map<String, String> = emptyMap(),
    val title: String? = null, val text: String? = null, val channel: String? = null, val tag: String? = null,
)

/**
 * Своя линия уведомлений для телефонов без сервисов Google: один долгий запрос, в который сервер пишет, когда есть что.
 * Это не Realtime: событий чатов здесь нет, и телефон спит, пока сервер молчит.
 *
 * now — часы, которые идут и во сне телефона. introduce — назвать серверу свой адрес. onPush не должен бросать ошибок:
 * вернулся — сервер уведомление забудет, а не успел — пришлёт снова.
 */
class LiveLine internal constructor(
    private val api: QuazarApi, private val address: String, private val now: () -> Long,
    private val introduce: suspend () -> Unit, private val onPush: suspend (LivePush) -> Unit,
) {
    private val _connected = MutableStateFlow(false)
    val connected: StateFlow<Boolean> = _connected
    @kotlin.concurrent.Volatile private var heard = now()
    /** Бросить нынешнее соединение или паузу и соединиться сейчас. */
    private val again = Channel<Unit>(Channel.CONFLATED)
    /** Показанное недавно: подтверждение могло не дойти, и тогда сервер пришлёт то же ещё раз. */
    private val seen = ArrayDeque<Long>()

    /** Телефон сменил сеть: прежнее соединение уже мертво, даже если об этом ещё никто не сказал. */
    fun restart() { again.trySend(Unit) }

    /** Зовёт будильник: сам спящий телефон не заметит, что сервер давно молчит. */
    fun check() { if (!_connected.value || now() - heard > SILENCE_MS) restart() }

    /** Держать линию, пока не отменят. */
    suspend fun run(): Nothing = coroutineScope {
        // Звонку не ждать, пока разберут накопившиеся сообщения; а внутри очереди порядок важен: сначала звонок, потом его отмена.
        val calls = Channel<LivePush>(Channel.UNLIMITED)
        val rest = Channel<LivePush>(Channel.UNLIMITED)
        for (queue in listOf(calls, rest)) launch { for (push in queue) { onPush(push); confirm(push) } }
        var known = false
        var failures = 0
        while (true) {
            val before = now()
            val attempt = launch(start = CoroutineStart.UNDISPATCHED) {
                try {
                    if (!known) { introduce(); known = true }
                    api.live(address) { row ->
                        heard = now()
                        _connected.value = true
                        if (row.isNotBlank()) take(row)?.let { (if (it.data["kind"].orEmpty().startsWith("call")) calls else rest).send(it) }
                    }
                } catch (e: CancellationException) { throw e }
                catch (e: Exception) { if (e is ApiException && e.status == 404) known = false }
            }
            // Сервер отвечает сразу. Молчит — значит, до него не достучались.
            val slow = launch { delay(ANSWER_MS); if (!_connected.value) attempt.cancel() }
            val hurry = launch { again.receive(); attempt.cancel() }
            attempt.join()
            val worked = _connected.value
            slow.cancel()
            _connected.value = false
            // Попросили соединиться сейчас — паузы нет.
            val asked = hurry.isCompleted
            hurry.cancel()
            failures = if (worked && now() - before > STEADY_MS) 0 else failures + 1
            if (!asked) withTimeoutOrNull(pause(failures)) { again.receive() }
        }
        @Suppress("UNREACHABLE_CODE") error("")
    }

    private suspend fun take(row: String): LivePush? {
        val push = try { QuazarJson.decodeFromString<LivePush>(row) } catch (_: IllegalArgumentException) { return null }
        if (push.id in seen) { confirm(push); return null }
        seen.addLast(push.id)
        if (seen.size > SEEN) seen.removeFirst()
        return push
    }

    private suspend fun confirm(push: LivePush) {
        try { api.liveReceived(address, listOf(push.id)) } catch (_: ApiException) { /* Придёт ещё раз, тогда и подтвердим. */ }
    }

    internal companion object {
        /** Сервер подаёт голос каждые четыре минуты (BEAT_SEC в live.py), плюс минута на дорогу. */
        const val SILENCE_MS = 300_000L
        private const val ANSWER_MS = 30_000L
        private const val STEADY_MS = 60_000L
        private const val SEEN = 300

        /** 1,5–3 с, дальше вдвое дольше до 1–2 минут: без сети частые попытки только садят батарею. */
        fun pause(failures: Int, random: Double = Random.nextDouble()): Long =
            (minOf(120_000L, 3_000L shl (failures - 1).coerceIn(0, 6)) * (0.5 + random * 0.5)).toLong()
    }
}
