package ru.quazarmsg.core

import kotlinx.coroutines.flow.MutableStateFlow
import ru.quazarmsg.core.call.*
import java.util.concurrent.CopyOnWriteArrayList

/** Звонки без звука: проверяют, что стороны обменялись описаниями в верном порядке, и «соединяют» их. */
class SoftLines : CallLines {
    val opened = CopyOnWriteArrayList<Line>()
    override fun open(servers: List<IceServer>, events: LineEvents): CallLine = Line(servers, events).also { opened += it }

    class Line(val servers: List<IceServer>, val events: LineEvents) : CallLine {
        override val voices = MutableStateFlow(Voices())
        val restarts get() = offers - 1
        @Volatile var offers = 0
        @Volatile var muted = false
        @Volatile var camera = false
        @Volatile var flips = 0
        @Volatile var closed = false
        @Volatile var heard = 0
        private var described = false

        override suspend fun offer(restart: Boolean): String { offers++; events.candidate(IceCandidate("from-caller", "0", 0)); return "offer $offers" }
        override suspend fun answer(offer: String): String {
            check(offer.startsWith("offer")); described = true
            events.candidate(IceCandidate("from-callee", "0", 0))
            events.link(Link.Connected)
            return "answer to $offer"
        }
        override suspend fun accept(answer: String) { check(answer == "answer to offer $offers"); described = true; events.link(Link.Connected) }
        override fun candidate(candidate: IceCandidate) { check(described) { "путь раньше описания" }; heard++ }
        override fun mute(on: Boolean) { muted = on }
        override fun camera(on: Boolean) { camera = on }
        override fun flip() { flips++ }
        override fun close() { closed = true }
    }
}
