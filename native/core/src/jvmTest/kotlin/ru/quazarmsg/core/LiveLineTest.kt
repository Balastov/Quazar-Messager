package ru.quazarmsg.core

import ru.quazarmsg.core.api.LiveLine
import kotlin.test.Test
import kotlin.test.assertEquals

class LiveLineTest {
    @Test fun pausesGrowButNotForever() {
        assertEquals(listOf(3_000L, 6_000L, 12_000L, 120_000L, 120_000L), listOf(1, 2, 3, 7, 50).map { LiveLine.pause(it, 1.0) })
        assertEquals(1_500L, LiveLine.pause(1, 0.0))
    }
}
