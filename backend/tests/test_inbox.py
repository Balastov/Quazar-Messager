"""Зелёный колокольчик: уведомления о бронях и отметка «прочитано»."""

from datetime import datetime, timedelta, timezone
from unittest import mock

from sqlalchemy import select, update

from app.api import inbox as inbox_api
from app.api import star_work as work
from app.api import stars
from app.core import inbox
from app.models.inbox import InboxNotification
from app.schemas.star import SendStarMessage
from tests.stars_base import StarsTestBase


def soon(minutes: int) -> datetime:
    return datetime.now(timezone.utc) + timedelta(minutes=minutes)


class InboxTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.pushes: list[tuple[str, dict]] = []

        async def push(user_id, payload):
            self.pushes.append((user_id, payload))
            return 1

        async def set_manual(user_id, kind, until):
            return None

        for patcher in (
            mock.patch.object(work, "send_push_to_user", push),
            mock.patch.object(work.presence, "set_manual", set_manual),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.star = await self.star_with_roles(kind="work")
        self.room = next(c for c in self.star.channels if c.kind == "planet" and c.room_kind != "lobby")

    def uid(self, name: str) -> str:
        return self.users[name].id

    async def inbox(self, user: str):
        return await self.call(inbox_api.list_inbox, user=user, before=None, limit=30)

    async def book(self, attendees=("bob", "mod"), user="alice", title="Планёрка", start=60, end=90):
        return await self.call(
            work.create_booking, self.star.id, self.room.id,
            work.BookingBody(title=title, starts_at=soon(start), ends_at=soon(end),
                             attendees=[self.uid(n) for n in attendees]),
            user=user,
        )

    async def test_marked_people_get_an_invite_in_the_bell(self):
        booking = await self.book()
        for name in ("bob", "mod"):
            box = await self.inbox(name)
            self.assertEqual(box.unread, 1)
            item = box.items[0]
            self.assertEqual(item.kind, "booking_invite")
            self.assertIn("Планёрка", item.title)
            self.assertIn(self.room.name, item.body)
            self.assertEqual(item.data["channel_id"], self.room.id)
            self.assertEqual(item.data["booking_id"], booking.id)
        # Автор и неотмеченные ничего не получают.
        self.assertEqual((await self.inbox("alice")).unread, 0)
        self.assertEqual((await self.inbox("owner")).unread, 0)
        # Сразу видно на открытых устройствах; push — отмеченным.
        live = [uid for uid, e in self.events if e["type"] == "inbox_new"]
        self.assertEqual(sorted(live), sorted([self.uid("bob"), self.uid("mod")]))
        self.assertEqual({uid for uid, p in self.pushes if p.get("type") == "inbox"}, {self.uid("bob"), self.uid("mod")})

    async def test_reading_lowers_the_counter_on_every_device(self):
        await self.book(title="Раз")
        await self.book(title="Два", start=100, end=120)
        box = await self.inbox("bob")
        self.assertEqual(box.unread, 2)
        self.events.clear()
        left = await self.call(inbox_api.read_one, box.items[0].id, user="bob")
        self.assertEqual(left.unread, 1)
        self.assertIn((self.uid("bob"), {"type": "inbox_read", "ids": [box.items[0].id], "unread": 1}), self.events)
        # Чужое уведомление не прочитать.
        await self.expect_error(404, inbox_api.read_one, box.items[1].id, user="mod")
        self.assertEqual((await self.call(inbox_api.read_all, user="bob")).unread, 0)
        box = await self.inbox("bob")
        self.assertTrue(all(i.read_at for i in box.items))

    async def test_cancellation_reminder_and_start_reach_the_bell(self):
        booking = await self.book(start=30, end=60)
        await self.call(inbox_api.read_all, user="bob")
        async with self.Session() as db:
            await work.booking_tick(db, booking.starts_at - timedelta(minutes=5))
            await work.booking_tick(db, booking.starts_at + timedelta(minutes=1))
        bob = [i.kind for i in (await self.inbox("bob")).items]
        alice = [i.kind for i in (await self.inbox("alice")).items]
        self.assertEqual(bob[:2], ["booking_started", "booking_soon"])
        self.assertEqual(alice, ["booking_started", "booking_soon"])

        # Отменил админ — узнают и автор, и отмеченные, но не сам отменивший.
        await self.call(work.cancel_booking, self.star.id, booking.id, user="admin")
        for name in ("alice", "bob", "mod"):
            first = (await self.inbox(name)).items[0]
            self.assertEqual(first.kind, "booking_cancelled")
            self.assertIn("отменена", first.title)
        self.assertEqual((await self.inbox("admin")).unread, 0)

    async def test_author_cancelling_tells_only_the_marked(self):
        booking = await self.book(attendees=("bob",))
        await self.call(work.cancel_booking, self.star.id, booking.id, user="alice")
        self.assertEqual([i.kind for i in (await self.inbox("bob")).items], ["booking_cancelled", "booking_invite"])
        self.assertEqual((await self.inbox("alice")).items, [])

    async def test_thread_follow_and_mention_share_one_entry_and_open_at_an_older_reply(self):
        channel = next(c for c in self.star.channels if c.kind == "satellite")
        route = (self.star.id, channel.id)
        root = await self.call(stars.send_message, *route, SendStarMessage(text="Обсудим"), user="alice")
        thread = (*route, root.id)
        for _ in range(2):
            await self.call(work.set_thread_subscription, *thread, work.ThreadFollow(followed=True), user="bob")
        await self.expect_error(404, work.set_thread_subscription, *thread, work.ThreadFollow(followed=True), user="carol")
        reply = await self.call(stars.send_message, *route, SendStarMessage(text="Привет @bob", thread_id=root.id), user="alice")
        later = await self.call(stars.send_message, *route, SendStarMessage(text="Ещё ответ", thread_id=root.id), user="alice")
        bob = await self.inbox("bob")
        self.assertEqual([(i.kind, i.data["message_id"]) for i in bob.items], [("thread_reply", later.id), ("mention", reply.id)])
        self.assertEqual(bob.items[1].data["thread_id"], root.id)
        self.assertEqual((await self.inbox("alice")).items, [])
        self.assertEqual((await self.inbox("admin")).items, [])
        messages = await self.call(work.thread_messages, *thread, user="bob", limit=1, focus_id=reply.id)
        self.assertEqual([m.id for m in messages], [root.id, reply.id])
        self.assertTrue(messages[0].thread_followed)
        await self.call(inbox_api.read_one, bob.items[0].id, user="bob")
        unread = await self.call(inbox_api.list_inbox, user="bob", limit=1, unread_only=True)
        self.assertEqual([i.id for i in unread.items], [bob.items[1].id])

        await self.call(work.set_thread_subscription, *thread, work.ThreadFollow(followed=False), user="bob")
        await self.call(stars.send_message, *route, SendStarMessage(text="После отписки", thread_id=root.id), user="alice")
        self.assertEqual(len((await self.inbox("bob")).items), 2)

    def test_older_than_ten_calendar_days_is_counted_by_moscow_dates(self):
        # 26.11 в 02:00 по Москве (25.11 23:00 UTC): хранится всё с 16.11 00:00 по Москве.
        now = datetime(2026, 11, 25, 23, 0, tzinfo=timezone.utc)
        self.assertEqual(inbox.cutoff(now), datetime(2026, 11, 15, 21, 0, tzinfo=timezone.utc))

    async def test_cleanup_removes_read_and_unread_after_ten_calendar_days(self):
        await self.book(title="Старое")
        await self.book(title="Свежее", start=100, end=120)
        box = await self.inbox("bob")
        old = next(i for i in box.items if "Старое" in i.title + i.body)
        async with self.Session() as db:
            await db.execute(update(InboxNotification).where(InboxNotification.id == old.id)
                             .values(created_at=inbox.cutoff() - timedelta(minutes=1)))
            # Ровно на границе (начало 10-го дня назад) — ещё хранится.
            await db.execute(update(InboxNotification).where(InboxNotification.id != old.id)
                             .values(created_at=inbox.cutoff()))
            await db.commit()
        self.events.clear()
        with mock.patch.dict(inbox.manager.user_connections, {self.uid("bob"): [object()]}):
            async with self.Session() as db:
                removed = await inbox.cleanup(db, force=True)
                # Раз в час: повторный вызов из планировщика ничего не делает.
                self.assertEqual(await inbox.cleanup(db), 0)
        self.assertEqual(removed, 1)
        left = await self.inbox("bob")
        self.assertEqual([i.id for i in left.items if i.id == old.id], [])
        self.assertEqual(left.unread, 1)
        self.assertIn((self.uid("bob"), {"type": "inbox_removed", "ids": [old.id], "unread": 1}), self.events)
        # Остальные — ровно на границе — остались: у bob «Свежее», у mod оба.
        async with self.Session() as db:
            self.assertEqual(len((await db.execute(select(InboxNotification))).scalars().all()), 3)

