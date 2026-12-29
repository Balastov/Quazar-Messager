"""Чат Комнаты у гостя без аккаунта: только переписка от его входа до выхода.

Нужна PostgreSQL (TEST_DATABASE_URL); без базы тесты пропускаются.
"""

import tempfile
from unittest import mock

from fastapi import HTTPException
from sqlalchemy import select

from app.api import guest_chat, guests, star_files
from app.api import stars as stars_api
from app.core import livekit, voice
from app.core.config import settings
from app.models.star import StarMessage
from app.schemas.star import SendStarMessage
from tests.stars_base import StarsTestBase
from tests.voice_fakes import FakeRoomService, configure_livekit


class Upload:
    """Запрос с файлом в теле."""

    def __init__(self, data: bytes, mime: str = "text/plain"):
        self.data, self.headers = data, {"content-length": str(len(data)), "content-type": mime}

    async def stream(self):
        yield self.data


class GuestChatTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        configure_livekit(self)
        self.lk = FakeRoomService()
        media = tempfile.TemporaryDirectory()
        self.addCleanup(media.cleanup)
        for patcher in (mock.patch.object(livekit, "room_service", self.lk),
                        mock.patch.object(settings, "MEDIA_ROOT", media.name)):
            patcher.start()
            self.addCleanup(patcher.stop)
        guests._joins.clear()
        guest_chat._sent.clear()
        self.star = await self.star_with_roles(kind="work")
        self.room = next(c for c in self.star.channels if c.room_kind == "meeting")
        self.link = await self.call(guests.create_guest_link, self.star.id, self.room.id, guests.CreateGuestLink(hours=2), user="alice")

    async def refused(self, status_code: int, call):
        with self.assertRaises(HTTPException) as ctx:
            await call
        self.assertEqual(ctx.exception.status_code, status_code, ctx.exception.detail)

    async def public(self, fn, *args, **kw):
        async with self.Session() as db:
            return await fn(*args, db=db, **kw)

    async def hook(self, event: str, key: guest_chat.GuestKey, name: str = ""):
        await voice.handle_webhook({
            "event": event, "room": {"name": voice.room_name(self.room.id)},
            "participant": {"identity": key.identity, "name": name},
        })

    async def enter(self, name: str = "Пётр") -> guest_chat.GuestKey:
        out = await self.public(guests.guest_join, self.link.code, guests.GuestJoinIn(name=name), request=None)
        self.lk.rooms.setdefault(out.room, set()).add(out.identity)
        key = guest_chat.GuestKey(identity=out.identity, secret=out.secret)
        await self.hook("participant_joined", key, f"{name} (гость)")
        return key

    async def say(self, text: str, user: str = "alice", **kw):
        return await self.call(stars_api.send_message, self.star.id, self.room.id, SendStarMessage(text=text, **kw), user=user)

    async def seen(self, key):
        return await self.public(guest_chat.guest_messages, self.link.code, key)

    async def guest_says(self, key, text="", **kw):
        return await self.public(guest_chat.guest_send, self.link.code, guest_chat.GuestSend(**key.model_dump(), text=text, **kw))

    async def test_only_messages_between_entry_and_exit(self):
        early = await self.say("секрет до гостя")
        key = await self.enter()
        self.assertEqual(await self.seen(key), [])
        await self.say("ответ на старое", reply_to_id=early.id)
        fresh = await self.say("привет, гость")
        await self.say("ответ на новое", user="bob", reply_to_id=fresh.id)
        await self.say("в ветке", thread_id=fresh.id)

        got = await self.seen(key)
        self.assertEqual([m.text for m in got], ["ответ на старое", "привет, гость", "ответ на новое"])
        # Цитата старого сообщения раскрыла бы переписку до входа.
        self.assertIsNone(got[0].reply_to)
        self.assertEqual(got[2].reply_to.text, "привет, гость")
        self.assertNotIn("секрет", str(got))

        await self.hook("participant_left", key)
        await self.refused(409, self.seen(key))
        await self.refused(409, self.guest_says(key, "я ещё тут"))
        await self.say("после ухода")
        # Вернулся по той же ссылке — новый гость, лента пустая.
        again = await self.enter()
        self.assertEqual(await self.seen(again), [])
        # Тот же вход после обрыва связи: сказанное без него не показываем.
        await self.hook("participant_joined", key, "Пётр (гость)")
        self.assertNotIn("после ухода", [m.text for m in await self.seen(key)])

    async def test_guest_writes_under_guest_name(self):
        key, other = await self.enter("Пётр"), await self.enter("Анна")
        sent = await self.guest_says(key, "  ссылка: https://example.com ")
        self.assertEqual((sent.author, sent.mine, sent.text), ("Пётр (гость)", True, "ссылка: https://example.com"))
        self.assertFalse((await self.seen(other))[0].mine)
        feed = await self.call(stars_api.list_messages, self.star.id, self.room.id, user="alice", limit=50, before_id=None)
        self.assertEqual((feed[0].bot_name, feed[0].bot_kind, feed[0].kind, feed[0].sender), ("Пётр (гость)", "guest", "text", None))
        reply = await self.say("спасибо", reply_to_id=sent.id)
        self.assertEqual(reply.reply_to.bot_name, "Пётр (гость)")
        await self.refused(422, self.guest_says(key, "   "))
        forged = guest_chat.GuestKey(identity=other.identity, secret=key.secret)
        await self.refused(403, self.seen(forged))
        with mock.patch.object(guest_chat, "RATE", 1):
            await self.refused(429, self.guest_says(key, "ещё"))

    async def upload(self, key, data=b"hello", name="план.txt"):
        return await self.public(guest_chat.guest_upload, self.link.code, Upload(data), identity=key.identity, secret=key.secret, name=name)

    async def test_files(self):
        await self.enter("Ранний")
        first = await self.enter("Первый")
        up = await self.upload(first)
        other = await self.enter("Второй")
        # Чужой загруженный файл не прикрепить и не открыть до отправки.
        await self.refused(422, self.guest_says(other, file_id=up.file.id, file_key=up.key))
        await self.refused(404, self.public(guest_chat.guest_file_link, self.link.code, up.file.id, first))
        sent = await self.guest_says(first, file_id=up.file.id, file_key=up.key)
        self.assertEqual((sent.file.name, sent.file.size), ("план.txt", 5))
        link = await self.public(guest_chat.guest_file_link, self.link.code, up.file.id, other)
        self.assertIn(f"/stars/{self.star.id}/files/{up.file.id}/raw?e=", link.url)
        # Кто вошёл позже, файла не видит.
        late = await self.enter("Поздний")
        self.assertEqual(await self.seen(late), [])
        await self.refused(404, self.public(guest_chat.guest_file_link, self.link.code, up.file.id, late))
        # Участник видит файл в разделе «Файлы» с именем гостя.
        listed = await self.call(star_files.list_files, self.star.id, user="alice", q="", channel_id=None, kind="all", before=None,
                                 limit=50, sort="date", order="desc", offset=0)
        self.assertEqual((listed.files[0].uploader, listed.files[0].uploader_name), (None, "Первый (гость)"))
        await self.refused(422, self.upload(first, b""))
        async with self.Session() as db:
            self.assertEqual((await db.scalars(select(StarMessage.kind))).all(), ["file"])
