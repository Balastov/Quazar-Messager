package ru.quazarmsg.core

import kotlinx.coroutines.flow.MutableStateFlow
import ru.quazarmsg.core.room.*
import java.util.concurrent.CopyOnWriteArrayList

/** Комнаты без звука: проверяют, что и когда просят у связи. */
class SoftRooms : RoomLines {
    val opened = CopyOnWriteArrayList<Line>()
    override fun open(events: RoomEvents): RoomLine = Line(events).also { opened += it }

    class Line(val events: RoomEvents) : RoomLine {
        override val voices = MutableStateFlow(emptyMap<String, Float>())
        override val open = MutableStateFlow(emptySet<String>())
        override val people = MutableStateFlow(emptyMap<String, String>())
        override val pictures = MutableStateFlow(emptySet<Picture>())
        @Volatile var films = false
        @Volatile var ticket: RoomTicket? = null
        @Volatile var speaks: Boolean? = null
        @Volatile var deaf = false
        @Volatile var hushed: Set<String>? = null
        @Volatile var volumes: Map<String, Float> = emptyMap()
        @Volatile var closed = false
        override suspend fun connect(ticket: RoomTicket) { this.ticket = ticket }
        override suspend fun microphone(on: Boolean) { check(ticket != null); speaks = on }
        override suspend fun camera(on: Boolean, seat: suspend () -> Unit) { seat(); films = on }
        override fun flip() {}
        override fun deaf(on: Boolean) { deaf = on }
        override fun volumes(levels: Map<String, Float>) { volumes = levels }
        override fun hush(people: Set<String>) { hushed = people }
        override fun close() { closed = true }
    }
}
