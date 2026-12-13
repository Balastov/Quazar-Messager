"""Файлы Спутников, @упоминания и уровни уведомлений (кому уходит push).

Нужна PostgreSQL (TEST_DATABASE_URL); без базы тесты пропускаются.
"""

import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from pydantic import ValidationError
from sqlalchemy import select, update

from app.api import notify as notify_api
from app.api import star_files as files_api
from app.api import stars as api
from app.core import notify, star_files
from app.core.config import settings
from app.models.star import StarAudit
from app.models.user import User
from app.schemas.star import EditStarMessage, SendStarMessage
from tests.stars_base import StarsTestBase


class FakeRequest:
    def __init__(self, body: bytes, content_type: str = "application/pdf"):
        self.body = body
        self.headers = {"content-length": str(len(body)), "content-type": content_type}

    async def stream(self):
        for i in range(0, len(self.body), 4096):
            yield self.body[i : i + 4096]


class ParseMentionsTest(unittest.TestCase):
    def test_names_case_and_punctuation(self):
        names = {"alice": "a", "bob.k": "b", "иван": "i"}
        ids, everyone = notify.parse_mentions("@Alice, @bob.k. и @Иван! почта x@alice.ru @nobody", names)
        self.assertEqual((ids, everyone), ({"a", "b", "i"}, False))
        self.assertEqual(notify.parse_mentions("@все сюда", names), (set(), True))


class StarFilesNotifyTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        media = tempfile.mkdtemp()
        for name, value in (("MEDIA_ROOT", media), ("MEDIA_MIN_FREE_MB", 0)):
            patcher = mock.patch.object(settings, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.pushes: list[tuple[list[str], dict]] = []
        patcher = mock.patch.object(notify, "push_later", lambda ids, payload: self.pushes.append((ids, payload)))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.star = await self.star_with_roles(kind="work")
        self.sat = next(c for c in self.star.channels if c.kind == "satellite")

    def uid(self, name: str) -> str:
        return self.users[name].id

    async def upload(self, body: bytes, name="Отчёт.pdf", user="alice", **kw):
        return await self.call(
            files_api.upload_file, self.star.id, self.sat.id, FakeRequest(body, **kw), user=user, name=name
        )

    async def say(self, text="", user="alice", **kwargs):
        return await self.call(
            api.send_message, self.star.id, self.sat.id, SendStarMessage(text=text, **kwargs), user=user
        )

    async def files(self, user="bob", q="", kind="all", **kw):
        return await self.call(
            files_api.list_files, self.star.id, user=user, q=q, channel_id=None, kind=kind, before=None,
            **{"limit": 50, **kw},
        )

    def pushed_to(self) -> set[str]:
        return {uid for ids, _ in self.pushes for uid in ids}

    # --- Файлы ---

    async def test_file_message_listing_search_and_download(self):
        up = await self.upload(b"%PDF-1.7 hello", name="../../Квартальный отчёт.pdf")
        self.assertEqual((up.name, up.mime, up.size), ("Квартальный отчёт.pdf", "application/pdf", 14))
        # Пока не отправлен — другим не виден и в список не попадает.
        await self.expect_error(404, files_api.download_file, self.star.id, up.id, user="bob")
        listed = await self.files()
        self.assertEqual(listed.files, [])

        msg = await self.say(file_id=up.id)
        self.assertEqual((msg.kind, msg.text, msg.file.name), ("file", "", "Квартальный отчёт.pdf"))
        await self.say("картинка", file_id=(await self.upload(b"\x89PNG....", name="shot.png", content_type="image/png")).id)

        found = await self.files(q="КВАРТАЛ")
        self.assertEqual([f.name for f in found.files], ["Квартальный отчёт.pdf"])
        self.assertEqual(found.used_bytes, 14 + 8)
        images = await self.files(kind="images")
        self.assertEqual([f.name for f in images.files], ["shot.png"])

        pdf = await self.call(files_api.download_file, self.star.id, up.id, user="bob")
        self.assertEqual(pdf.media_type, "application/octet-stream")  # не открывается как страница
        self.assertIn("attachment", pdf.headers["content-disposition"])
        png = await self.call(files_api.download_file, self.star.id, images.files[0].id, user="bob")
        self.assertEqual(png.media_type, "image/png")

        # Удалили сообщение — файл пропал с диска.
        path = star_files.file_path(up.id)
        self.assertTrue(path.is_file())
        await self.call(api.delete_message, self.star.id, self.sat.id, msg.id, user="alice")
        self.assertFalse(path.is_file())

    async def test_files_sort_and_pages(self):
        sent = []
        for name, body, mime in (
            ("b.pdf", b"%PDF" * 3, "application/pdf"),
            ("a.png", b"\x89PNG" * 5, "image/png"),
            ("c.txt", b"t", "text/plain"),
        ):
            up = await self.upload(body, name=name, content_type=mime)
            await self.say(file_id=up.id)
            sent.append(name)
        names = lambda page: [f.name for f in page.files]  # noqa: E731
        self.assertEqual(names(await self.files()), ["c.txt", "a.png", "b.pdf"])
        self.assertEqual(names(await self.files(order="asc")), ["b.pdf", "a.png", "c.txt"])
        self.assertEqual(names(await self.files(sort="size")), ["a.png", "b.pdf", "c.txt"])
        self.assertEqual(names(await self.files(sort="size", order="asc")), ["c.txt", "b.pdf", "a.png"])
        self.assertEqual(names(await self.files(sort="type", order="asc")), ["b.pdf", "a.png", "c.txt"])
        self.assertEqual(names(await self.files(sort="type", order="desc")), ["c.txt", "a.png", "b.pdf"])
        # Страницы: total — сколько всего под фильтром.
        first = await self.files(limit=2)
        second = await self.files(limit=2, offset=2)
        self.assertEqual((names(first), names(second), first.total, second.total), (["c.txt", "a.png"], ["b.pdf"], 3, 3))
        self.assertEqual((await self.files(kind="images")).total, 1)

    async def test_delete_files_from_list(self):
        mine = await self.upload(b"%PDF mine", name="мой.pdf", user="bob")
        mine_msg = await self.say("подпись", file_id=mine.id, user="bob")
        alices = await self.upload(b"%PDF alice", name="чужой.pdf")
        await self.say(file_id=alices.id)

        # Свой файл можно удалить, чужой — нет; это видно в списке.
        listed = {f.name: f.can_delete for f in (await self.files(user="bob")).files}
        self.assertEqual(listed, {"мой.pdf": True, "чужой.pdf": False})
        self.assertTrue(all(f.can_delete for f in (await self.files(user="mod")).files))
        await self.expect_error(403, files_api.delete_files, self.star.id, files_api.DeleteFilesIn(ids=[alices.id]), user="bob")
        await self.expect_error(404, files_api.delete_files, self.star.id, files_api.DeleteFilesIn(ids=["nope"]), user="bob")

        # Пачка: удаляются только те, на которые есть права, — вместе с сообщением.
        out = await self.call(
            files_api.delete_files, self.star.id, files_api.DeleteFilesIn(ids=[mine.id, alices.id]), user="bob"
        )
        self.assertEqual(out.deleted, [mine.id])
        self.assertFalse(star_files.file_path(mine.id).is_file())
        self.assertTrue(star_files.file_path(alices.id).is_file())
        history = await self.call(api.list_messages, self.star.id, self.sat.id, user="alice", limit=50, before_id=None)
        self.assertNotIn(mine_msg.id, [m.id for m in history])

        # Модератор удаляет чужое — это попадает в журнал как удаление сообщения.
        out = await self.call(files_api.delete_files, self.star.id, files_api.DeleteFilesIn(ids=[alices.id]), user="mod")
        self.assertEqual((out.deleted, out.used_bytes), ([alices.id], 0))
        self.assertEqual((await self.files()).files, [])
        async with self.Session() as db:
            audit = (await db.execute(select(StarAudit).where(StarAudit.action == "message_delete"))).scalars().all()
        self.assertEqual([(a.actor_id, a.target_id, a.details["text"]) for a in audit],
                         [(self.uid("mod"), self.uid("alice"), "📎 чужой.pdf")])

    async def test_delete_root_and_reply_files_together(self):
        root_file = await self.upload(b"%PDF root", name="корень.pdf")
        root = await self.say(file_id=root_file.id)
        reply_file = await self.upload(b"%PDF reply", name="ответ.pdf")
        await self.say(file_id=reply_file.id, thread_id=root.id)
        out = await self.call(
            files_api.delete_files, self.star.id, files_api.DeleteFilesIn(ids=[root_file.id, reply_file.id]), user="alice"
        )
        self.assertEqual(sorted(out.deleted), sorted([root_file.id, reply_file.id]))
        self.assertFalse(star_files.file_path(reply_file.id).is_file())
        self.assertEqual((await self.files()).files, [])

    async def test_video_meta_and_thumb(self):
        jpeg = b"\xff\xd8\xff\xe0" + b"frame" * 10
        up = await self.upload(b"\0\0\0\x14ftypqt  " + b"x" * 32, name="clip.mov", content_type="video/quicktime")
        set_video = lambda body, user="alice", **q: self.call(  # noqa: E731
            files_api.set_video, self.star.id, up.id, FakeRequest(body), user=user, **{"w": 1920, "h": 1080, "dur": 42.46, **q}
        )
        # Чужой файл, не JPEG, слишком большая обложка — нельзя.
        await self.expect_error(404, files_api.set_video, self.star.id, up.id, FakeRequest(jpeg), user="bob", w=1, h=1, dur=0)
        await self.expect_error(422, files_api.set_video, self.star.id, up.id, FakeRequest(b"<svg/>"), user="alice", w=1, h=1, dur=0)
        await self.expect_error(
            413, files_api.set_video, self.star.id, up.id, FakeRequest(jpeg + b"x" * star_files.MAX_THUMB_BYTES), user="alice", w=1, h=1, dur=0
        )
        out = await set_video(jpeg)
        self.assertEqual(out.video.model_dump(), {"w": 1920, "h": 1080, "dur": 42.5, "thumb": True})

        msg = await self.say(file_id=up.id)
        self.assertEqual(msg.file.video.w, 1920)
        # После отправки менять уже нельзя.
        await self.expect_error(404, files_api.set_video, self.star.id, up.id, FakeRequest(jpeg), user="alice", w=1, h=1, dur=0)
        listed = await self.files()
        self.assertTrue(listed.files[0].video.thumb)

        thumb = await self.call(files_api.video_thumb, self.star.id, up.id, user="bob")
        self.assertEqual(thumb.media_type, "image/jpeg")
        mov = await self.call(files_api.download_file, self.star.id, up.id, user="bob")
        self.assertEqual(mov.media_type, "video/quicktime")  # играет прямо в браузере, с перемоткой
        await self.expect_error(404, files_api.video_thumb, self.star.id, up.id, user="carol")

        path = star_files.thumb_path(up.id)
        self.assertTrue(path.is_file())
        await self.call(api.delete_message, self.star.id, self.sat.id, msg.id, user="alice")
        self.assertFalse(path.is_file())

    async def test_video_without_thumb(self):
        up = await self.upload(b"\x1a\x45\xdf\xa3webm", name="a.webm", content_type="video/webm")
        out = await self.call(files_api.set_video, self.star.id, up.id, FakeRequest(b""), user="alice", w=640, h=360, dur=0)
        self.assertFalse(out.video.thumb)
        await self.say(file_id=up.id)
        await self.expect_error(404, files_api.video_thumb, self.star.id, up.id, user="bob")
        # Обычный файл — без поля video.
        doc = await self.upload(b"%PDF")
        self.assertIsNone(doc.video)

    async def test_file_rules(self):
        with self.assertRaises(ValidationError):
            SendStarMessage(text="  ")
        up = await self.upload(b"data")
        await self.expect_error(422, api.send_message, self.star.id, self.sat.id, SendStarMessage(file_id=up.id), user="bob")
        await self.say(file_id=up.id)
        await self.expect_error(422, api.send_message, self.star.id, self.sat.id, SendStarMessage(file_id=up.id), user="alice")
        await self.expect_error(422, files_api.upload_file, self.star.id, self.sat.id, FakeRequest(b""), user="alice", name="x")
        with mock.patch.object(settings, "STAR_FILES_QUOTA_MB", 0):
            await self.expect_error(507, files_api.upload_file, self.star.id, self.sat.id, FakeRequest(b"x"), user="alice", name="x")

    # --- Упоминания и push ---

    async def test_mentions_are_stored_and_staff_only_for_everyone(self):
        msg = await self.say("@bob глянь, и @alice тоже, @Carol тут нет")
        self.assertEqual(msg.mentions, [self.uid("bob")])  # себя не упоминаем, carol не в Звезде
        self.assertFalse((await self.say("@все привет")).mention_all)
        self.assertTrue((await self.say("@все планёрка", user="mod")).mention_all)
        edited = await self.call(
            api.edit_message, self.star.id, self.sat.id, msg.id, EditStarMessage(text="@admin глянь"), user="alice"
        )
        self.assertEqual(edited.mentions, [self.uid("admin")])

    async def test_edit_history(self):
        msg = await self.say("перв")
        for text in ("первый", "первый вариант"):
            await self.call(api.edit_message, self.star.id, self.sat.id, msg.id, EditStarMessage(text=text), user="alice")
        revs = await self.call(api.list_revisions, self.star.id, self.sat.id, msg.id, user="bob")
        self.assertEqual([r.text for r in revs], ["перв", "первый"])
        await self.expect_error(404, api.list_revisions, self.star.id, self.sat.id, msg.id, user="carol")

    async def test_push_follows_levels_and_mentions(self):
        # Явно выбранный старый режим сохраняет смысл «упоминания и ответы».
        for who in ("owner", "admin", "mod", "bob"):
            await self.call(notify_api.set_notify, "star", self.star.id, notify_api.NotifyBody(level="mentions"), user=who)
        await self.say("просто так")
        self.assertEqual(self.pushed_to(), set())  # явно выбран режим упоминаний и ответов

        self.pushes.clear()
        await self.say("@bob срочно")
        self.assertEqual(self.pushed_to(), {self.uid("bob")})
        self.assertIn("alice · #", self.pushes[0][1]["title"])

        # bob — «всё», owner — тишина на час, admin — «ничего» в этом Спутнике.
        await self.call(notify_api.set_notify, "star", self.star.id, notify_api.NotifyBody(level="all"), user="bob")
        await self.call(notify_api.set_notify, "star", self.star.id, notify_api.NotifyBody(
            level="all", muted_until=datetime.now(timezone.utc) + timedelta(hours=1)), user="owner")
        await self.call(notify_api.set_notify, "channel", self.sat.id, notify_api.NotifyBody(level="none"), user="admin")
        self.pushes.clear()
        await self.say("@все сбор", user="mod")
        self.assertEqual(self.pushed_to(), {self.uid("bob"), self.uid("alice")})

        # Ответ мне — как упоминание; фоновое соединение не отменяет push.
        root = await self.say("вопрос", user="mod")
        self.pushes.clear()
        await self.say("ответ", reply_to_id=root.id)
        self.assertEqual(self.pushed_to(), {self.uid("mod"), self.uid("bob")})
        # «Все сообщения» включает ветки, а режим ответов — только адресатов ответа.
        self.pushes.clear()
        await self.say("в ветке", thread_id=root.id)
        self.assertEqual(self.pushed_to(), {self.uid("mod"), self.uid("bob")})
        async with self.Session() as db:
            await db.execute(update(User).where(User.id == self.uid("mod")).values(manual_status="dnd"))
            await db.commit()
        self.pushes.clear()
        with mock.patch.dict(notify.manager.user_connections, {self.uid("bob"): {object()}}):
            await self.say("ответ 2", reply_to_id=root.id)
        self.assertEqual(self.pushed_to(), {self.uid("bob")})

    async def test_notify_settings_api(self):
        await self.expect_error(404, notify_api.set_notify, "star", self.star.id, notify_api.NotifyBody(level="all"), user="carol")
        await self.expect_error(404, notify_api.set_notify, "chat", "no-such-chat", notify_api.NotifyBody(level="none"), user="alice")
        out = await self.call(notify_api.set_notify, "channel", self.sat.id, notify_api.NotifyBody(level="all"), user="alice")
        self.assertEqual(out.level, "all")
        self.assertEqual(self.events[-1], (self.uid("alice"), {"type": "notify_setting", "scope": "channel",
                                                               "target_id": self.sat.id, "level": "all", "muted_until": None}))
        # Прошедшая тишина не сохраняется; пустая настройка удаляется.
        past = notify_api.NotifyBody(muted_until=datetime.now(timezone.utc) - timedelta(minutes=1))
        await self.call(notify_api.set_notify, "channel", self.sat.id, past, user="alice")
        self.assertEqual(await self.call(notify_api.my_notify_settings, user="alice"), [])
