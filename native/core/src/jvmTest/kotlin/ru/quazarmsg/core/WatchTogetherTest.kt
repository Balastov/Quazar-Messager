package ru.quazarmsg.core

import ru.quazarmsg.core.api.QuazarJson
import ru.quazarmsg.core.room.Watching
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant

class WatchTogetherTest {
    /** Так состояние отдаёт сервер (backend/app/api/room_activities.py, snapshot), лишнее телефон пропускает. */
    private val state = QuazarJson.decodeFromString<Watching>("""{"star_id":"s","channel_id":"r","revision":7,"board":[],"focus":null,"pointer_sharers":[],
        "server_time":"2026-12-27T10:00:30.123456+00:00",
        "video":{"file_id":"b","owner_id":"u","playing":true,"position":12.5,"updated_at":"2026-12-27T10:00:00+00:00","shared_controls":true,"duration":60.0,"version":3},
        "videos":[{"id":"a","name":"урок.mp4","mime":"video/mp4","size":1048576,"uploader_id":"u","duration":null,"link":null},
            {"id":"b","name":"Кино","mime":"","size":0,"uploader_id":null,"duration":60.0,"link":{"provider":"rutube","ref":"x:y","url":"https://rutube.ru/video/x/","titled":true}}]}""")
    private val start = Instant.parse("2026-12-27T10:00:00Z")

    @Test fun reads() {
        assertNull(state.videos.first().link)
        assertEquals("rutube" to "x:y", state.current!!.link!!.run { provider to ref })
    }

    @Test fun position() {
        assertEquals(22.5, state.position(start + 10.seconds), 0.001)
        // Часы телефона отстают на пять секунд.
        assertEquals(22.5, state.copy(ahead = 5.seconds).position(start + 5.seconds), 0.001)
        assertEquals(60.0, state.position(start + 90.seconds), 0.001)
        assertEquals(12.5, state.position(start - 3.seconds), 0.001)
        assertEquals(12.5, state.copy(video = state.video!!.copy(playing = false)).position(start + 10.seconds), 0.001)
        assertEquals(0.0, state.copy(video = null).position(start), 0.001)
    }
}
