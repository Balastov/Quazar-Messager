package ru.quazarmsg.core.api

import io.ktor.client.plugins.websocket.webSocketSession
import io.ktor.client.request.parameter
import io.ktor.websocket.DefaultWebSocketSession
import io.ktor.websocket.Frame
import io.ktor.websocket.close
import io.ktor.websocket.readText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.random.Random

/**
 * Живое соединение с сервером (/ws). Само переподключается с растущей паузой, проверяет «зависшее»
 * соединение ping-ом. Правила — как на сайте (web/src/ws/socket.ts).
 */
class Realtime(private val api: QuazarApi, private val scope: CoroutineScope) {
    private val _connected = MutableStateFlow(false)
    val connected: StateFlow<Boolean> = _connected
    var onEvent: suspend (type: String, event: JsonObject) -> Unit = { _, _ -> }
    /** Соединение открылось: за время без связи могли прийти сообщения. */
    var onOpen: suspend () -> Unit = {}

    /** Идёт звонок: обрыв замечаем за секунды и возвращаемся сразу. */
    @kotlin.concurrent.Volatile var urgent = false

    private var job: Job? = null
    private var session: DefaultWebSocketSession? = null
    /** «Попробуй сейчас»: приложение открыли или появилась сеть. */
    private val nudge = Channel<Unit>(Channel.CONFLATED)

    fun start() {
        if (job?.isActive == true) { nudge.trySend(Unit); return }
        job = scope.launch { run() }
    }

    suspend fun stop() {
        job?.cancelAndJoin()
        job = null
    }

    /** false — соединения нет, событие не ушло. */
    suspend fun send(event: JsonObject): Boolean {
        val live = session ?: return false
        return try { live.send(Frame.Text(event.toString())); true }
        catch (e: CancellationException) { if (!currentlyActive()) throw e; false }
        catch (_: Exception) { false }
    }

    private suspend fun currentlyActive() = kotlin.coroutines.coroutineContext[Job]?.isActive != false

    private suspend fun run() {
        var failures = 0
        while (kotlin.coroutines.coroutineContext.isActive) {
            val token = api.token ?: return
            var gotFrame = false
            try {
                val live = api.http.webSocketSession("${api.server.replaceFirst("http", "ws")}/ws") {
                    with(api) { identify() }
                    parameter("token", token)
                    parameter("state", "active")
                    parameter("client", "android")
                }
                try {
                    session = live
                    _connected.value = true
                    coroutineScope {
                        val catchUp = launch { onOpen() }
                        while (true) {
                            // Молчание дольше PING_MS — спрашиваем; нет ответа и на ping — соединение мертво.
                            val frame = withTimeoutOrNull(if (urgent) URGENT_PING_MS else PING_MS) { live.incoming.receiveCatching() } ?: run {
                                live.send(Frame.Text(PING))
                                withTimeoutOrNull(if (urgent) URGENT_PONG_MS else PONG_MS) { live.incoming.receiveCatching() }
                            }
                            val value = frame?.getOrNull() ?: break
                            gotFrame = true
                            failures = 0
                            if (value is Frame.Text) dispatch(value.readText())
                        }
                        catchUp.cancel()
                    }
                    // 4001 — сессию завершили. Точный ответ даст обычный запрос: 401 закончит вход.
                    if (live.closeReason.isCompleted && live.closeReason.await()?.code == 4001.toShort()) {
                        runCatching { api.me() }
                    }
                } finally {
                    session = null
                    _connected.value = false
                    withContext(NonCancellable) { withTimeoutOrNull(1_000) { runCatching { live.close() } } }
                }
            } catch (e: CancellationException) {
                if (!kotlin.coroutines.coroutineContext.isActive) throw e
            } catch (_: Exception) {
                // Нет сети или сервер не принял — подождём и повторим.
            }
            val wait = if (urgent) URGENT_WAIT_MS else reconnectDelay(if (gotFrame) 0 else failures)
            if (!gotFrame) failures++
            withTimeoutOrNull(wait) { nudge.receive() }
        }
    }

    private suspend fun dispatch(text: String) {
        val event = runCatching { QuazarJson.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return
        val type = event.string("type") ?: return
        // Одно непонятное событие не должно рвать соединение.
        try { onEvent(type, event) } catch (e: CancellationException) { throw e } catch (_: Exception) {}
    }

    companion object {
        private const val PING_MS = 25_000L
        private const val PONG_MS = 10_000L
        private const val URGENT_PING_MS = 2_500L
        private const val URGENT_PONG_MS = 3_500L
        private const val URGENT_WAIT_MS = 700L
        private val PING = buildJsonObject { put("type", "ping") }.toString()

        /** 1,5–3 с, дальше вдвое дольше до 15–30 с, со случайным разбросом. */
        fun reconnectDelay(failures: Int, random: Double = Random.nextDouble()): Long {
            val base = minOf(30_000L, 3_000L shl minOf(failures, 4))
            return (base * (0.5 + random * 0.5)).toLong()
        }
    }
}
