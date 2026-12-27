"""Свой набор напоминаний у брони, серии и сбора (app/core/event_reminders.py).

Нужна PostgreSQL (TEST_DATABASE_URL); без базы тесты пропускаются.
"""

import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from pydantic import ValidationError
from sqlalchemy import select

from app.api import star_play as play
from app.api import star_work as work
from app.api import stars as api
from app.core import event_reminders
from app.models.inbox import InboxNotification
from app.models.star import StarBooking, StarBookingSeries, StarChannel, StarLfg
from app.schemas.star import CreateChannel
from tests.stars_base import StarsTestBase

DAY, HOUR = 1440, 60


def ahead(**kw) -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0) + timedelta(**kw)


class NextAtTest(unittest.TestCase):
    def test_skips_the_past_and_the_start_itself(self):
        now = datetime(2026, 12, 26, 9, 0, tzinfo=timezone.utc)
        start = now + timedelta(hours=5)
        self.assertEqual(event_reminders.next_at([DAY, HOUR, 10, 0], start, now), start - timedelta(hours=1))
        self.assertEqual(event_reminders.next_at([DAY, HOUR, 10, 0], start, start - timedelta(hours=1)),
                         start - timedelta(minutes=10))
        for remind in (None, [], [0], [DAY]):
            self.assertIsNone(event_reminders.next_at(remind, start, now))

    def test_request_is_normalized(self):
        body = play.LfgRemindBody(remind=[0, HOUR, DAY, HOUR])
        self.assertEqual(body.remind, [DAY, HOUR, 0])
        for bad in ([-1], [event_reminders.MAX_BEFORE + 1], list(range(11))):
            with self.assertRaises(ValidationError):
                play.LfgRemindBody(remind=bad)


class EventRemindersTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.pushes: list[tuple[str, dict]] = []

        async def push(user_id, payload):
            self.pushes.append((user_id, payload))

        async def status(*_):
            pass

        for patch in (mock.patch.object(work, "send_push_to_user", push), mock.patch.object(play, "send_push_to_user", push),
                      mock.patch.object(work.presence, "set_manual", status)):
            patch.start()
            self.addCleanup(patch.stop)
        self.star = await self.make_star(kind="work")
        for name in ("alice", "bob"):
            await self.join(self.star.id, name)
        self.room = await self.call(
            api.create_channel, self.star.id, CreateChannel(kind="planet", name="Переговорная"), user="owner"
        )
        async with self.Session() as db:
            self.sat = (await db.execute(select(StarChannel).where(
                StarChannel.star_id == self.star.id, StarChannel.kind == "satellite"))).scalars().first()

    def uid(self, name: str) -> str:
        return self.users[name].id

    def events_of(self, kind: str) -> list[dict]:
        return [e for _, e in self.events if e["type"] == kind]

    async def book(self, start, remind=None, **kw):
        return await self.call(work.create_booking, self.star.id, self.room.id, work.BookingBody(
            title="Демо", starts_at=start, ends_at=start + timedelta(hours=1), attendees=[self.uid("bob")],
            remind=remind, **kw), user="alice")

    def edit(self, b, **kw):
        return work.BookingEdit(**{"title": b.title, "starts_at": b.starts_at, "ends_at": b.ends_at,
                                   "attendees": b.attendees, **kw})

    async def tick(self, at) -> list[str]:
        """Что пришло Бобу на телефон за один проход планировщика."""
        self.pushes.clear()
        async with self.Session() as db:
            await work.booking_tick(db, at)
            await play.remind_due_lfg(db, at)
            await play.start_due_lfg(db, at)
        return [p["title"] for uid, p in self.pushes if uid == self.uid("bob")]

    async def kinds(self) -> list[str]:
        async with self.Session() as db:
            return list((await db.execute(select(InboxNotification.kind).where(
                InboxNotification.user_id == self.uid("bob")).order_by(InboxNotification.created_at))).scalars())

    async def test_booking_reminds_at_every_chosen_moment(self):
        start = ahead(days=2)
        b = await self.book(start, [DAY, HOUR, 0])
        self.assertEqual(b.remind, [DAY, HOUR, 0])
        self.assertEqual(await self.tick(start - timedelta(days=1, minutes=1)), [])
        self.assertEqual(await self.tick(start - timedelta(days=1)), ["Напоминание: встреча «Демо»"])
        self.assertIn("завтра в ", self.pushes[0][1]["body"])
        self.assertEqual(await self.tick(start - timedelta(hours=23)), [])
        self.assertEqual(await self.tick(start - timedelta(hours=1)), ["Скоро встреча «Демо»"])
        # Оверлей десктопа — только о совсем близкой встрече; обычных «10 минут» в наборе нет.
        self.assertEqual(self.events_of("star_booking_soon"), [])
        self.assertEqual(await self.tick(start - timedelta(minutes=10)), [])
        self.assertEqual(await self.tick(start), ["Началась встреча «Демо»"])
        self.assertEqual(await self.tick(start + timedelta(minutes=1)), [])

    async def test_default_stays_as_it_was(self):
        start = ahead(days=2)
        b = await self.book(start)
        self.assertIsNone(b.remind)
        self.assertEqual(await self.tick(start - timedelta(hours=1)), [])
        self.assertEqual(await self.tick(start - timedelta(minutes=10)), ["Скоро встреча «Демо»"])
        self.assertTrue(self.events_of("star_booking_soon"))
        self.assertEqual(await self.tick(start), [])  # начало — только в «Активность»
        self.assertEqual((await self.kinds())[-1], "booking_started")

    async def test_empty_set_is_silent(self):
        start = ahead(days=2)
        await self.book(start, [])
        for at in (start - timedelta(minutes=10), start):
            self.assertEqual(await self.tick(at), [])
        self.assertEqual(await self.kinds(), ["booking_invite"])

    async def test_editing_only_reminders_is_quiet_and_old_apps_keep_them(self):
        start = ahead(days=2)
        b = await self.book(start)
        self.pushes.clear()
        await self.expect_error(403, work.update_booking, self.star.id, b.id, self.edit(b, remind=[HOUR]), user="bob", scope="one")
        out = await self.call(work.update_booking, self.star.id, b.id, self.edit(b, remind=[HOUR]), user="alice", scope="one")
        self.assertEqual(out.remind, [HOUR])
        self.assertEqual((self.pushes, await self.kinds()), ([], ["booking_invite"]))
        # Прежнее приложение перенесло встречу и про напоминания не знает.
        moved = start + timedelta(hours=3)
        out = await self.call(work.update_booking, self.star.id, b.id,
                              self.edit(b, starts_at=moved, ends_at=moved + timedelta(hours=1)), user="alice", scope="one")
        self.assertEqual(out.remind, [HOUR])
        self.assertEqual(await self.tick(start - timedelta(hours=1)), [])
        self.assertEqual(await self.tick(moved - timedelta(hours=1)), ["Скоро встреча «Демо»"])
        out = await self.call(work.update_booking, self.star.id, b.id, self.edit(out, remind=None), user="alice", scope="one")
        self.assertIsNone(out.remind)
        self.assertEqual(await self.tick(moved - timedelta(minutes=10)), ["Скоро встреча «Демо»"])

    async def test_series_passes_reminders_to_new_meetings(self):
        start = ahead(days=1)
        first = await self.book(start, [HOUR], repeat=work.RepeatBody(freq="daily"), tz="UTC")
        await self.call(work.update_booking, self.star.id, first.id, self.edit(first, remind=[DAY, 10]), user="alice", scope="all")
        async with self.Session() as db:
            before = len((await db.execute(select(StarBooking.id))).all())
            await work.extend_series(db, datetime.now(timezone.utc) + timedelta(days=3))
            rows = (await db.execute(select(StarBooking).order_by(StarBooking.starts_at))).scalars().all()
            series = (await db.execute(select(StarBookingSeries))).scalar_one()
        self.assertGreater(len(rows), before)
        self.assertEqual(series.remind, [DAY, 10])
        self.assertTrue(all(r.remind == [DAY, 10] for r in rows))
        self.assertEqual(rows[-1].remind_at, rows[-1].starts_at - timedelta(days=1))

    async def gather(self, start, remind=None) -> StarLfg:
        await self.call(play.create_lfg, self.star.id, self.sat.id,
                        play.LfgBody(title="Ретро", slots=5, starts_at=start, remind=remind), user="alice")
        async with self.Session() as db:
            lfg = (await db.execute(select(StarLfg))).scalar_one()
        await self.call(play.join_lfg, self.star.id, lfg.id, user="bob")
        return lfg

    async def test_gathering_reminds_and_can_be_changed(self):
        start = ahead(days=2)
        lfg = await self.gather(start)
        body = play.LfgRemindBody(remind=[HOUR, 0])
        await self.expect_error(403, play.set_lfg_remind, self.star.id, lfg.id, body, user="bob")
        out = await self.call(play.set_lfg_remind, self.star.id, lfg.id, body, user="alice")
        self.assertEqual(out.remind, [HOUR, 0])
        self.assertEqual(await self.tick(start - timedelta(hours=1)), ["Скоро сбор «Ретро»"])
        self.assertEqual(await self.tick(start - timedelta(minutes=59)), [])
        self.assertEqual(await self.tick(start), ["Сбор «Ретро» начинается"])
        await self.expect_error(409, play.set_lfg_remind, self.star.id, lfg.id, body, user="alice")

    async def test_gathering_without_start_moment_opens_silently(self):
        start = ahead(days=2)
        await self.gather(start, [10])
        self.assertEqual(await self.tick(start - timedelta(minutes=10)), ["Скоро сбор «Ретро»"])
        self.assertEqual(await self.tick(start), [])
        self.assertEqual(self.events_of("star_lfg_start"), [])
        async with self.Session() as db:
            self.assertEqual((await db.execute(select(StarLfg.status))).scalar_one(), "started")

    async def test_gathering_without_time_has_nothing_to_remind_of(self):
        lfg = await self.gather(None, [HOUR])
        self.assertIsNone(lfg.remind)
        await self.expect_error(422, play.set_lfg_remind, self.star.id, lfg.id, play.LfgRemindBody(remind=[HOUR]), user="alice")


if __name__ == "__main__":
    unittest.main()
