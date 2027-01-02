package ru.quazarmsg.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class SiteLinkTest {
    private fun of(url: String) = SiteLink.of("https://quazar-msg.ru", url)

    @Test fun opensInvitesAndTeacherLinks() {
        assertEquals(SiteLink.Invite("Ab_9-x"), of("https://quazar-msg.ru/invite/Ab_9-x"))
        assertEquals(SiteLink.Visit("abc123"), of("https://quazar-msg.ru/visit/abc123"))
        assertEquals(SiteLink.Visit("abc123"), of("https://quazar-msg.ru/visit/abc123/?utm_source=mail#top"))
    }

    @Test fun leavesTheRestToTheBrowser() {
        for (url in listOf(
            "https://quazar-msg.ru", "https://quazar-msg.ru/", "https://quazar-msg.ru/guest/abc", "https://quazar-msg.ru/invite/", "https://quazar-msg.ru/visit/a/b",
            "https://quazar-msg.ru/help/invite/abc", "https://quazar-msg.ru.evil.example/invite/abc", "https://evil.example/invite/abc", "http://quazar-msg.ru/invite/abc",
        )) assertNull(of(url), url)
    }
}
