"""Кто прочитал сообщение в Спутнике, чате комнаты и ветке — по отметкам «прочитано до»; видят все."""

import asyncio
from datetime import datetime, timedelta, timezone
from unittest import mock

from fastapi import Response
from sqlalchemy import update

from app.api import star_unread as unread_api
from app.api import star_work as work_api
from app.api import stars as api
from app.core import database, livekit, read_receipts
from app.models.star import StarMessage
from app.schemas.star import SendStarMessage
from tests.stars_base import StarsTestBase
from tests.voice_fakes import FakeRoomService, configure_livekit


class StarReadersTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        configure_livekit(self)
        for patcher in (mock.patch.object(livekit, "room_service", FakeRoomService()),
                        mock.patch.object(database, "AsyncSessionLocal", self.Session),
                        mock.patch.object(read_receipts, "FLUSH_SECONDS", 3600)):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.addCleanup(self._stop_flushes)
        self.star = await self.star_with_roles("work")
        self.sat = next(c for c in self.star.channels if c.kind == "satellite")
        self.room = next(c for c in self.star.channels if c.kind == "planet" and c.room_kind != "lobby")

    async def _stop_flushes(self):
        for task in list(read_receipts._tasks.values()):
            task.cancel()
        await asyncio.sleep(0)
        read_receipts._tasks.clear()
        read_receipts._pending.clear()

    def uid(self, name):
        return self.users[name].id

    async def say(self, text, user="alice", channel=None, **extra):
        return await self.call(api.send_message, self.star.id, (channel or self.sat).id,
                               SendStarMessage(text=text, **extra), user=user)

    async def read(self, user, channel=None, at=None):
        return await self.call(unread_api.mark_read, self.star.id, (channel or self.sat).id,
                               unread_api.ReadBody(at=at), user=user)

    async def readers(self, message, user="bob", channel=None):
        response = Response()
        out = await self.call(unread_api.message_readers, self.star.id, (channel or self.sat).id, message.id,
                              user=user, response=response)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        return {u.id for u in out.read}, {u.id for u in out.unread}

    async def test_satellite_readers_by_read_mark_visible_to_everyone(self):
        old = await self.say("старое")
        new = await self.say("новое")
        async with self.Session() as db:
            await db.execute(update(StarMessage).where(StarMessage.id == old.id)
                             .values(created_at=datetime.now(timezone.utc) - timedelta(minutes=5)))
            await db.commit()
        await self.read("bob")  # до «сейчас» — оба
        await self.read("admin", at=datetime.now(timezone.utc) - timedelta(minutes=1))  # только старое
        everyone = {self.uid(n) for n in ("owner", "admin", "mod", "bob")}
        for viewer in ("alice", "bob", "mod"):
            self.assertEqual(await self.readers(new, user=viewer), ({self.uid("bob")}, everyone - {self.uid("bob")}))
        self.assertEqual((await self.readers(old))[0], {self.uid("bob"), self.uid("admin")})
        # Не участник Звезды — Звезды для него нет.
        await self.expect_error(404, unread_api.message_readers, self.star.id, self.sat.id, new.id,
                                user="carol", response=Response())

    async def test_channel_reads_for_counters_and_batched_event(self):
        await self.say("привет")
        self.events.clear()
        out = await self.read("bob")
        await self.read("mod")
        # Событие уходит пачкой: одно на канал, всем, кто его видит.
        self.assertFalse([e for _, e in self.events if e["type"] == "star_channel_reads"])
        await read_receipts.flush(self.sat.id)
        sent = [(uid, e) for uid, e in self.events if e["type"] == "star_channel_reads"]
        self.assertEqual({uid for uid, _ in sent}, {self.uid(n) for n in ("owner", "admin", "mod", "alice", "bob")})
        self.assertEqual(sent[0][1]["channel_id"], self.sat.id)
        self.assertEqual(set(sent[0][1]["marks"]), {self.uid("bob"), self.uid("mod")})
        self.assertEqual(sent[0][1]["marks"][self.uid("bob")], out.read_at.isoformat())

        reads = await self.call(unread_api.channel_reads, self.star.id, self.sat.id, user="alice", response=Response())
        self.assertEqual(set(reads.audience), {self.uid(n) for n in ("owner", "admin", "mod", "alice", "bob")})
        self.assertEqual(set(reads.marks), {self.uid("bob"), self.uid("mod")})

    async def test_room_chat_uses_room_audience(self):
        msg = await self.say("в комнате", channel=self.room)
        await self.read("bob", channel=self.room)
        read, unread = await self.readers(msg, channel=self.room)
        self.assertEqual(read, {self.uid("bob")})
        self.assertNotIn(self.uid("alice"), unread)
        self.assertIn(self.uid("owner"), unread)

    async def test_thread_reply_counts_only_thread_people_and_thread_mark(self):
        root = await self.say("корень", user="bob")
        reply = await self.say("ответ", user="alice", thread_id=root.id)
        await self.call(work_api.set_thread_subscription, self.star.id, self.sat.id, root.id,
                        work_api.ThreadFollow(followed=True), user="mod")
        # Лента Спутника прочитана, но ветку bob не открывал — ответ не прочитан.
        await self.read("bob")
        self.assertEqual(await self.readers(reply), (set(), {self.uid("bob"), self.uid("mod")}))
        await self.call(work_api.thread_messages, self.star.id, self.sat.id, root.id, user="bob",
                        limit=50, focus_id=None)
        self.assertEqual(await self.readers(reply, user="owner"), ({self.uid("bob")}, {self.uid("mod")}))
