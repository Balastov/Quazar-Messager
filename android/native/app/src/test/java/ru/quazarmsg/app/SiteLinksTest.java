package ru.quazarmsg.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class SiteLinksTest {
    @Test
    public void opensSharedLinks() {
        assertEquals("https://quazar-msg.ru/invite/Ab_9-x", SiteLinks.url("https://quazar-msg.ru/invite/Ab_9-x"));
        assertEquals("https://quazar-msg.ru/guest/code", SiteLinks.url("https://quazar-msg.ru/guest/code"));
        assertEquals("https://quazar-msg.ru/connect#k=1", SiteLinks.url("https://quazar-msg.ru/connect#k=1"));
        assertEquals("https://quazar-msg.ru/?star=s&channel=c", SiteLinks.url("https://quazar-msg.ru/?star=s&channel=c"));
        assertEquals("https://quazar-msg.ru/", SiteLinks.url("https://quazar-msg.ru"));
        assertEquals("/invite/x?a=1", SiteLinks.path("https://quazar-msg.ru/invite/x?a=1"));
    }

    @Test
    public void rejectsOtherPagesAndSites() {
        String[] bad = {
            null, "http://quazar-msg.ru/invite/x", "https://evil.example/invite/x", "https://quazar-msg.ru.evil.example/invite/x",
            "https://user@quazar-msg.ru/invite/x", "https://quazar-msg.ru:8443/invite/x", "https://quazar-msg.ru/auth/yandex",
            "https://quazar-msg.ru/oauth/authorize", "https://quazar-msg.ru/invite/a/b", "https://quazar-msg.ru/help", "intent://x",
        };
        for (String value : bad) assertNull(value, SiteLinks.url(value));
    }
}
