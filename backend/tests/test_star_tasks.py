from datetime import datetime, timedelta, timezone
from uuid import uuid4

from pydantic import ValidationError

from app.api import inbox, star_shares, star_tasks as tasks, stars
from app.core.scheduler import fire_due_task_reminders
from app.schemas.star import SendStarMessage
from tests.stars_base import StarsTestBase


class StarTasksTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.star = await self.star_with_roles(kind="work")
        self.channel = next(item for item in self.star.channels if item.kind == "satellite")
        self.bob = self.users["bob"].id

    async def test_task_from_thread_survives_source_deletion_and_can_be_completed_by_assignee(self):
        args = (self.star.id, self.channel.id)
        root = await self.call(stars.send_message, *args, SendStarMessage(text="Релиз"), user="alice")
        reply = await self.call(stars.send_message, *args, SendStarMessage(text="Проверить сборку", thread_id=root.id), user="alice")
        body = tasks.CreateTask(
            request_id=uuid4(), title="Проверить сборку", assignee_id=self.bob,
            channel_id=self.channel.id, source_message_id=reply.id,
        )
        task = await self.call(tasks.create_task, self.star.id, body, user="alice")
        retry = await self.call(tasks.create_task, self.star.id, body, user="alice")
        self.assertEqual((retry.id, task.source_thread_id), (task.id, root.id))
        box = await self.call(inbox.list_inbox, user="bob", limit=20)
        self.assertEqual([(i.kind, i.data) for i in box.items], [
            ("task_assigned", {"star_id": self.star.id, "task_id": task.id}),
        ])
        await self.expect_error(403, tasks.update_task, self.star.id, task.id, tasks.UpdateTask(title="Другое"), user="bob")
        await self.expect_error(403, tasks.update_task, self.star.id, task.id, tasks.UpdateTask(status="done"), user="mod")
        await self.expect_error(404, tasks.get_task, self.star.id, task.id, user="carol")
        done = await self.call(tasks.update_task, self.star.id, task.id, tasks.UpdateTask(status="done"), user="bob")
        self.assertEqual(done.status, "done")
        page = await self.call(tasks.list_tasks, self.star.id, user="bob", mine=True, status="done", channel_id=self.channel.id)
        self.assertEqual([item.id for item in page.items], [task.id])

        await self.call(stars.delete_message, *args, reply.id, user="alice")
        retained = await self.call(tasks.get_task, self.star.id, task.id, user="bob")
        self.assertIsNone(retained.source_message_id)
        self.assertIsNone(retained.source_thread_id)
        self.assertEqual(retained.title, body.title)

    async def test_only_internal_satellites_and_members_of_work_stars_can_be_used(self):
        await self.expect_error(
            422, tasks.create_task, self.star.id, tasks.CreateTask(title="Чужой", assignee_id=self.users["carol"].id),
            user="alice",
        )
        game = await self.make_star()
        await self.expect_error(404, tasks.list_tasks, game.id, user="owner")
        another = await self.make_star(kind="work", user="carol", name="Партнёр")
        invite = await self.call(star_shares.create_share_invite, self.star.id, self.channel.id, user="owner")
        await self.call(star_shares.accept_invite, invite.code, star_shares.AcceptBody(star_id=another.id), user="carol")
        body = tasks.CreateTask(title="Общий спутник", channel_id=self.channel.id)
        await self.expect_error(409, tasks.create_task, self.star.id, body, user="alice")
        await self.expect_error(404, tasks.create_task, another.id, body, user="carol")

    async def test_deadline_reminder_is_delivered_once_only_for_open_task(self):
        future = datetime.now(timezone.utc) + timedelta(days=2)
        args = (self.star.id, tasks.CreateTask(title="Проверить сроки", assignee_id=self.bob, due_on=future.date()))
        first = await self.call(tasks.create_task, *args, user="alice")
        second = await self.call(tasks.create_task, *args, user="alice")
        await self.call(tasks.update_task, self.star.id, second.id, tasks.UpdateTask(status="done"), user="bob")
        async with self.Session() as db:
            self.assertEqual(await fire_due_task_reminders(db, future + timedelta(days=1)), 1)
            self.assertEqual(await fire_due_task_reminders(db, future + timedelta(days=1)), 0)
        box = await self.call(inbox.list_inbox, user="bob", limit=20)
        self.assertEqual([i.data["task_id"] for i in box.items if i.kind == "task_due"], [first.id])

    async def test_my_tasks_orders_deadlines_across_stars_and_requires_current_membership(self):
        another = await self.make_star(kind="work", user="carol", name="Партнёр")
        await self.join(another.id, "bob", inviter="carol")
        tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).date()
        earlier = await self.call(tasks.create_task, another.id, tasks.CreateTask(
            title="Срочно", assignee_id=self.bob, due_on=tomorrow,
        ), user="carol")
        later = await self.call(tasks.create_task, self.star.id, tasks.CreateTask(
            title="Без срока", assignee_id=self.bob,
        ), user="alice")
        page = await self.call(tasks.list_my_tasks, user="bob", limit=1)
        self.assertTrue(page.has_more)
        self.assertEqual((page.items[0].id, page.items[0].star_name), (earlier.id, another.name))
        next_page = await self.call(tasks.list_my_tasks, user="bob", before_due=tomorrow, before_id=earlier.id)
        self.assertEqual([item.id for item in next_page.items], [later.id])
        await self.call(tasks.update_task, self.star.id, later.id, tasks.UpdateTask(status="done"), user="bob")
        await self.call(stars.leave_star, another.id, user="bob")
        self.assertEqual((await self.call(tasks.list_my_tasks, user="bob")).items, [])
        page = await self.call(tasks.list_my_tasks, user="bob", include_done=True)
        self.assertEqual([item.id for item in page.items], [later.id])

    async def test_estimate_and_time_log_are_visible_to_all_and_written_only_for_oneself(self):
        task = await self.call(tasks.create_task, self.star.id, tasks.CreateTask(
            title="Отчёт", assignee_id=self.bob, estimate_hours=12), user="alice")
        self.assertEqual((task.estimate_hours, task.spent_minutes), (12, 0))
        where = (self.star.id, task.id)
        changed = await self.call(tasks.update_task, *where, tasks.UpdateTask(estimate_hours=20), user="bob")
        self.assertEqual(changed.estimate_hours, 20)

        first = tasks.LogTime(request_id=uuid4(), minutes=90, comment=" Собрал данные ")
        entry = await self.call(tasks.log_time, *where, first, user="bob")
        retry = await self.call(tasks.log_time, *where, first, user="bob")
        self.assertEqual((retry.id, entry.user_id, entry.comment), (entry.id, self.bob, "Собрал данные"))
        await self.expect_error(409, tasks.log_time, *where, first, user="mod")
        await self.call(tasks.log_time, *where, tasks.LogTime(minutes=15, comment="Проверка"), user="mod")
        log = await self.call(tasks.list_time, *where, user="alice")
        self.assertEqual([(i.user_id, i.minutes) for i in log], [(self.users["mod"].id, 15), (self.bob, 90)])
        page = await self.call(tasks.list_tasks, self.star.id, user="alice")
        self.assertEqual([(i.estimate_hours, i.spent_minutes) for i in page.items], [(20, 105)])

        await self.expect_error(403, tasks.delete_time, *where, entry.id, user="alice")
        await self.expect_error(404, tasks.list_time, *where, user="carol")
        await self.call(tasks.delete_time, *where, entry.id, user="bob")
        self.assertEqual((await self.call(tasks.get_task, *where, user="bob")).spent_minutes, 15)
        cleared = await self.call(tasks.update_task, *where, tasks.UpdateTask(estimate_hours=None), user="alice")
        self.assertIsNone(cleared.estimate_hours)

    def test_time_needs_a_comment_and_a_positive_duration(self):
        for bad in ({"minutes": 0, "comment": "Да"}, {"minutes": 6000, "comment": "Да"}, {"minutes": 5, "comment": "  "}):
            with self.assertRaises(ValidationError):
                tasks.LogTime(**bad)
