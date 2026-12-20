"""Непрочитанное в Звёздах на сервере: счётчики, упоминания, ветки, отметка на всех устройствах, этажи."""

from datetime import datetime, timedelta, timezone
from unittest import mock

from sqlalchemy import update

from app.api import office as office_api
from app.api import star_unread as unread_api
from app.api import stars as api
from app.core import livekit
from app.models.star import StarMember, StarMessage
from app.schemas.star import CreateChannel, CreateFloor, SendStarMessage
from tests.stars_base import StarsTestBase
from tests.voice_fakes import FakeRoomService, configure_livekit


class StarUnreadTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        configure_livekit(self)
        patcher = mock.patch.object(livekit, "room_service", FakeRoomService())
        patcher.start()
        self.addCleanup(patcher.stop)
        self.star = await self.star_with_roles("work")
        self.sat = next(c for c in self.star.channels if c.kind == "satellite")
        self.room = next(c for c in self.star.channels if c.kind == "planet" and c.room_kind != "lobby")

    def uid(self, name):
        return self.users[name].id

    async def say(self, text, user="alice", channel=None, **extra):
        return await self.call(api.send_message, self.star.id, (channel or self.sat).id,
                               SendStarMessage(text=text, **extra), user=user)

    async def unread(self, user):
        rows = await self.call(unread_api.list_unread, user=user)
        return {r.channel_id: (r.count, r.mentions) for r in rows if r.star_id == self.star.id}

    async def test_counts_mentions_threads_and_own_messages(self):
        root = await self.say("Всем привет", user="bob")
        await self.say("Ответ Бобу", user="alice", reply_to_id=root.id)
        await self.say("@bob глянь", user="admin")
        await self.say("в ветке", user="alice", thread_id=root.id)  # ветки не считаем
        await self.say("моё", user="bob")
        await self.say("в чате комнаты", user="alice", channel=self.room)
        self.assertEqual(await self.unread("bob"), {self.sat.id: (2, 2), self.room.id: (1, 0)})
        # Автор видит непрочитанным только чужое.
        self.assertEqual((await self.unread("alice"))[self.sat.id], (3, 0))

    async def test_history_before_joining_is_not_unread_and_read_mark_is_shared(self):
        await self.say("до того, как carol пришла")
        await self.join(self.star.id, "carol")
        self.assertEqual(await self.unread("carol"), {})
        await self.say("после")
        self.assertEqual(await self.unread("carol"), {self.sat.id: (1, 0)})

        self.events.clear()
        out = await self.call(unread_api.mark_read, self.star.id, self.sat.id, unread_api.ReadBody(), user="carol")
        self.assertEqual(await self.unread("carol"), {})
        # Остальным устройствам — событие с отметкой.
        sent = [e for uid, e in self.events if uid == self.uid("carol") and e["type"] == "star_channel_read"]
        self.assertEqual(sent, [{"type": "star_channel_read", "star_id": self.star.id, "channel_id": self.sat.id,
                                 "read_at": out.read_at.isoformat()}])
        # Отметка не откатывается назад и не уходит в будущее.
        await self.call(unread_api.mark_read, self.star.id, self.sat.id,
                        unread_api.ReadBody(at=datetime(2020, 1, 1, tzinfo=timezone.utc)), user="carol")
        later = await self.call(unread_api.mark_read, self.star.id, self.sat.id,
                                unread_api.ReadBody(at=datetime.now(timezone.utc) + timedelta(days=1)), user="carol")
        self.assertEqual(later.read_at.date(), datetime.now(timezone.utc).date())
        self.assertGreaterEqual(later.read_at, out.read_at)

    async def test_read_up_to_a_message_leaves_newer_ones_unread(self):
        first = await self.say("первое")
        await self.say("второе")
        async with self.Session() as db:
            await db.execute(update(StarMessage).where(StarMessage.id == first.id)
                             .values(created_at=datetime.now(timezone.utc) - timedelta(minutes=5)))
            await db.commit()
        await self.call(unread_api.mark_read, self.star.id, self.sat.id,
                        unread_api.ReadBody(at=datetime.now(timezone.utc) - timedelta(minutes=4)), user="bob")
        self.assertEqual((await self.unread("bob"))[self.sat.id], (1, 0))

    async def test_rooms_on_closed_floors_are_not_counted(self):
        closed = await self.call(office_api.create_floor, self.star.id, CreateFloor(name="Сейф", access="none"), user="admin")
        safe = await self.call(api.create_channel, self.star.id,
                               CreateChannel(kind="planet", name="Сейф", room_kind="meeting", floor_id=closed.id), user="owner")
        async with self.Session() as db:
            # Пишут в чат закрытой комнаты (у админа доступ есть).
            await db.execute(update(StarMember).values(unread_since=datetime.now(timezone.utc) - timedelta(hours=1)))
            await db.commit()
        await self.say("секрет", user="admin", channel=safe)
        self.assertNotIn(safe.id, await self.unread("bob"))
        self.assertIn(safe.id, await self.unread("owner"))
        # Отметить прочитанным чужой закрытый чат нельзя.
        await self.expect_error(403, unread_api.mark_read, self.star.id, safe.id, unread_api.ReadBody(), user="bob")

    async def test_closed_room_chats_count_only_for_those_who_can_read_them(self):
        # Комната видна в списке, но чат закрытой комнаты читают только те, кто может войти:
        # раньше остальным росло число, которое нельзя было сбросить (прочитать чат — 403).
        cabinet = await self.call(
            api.create_channel, self.star.id,
            CreateChannel(kind="planet", name="Кабинет Боба", access="personal", cabinet_owner_id=self.uid("bob")),
            user="owner",
        )
        async with self.Session() as db:
            await db.execute(update(StarMember).values(unread_since=datetime.now(timezone.utc) - timedelta(hours=1)))
            await db.commit()
        await self.say("Заходите после обеда", user="bob", channel=cabinet)
        await self.expect_error(403, unread_api.mark_read, self.star.id, cabinet.id, unread_api.ReadBody(), user="alice")
        self.assertNotIn(cabinet.id, await self.unread("alice"))
        self.assertIn(cabinet.id, await self.unread("admin"))

    async def test_blocked_in_satellites_or_rooms_is_not_counted_nor_mentions(self):
        from sqlalchemy import select

        from app.api import moderation as moderation_api
        from app.models.inbox import InboxNotification

        bob = self.users["bob"]
        await self.call(moderation_api.block_user, bob.id, body=moderation_api.BlockBody(satellites=True), user="alice")
        await self.say("@alice смотри", user="bob")
        await self.say("в комнате", user="bob", channel=self.room)
        # Спутник заглушён, чат комнаты — нет.
        self.assertEqual(await self.unread("alice"), {self.room.id: (1, 0)})
        async with self.Session() as db:
            mine = (await db.execute(select(InboxNotification).where(
                InboxNotification.user_id == self.uid("alice")))).scalars().all()
        self.assertEqual(mine, [])

        await self.call(moderation_api.block_user, bob.id, body=moderation_api.BlockBody(rooms=True), user="alice")
        self.assertEqual(await self.unread("alice"), {self.sat.id: (1, 1)})
        # Системные (без автора) по-прежнему считаются.
        async with self.Session() as db:
            db.add(StarMessage(star_id=self.star.id, channel_id=self.room.id, sender_id=None, text="сист", kind="system"))
            await db.commit()
        self.assertEqual((await self.unread("alice"))[self.room.id], (1, 0))
