"""«Напомнить…» на сообщении Спутника: доступ, одно на сообщение, срабатывание с текстом, отмена."""

from datetime import datetime, timedelta, timezone
from unittest import mock

from sqlalchemy import delete, select

from app.api import inbox as inbox_api
from app.api import later
from app.api import stars
from app.core import push, scheduler
from app.models.star import StarMember, StarMessageReminder
from app.schemas.star import SendStarMessage
from tests.stars_base import StarsTestBase


def soon(minutes=60):
    return datetime.now(timezone.utc) + timedelta(minutes=minutes)


class StarReminderTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.star = await self.star_with_roles()
        self.sat = next(c for c in self.star.channels if c.kind == "satellite")
        patcher = mock.patch.object(stars, "_push_message", new_callable=mock.AsyncMock)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.pushes: list[tuple[str, dict]] = []

        async def push_to_user(user_id, payload):
            self.pushes.append((user_id, payload))
            return 1

        push_patch = mock.patch.object(push, "send_push_to_user", push_to_user)
        push_patch.start()
        self.addCleanup(push_patch.stop)
        self.msg = await self.call(
            stars.send_message, self.star.id, self.sat.id, SendStarMessage(text="Сдать отчёт до пятницы"), user="bob",
        )
        self.events.clear()

    def body(self, at=None, message_id=None):
        return later.StarReminderBody(
            star_id=self.star.id, channel_id=self.sat.id, message_id=message_id or self.msg.id, remind_at=at or soon(),
        )

    async def run_job(self, now):
        async with self.Session() as db:
            return await scheduler.fire_due_star_reminders(db, now)

    async def test_reminder_fires_once_into_activity_with_text_and_push(self):
        first = await self.call(later.set_star_reminder, self.body(soon(60)), user="alice")
        self.assertEqual((first.kind, first.place, first.preview), ("star", f"#{self.sat.name}", "Сдать отчёт до пятницы"))
        # Повторно на то же сообщение — переставить время, а не второе напоминание.
        again = await self.call(later.set_star_reminder, self.body(soon(300)), user="alice")
        self.assertEqual(again.id, first.id)
        mine = await self.call(later.list_reminders, user="alice")
        self.assertEqual([(r.id, r.kind, r.star_name) for r in mine], [(first.id, "star", self.star.name)])
        self.assertEqual(await self.call(later.list_reminders, user="bob"), [])
        self.assertIn((self.users["alice"].id, {"type": "reminders_changed"}), self.events)

        self.assertEqual(await self.run_job(soon(120)), 0)
        self.assertEqual(await self.run_job(soon(360)), 1)
        self.assertEqual(await self.run_job(soon(400)), 0)

        box = await self.call(inbox_api.list_inbox, user="alice", limit=30)
        self.assertEqual([(i.kind, i.body) for i in box.items], [
            ("reminder", f"#{self.sat.name}: Сдать отчёт до пятницы"),
        ])
        self.assertEqual(box.items[0].data["message_id"], self.msg.id)
        self.assertEqual(box.items[0].data["channel_id"], self.sat.id)
        self.assertEqual(len(self.pushes), 1)
        uid, payload = self.pushes[0]
        self.assertEqual(uid, self.users["alice"].id)
        self.assertEqual(payload["tag"], f"quazar-inbox-{box.items[0].id}")
        self.assertEqual(await self.call(later.list_reminders, user="alice"), [])

    async def test_only_readers_can_set_and_only_owner_can_cancel(self):
        await self.expect_error(404, later.set_star_reminder, self.body(), user="carol")
        reminder = await self.call(later.set_star_reminder, self.body(), user="alice")
        await self.expect_error(404, later.cancel_reminder, reminder.id, user="bob")
        await self.call(later.cancel_reminder, reminder.id, user="alice")
        self.assertEqual(await self.run_job(soon(120)), 0)
        await self.expect_error(422, later.set_star_reminder, self.body(datetime.now(timezone.utc)), user="alice")

    async def test_reminder_goes_with_its_message(self):
        await self.call(later.set_star_reminder, self.body(), user="alice")
        await self.call(stars.delete_message, self.star.id, self.sat.id, self.msg.id, user="bob")
        self.assertEqual(await self.call(later.list_reminders, user="alice"), [])
        self.assertEqual(await self.run_job(soon(120)), 0)

    async def test_left_the_star_means_no_reminder(self):
        await self.call(later.set_star_reminder, self.body(), user="alice")
        async with self.Session() as db:
            await db.execute(delete(StarMember).where(
                StarMember.star_id == self.star.id, StarMember.user_id == self.users["alice"].id,
            ))
            await db.commit()
        self.assertEqual(await self.run_job(soon(120)), 0)
        self.assertEqual(self.pushes, [])
        async with self.Session() as db:
            self.assertEqual((await db.execute(select(StarMessageReminder))).scalars().all(), [])
