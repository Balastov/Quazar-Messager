"""Ссылки «Совместного просмотра»: разбор адресов и ответы сайтов о ролике."""

import unittest
from unittest import mock

import httpx

from app.core import link_preview, video_links as vl

RUTUBE = "0123456789abcdef0123456789abcdef"


class VideoLinksTest(unittest.IsolatedAsyncioTestCase):
    def test_known_addresses(self):
        for text, provider, ref in (
            ("https://www.youtube.com/watch?list=PL1&v=dQw4w9WgXcQ&t=30s", "youtube", "dQw4w9WgXcQ"),
            ("youtu.be/dQw4w9WgXcQ?si=abc", "youtube", "dQw4w9WgXcQ"),
            ("https://m.youtube.com/shorts/dQw4w9WgXcQ", "youtube", "dQw4w9WgXcQ"),
            ("https://www.youtube.com/live/dQw4w9WgXcQ?feature=share", "youtube", "dQw4w9WgXcQ"),
            (f"https://rutube.ru/video/{RUTUBE}/?r=wd", "rutube", RUTUBE),
            (f"https://rutube.ru/video/private/{RUTUBE}/?p=Ab_c-1", "rutube", f"{RUTUBE}:Ab_c-1"),
            (f"https://rutube.ru/play/embed/{RUTUBE}", "rutube", RUTUBE),
            ("https://vkvideo.ru/video-220754053_456245", "vk", "-220754053_456245"),
            ("https://vkvideo.ru/playlist/-1_2/video-1_3", "vk", "-1_3"),
            ("https://vk.com/feed?z=video12_34%2Fpl_cat", "vk", "12_34"),
            ("https://vk.com/video_ext.php?oid=-1&id=2&hash=abcdef12", "vk", "-1_2:abcdef12"),
            ("https://vimeo.com/76979871", "vimeo", "76979871"),
            ("https://vimeo.com/76979871/8272103f6e", "vimeo", "76979871:8272103f6e"),
            ("https://player.vimeo.com/video/76979871?h=8272103f6e", "vimeo", "76979871:8272103f6e"),
            ("https://cdn.example.com/a/film.MP4?sig=1#t=5", "file", "https://cdn.example.com/a/film.MP4?sig=1"),
        ):
            with self.subTest(text):
                link = vl.parse(text)
                self.assertEqual((link.provider, link.ref), (provider, ref))
                # Адрес для человека снова ведёт к тому же ролику.
                self.assertEqual(vl.parse(link.url).provider, provider)

    def test_everything_else_is_refused_in_words(self):
        for text in ("просто слова", "javascript:alert(1)", "https://user:pw@youtu.be/dQw4w9WgXcQ", "https://www.youtube.com/@channel",
                     "https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ", "https://rutube.ru/channel/1/", "https://vk.com/id1",
                     "https://vimeo.com/categories", "http://example.com/film.mp4", "https://example.com/film", "https://localhost/a.mp4", "https://[bad"):
            with self.subTest(text), self.assertRaises(vl.BadLink):
                vl.parse(text)

    async def describe(self, url, answer):
        asked = []

        def handler(request):
            asked.append(str(request.url))
            return answer
        return asked, await vl.describe(vl.parse(url), httpx.MockTransport(handler))

    async def test_sites_tell_title_and_duration(self):
        asked, known = await self.describe(f"https://rutube.ru/video/private/{RUTUBE}/?p=key", httpx.Response(200, json={"title": " Урок  1 ", "duration": 61}))
        self.assertEqual(known, ("Урок 1", 61.0))
        self.assertEqual(asked, [f"https://rutube.ru/api/video/{RUTUBE}/?format=json&p=key"])
        _, known = await self.describe("https://youtu.be/dQw4w9WgXcQ", httpx.Response(200, json={"title": "Клип"}))
        self.assertEqual(known, ("Клип", None))

    async def test_vk_title_comes_from_the_page_unless_it_is_not_the_video(self):
        async def public(_host):
            return None
        with mock.patch.object(link_preview, "_assert_public", public):
            for shown, known in (("Большой урок — смотреть онлайн бесплатно", "Большой урок"), ("Клип | VK Видео", "Клип"),
                                 ("VK Видео — смотреть онлайн бесплатно", ""), ("Ошибка", "")):
                link_preview.reset()
                page = httpx.Response(200, text=f"<title>{shown}</title>", headers={"content-type": "text/html; charset=utf-8"})
                _, answer = await self.describe("https://vkvideo.ru/video-1_2", page)
                self.assertEqual(answer, (known, None))
        link_preview.reset()

    async def test_silent_or_strange_sites_do_not_break_adding(self):
        for answer in (httpx.Response(404), httpx.Response(302, headers={"location": "http://10.0.0.1/"}), httpx.Response(200, text="<html>"),
                       httpx.Response(200, json=[1]), httpx.Response(200, json={"title": 5, "duration": -1})):
            _, known = await self.describe("https://youtu.be/dQw4w9WgXcQ", answer)
            self.assertEqual(known, ("", None))
        # Адреса файлов сервер не открывает вовсе.
        asked, known = await self.describe("https://cdn.example.com/a.mp4", httpx.Response(200))
        self.assertEqual((asked, known), ([], ("", None)))
