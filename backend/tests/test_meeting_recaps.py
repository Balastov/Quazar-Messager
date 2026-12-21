from datetime import datetime, timedelta, timezone
from uuid import uuid4

import httpx

from app.api import inbox, meeting_recaps as recaps, star_shares, star_tasks, stars
from app.core.database import get_db
from app.core.security import create_access_token
from app.models.recording import RoomRecording
from app.models.star import StarBooking, StarMessage
from app.schemas.star import CreateChannel, UpdateChannel
from tests.stars_base import StarsTestBase


class MeetingRecapsTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.star = await self.star_with_roles("work")
        self.room = next(channel for channel in self.star.channels if channel.room_kind == "meeting")
        self.satellite = next(channel for channel in self.star.channels if channel.kind == "satellite")
        self.rec_id = await self.recording(self.room.id)
        self.args = (self.star.id, self.rec_id)
        self.action = recaps.RecapAction(id=uuid4(), title="Проверить сборку", assignee_id=self.users["bob"].id)
        self.body = recaps.SaveRecap(version=0, title="Планёрка", decisions="Выходим в пятницу", actions=[self.action])

    async def recording(self, room_id, state="finished"):
        async with self.Session() as db:
            recording = RoomRecording(star_id=self.star.id, channel_id=room_id, started_by=self.users["alice"].id, status=state)
            db.add(recording)
            await db.flush()
            if state in ("finished", "expired"):
                message = StarMessage(star_id=self.star.id, channel_id=room_id, sender_id=self.users["alice"].id,
                                      text="Запись встречи", kind="recording", ref_id=recording.id)
                db.add(message)
                await db.flush()
                recording.message_id = message.id
            await db.commit()
            return recording.id

    async def test_recorder_can_save_and_other_room_readers_can_view_but_not_edit(self):
        blank = await self.call(recaps.get_recap, *self.args, user="alice")
        self.assertTrue(blank.can_edit)
        self.assertIsNone(blank.recap)
        await self.expect_error(403, recaps.save_recap, *self.args, self.body, user="bob")
        saved = await self.call(recaps.save_recap, *self.args, self.body, user="alice")
        retry = await self.call(recaps.save_recap, *self.args, self.body, user="alice")
        self.assertEqual((saved.version, retry.version), (1, 1))
        reader = await self.call(recaps.get_recap, *self.args, user="bob")
        self.assertFalse(reader.can_edit)
        self.assertEqual(reader.recap.decisions, self.body.decisions)
        await self.expect_error(404, recaps.get_recap, *self.args, user="carol")
        await self.expect_error(409, recaps.save_recap, *self.args, self.body.model_copy(update={"title": "Старый клиент"}), user="owner")
        await self.call(stars.update_channel, self.star.id, self.room.id, UpdateChannel(access="invite"), user="owner")
        await self.expect_error(403, recaps.get_recap, *self.args, user="bob")
        self.assertTrue((await self.call(recaps.get_recap, *self.args, user="owner")).can_edit)

    async def test_finished_or_expired_recording_required(self):
        working = await self.recording(self.room.id, "recording")
        await self.expect_error(409, recaps.get_recap, self.star.id, working, user="alice")
        expired = await self.recording(self.room.id, "expired")
        saved = await self.call(recaps.save_recap, self.star.id, expired, self.body, user="alice")
        self.assertEqual(saved.version, 1)

    async def test_put_uses_the_recap_route_in_the_running_application(self):
        from app.main import app

        async def database():
            async with self.Session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        self.addCleanup(app.dependency_overrides.pop, get_db)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.put(
                f"/stars/{self.star.id}/recordings/{self.rec_id}/recap",
                headers={"Authorization": "Bearer " + create_access_token(self.users["alice"].id)},
                json=self.body.model_dump(mode="json"),
            )
            room_response = await client.put(
                f"/stars/{self.star.id}/rooms/{self.room.id}/recaps/{uuid4()}",
                headers={"Authorization": "Bearer " + create_access_token(self.users["alice"].id)},
                json=self.body.model_dump(mode="json"),
            )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["version"], 1)
        self.assertEqual(room_response.status_code, 200, room_response.text)

    async def test_unrecorded_booking_supplies_title_time_and_live_task_status(self):
        room = await self.call(stars.create_channel, self.star.id, CreateChannel(kind="planet", name="Новая Комната"), user="owner")
        now = datetime.now(timezone.utc)
        async with self.Session() as db:
            booking = StarBooking(
                star_id=self.star.id, channel_id=room.id, created_by=self.users["alice"].id,
                title="Планёрка из календаря", starts_at=now - timedelta(hours=2), ends_at=now - timedelta(hours=1),
            )
            db.add(booking)
            await db.commit()
        args = (self.star.id, booking.id)
        opts = {"room_id": room.id}
        picker = await self.call(recaps.list_room_recaps, self.star.id, room.id, user="alice")
        self.assertEqual([item.id for item in picker.bookings], [booking.id])
        initial = await self.call(recaps.get_recap, *args, user="alice", **opts)
        self.assertEqual((initial.default_title, initial.starts_at), (booking.title, booking.starts_at))
        await self.call(recaps.save_recap, *args, self.body, user="alice", **opts)
        picker = await self.call(recaps.list_room_recaps, self.star.id, room.id, user="alice")
        self.assertEqual([item.id for item in picker.items], [booking.id])
        self.assertEqual(picker.bookings, [])
        linked = await self.call(
            recaps.create_recap_task, *args, self.action.id, recaps.RecapVersion(version=1), user="alice", **opts,
        )
        task_id = linked.actions[0]["task_id"]
        view = await self.call(recaps.get_recap, *args, user="bob", **opts)
        self.assertFalse(view.can_edit)
        self.assertEqual(view.task_statuses, {task_id: "open"})
        self.assertEqual(view.task_bitrix, {})
        await self.call(star_tasks.update_task, self.star.id, task_id, star_tasks.UpdateTask(status="done"), user="bob")
        view = await self.call(recaps.get_recap, *args, user="alice", **opts)
        self.assertEqual(view.task_statuses, {task_id: "done"})
        self.assertEqual(view.recap.version, 1)
        await self.expect_error(404, recaps.get_recap, *args, user="carol", **opts)

    async def test_action_and_publication_are_idempotent_and_updates_reuse_the_same_message(self):
        await self.call(recaps.save_recap, *self.args, self.body, user="alice")
        task_request = (*self.args, self.action.id, recaps.RecapVersion(version=1))
        result = await self.call(recaps.create_recap_task, *task_request, user="alice")
        repeated = await self.call(recaps.create_recap_task, *task_request, user="owner")
        task_id = result.actions[0]["task_id"]
        self.assertEqual(repeated.actions[0]["task_id"], task_id)
        box = await self.call(inbox.list_inbox, user="bob", limit=20)
        self.assertEqual([item.data["task_id"] for item in box.items], [task_id])
        task = await self.call(star_tasks.get_task, self.star.id, task_id, user="bob")
        self.assertEqual(task.title, self.action.title)
        self.assertIsNone(task.source_message_id)

        body = recaps.PublishRecap(version=1, channel_id=self.satellite.id)
        before_publish = await self.call(stars.list_messages, self.star.id, self.satellite.id, user="bob", limit=30, before_id=None)
        published = await self.call(recaps.publish_recap, *self.args, body, user="alice")
        retried = await self.call(recaps.publish_recap, *self.args, body, user="alice")
        self.assertEqual(published.published_message_id, retried.published_message_id)
        updated = await self.call(recaps.save_recap, *self.args,
                                  self.body.model_copy(update={"version": 1, "decisions": "Перенесли на понедельник"}), user="mod")
        self.assertEqual(updated.actions[0]["task_id"], task_id)
        refreshed = await self.call(recaps.publish_recap, *self.args, body.model_copy(update={"version": 2}), user="mod")
        self.assertEqual(refreshed.published_message_id, published.published_message_id)
        feed = await self.call(stars.list_messages, self.star.id, self.satellite.id, user="bob", limit=30, before_id=None)
        self.assertEqual(len(feed), len(before_publish) + 1)
        self.assertIn("Перенесли на понедельник", feed[-1].text)
        self.assertIn(self.action.title, feed[-1].text)
        self.assertIsNone(feed[-1].recording)
        self.assertEqual(feed[-1].kind, "meeting_recap")
        task = await self.call(star_tasks.get_task, self.star.id, task_id, user="bob")
        self.assertEqual(task.source_message_id, published.published_message_id)

    async def test_publication_obeys_announcement_rights_and_does_not_expose_a_room_recap_to_partners(self):
        announcement = await self.call(stars.create_channel, self.star.id, CreateChannel(kind="satellite", name="Новости"), user="owner")
        announcement = await self.call(stars.update_channel, self.star.id, announcement.id, UpdateChannel(announcement=True), user="owner")
        await self.call(recaps.save_recap, *self.args, self.body, user="alice")
        await self.expect_error(403, recaps.publish_recap, *self.args, recaps.PublishRecap(version=1, channel_id=announcement.id), user="alice")

        partner = await self.make_star(kind="work", user="carol", name="Партнёр")
        invite = await self.call(star_shares.create_share_invite, self.star.id, self.satellite.id, user="owner")
        await self.call(star_shares.accept_invite, invite.code, star_shares.AcceptBody(star_id=partner.id), user="carol")
        await self.call(recaps.publish_recap, *self.args, recaps.PublishRecap(version=1, channel_id=self.satellite.id), user="alice")
        messages = await self.call(stars.list_messages, partner.id, self.satellite.id, user="carol", limit=20, before_id=None)
        self.assertEqual(len(messages), 1)
        self.assertIn(self.body.decisions, messages[0].text)
        self.assertIsNone(messages[0].recording)
        await self.expect_error(404, recaps.get_recap, *self.args, user="carol")

    async def test_publication_requires_assignees_and_creates_a_task_per_action(self):
        unassigned = recaps.RecapAction(id=uuid4(), title="Найти подрядчика")
        body = self.body.model_copy(update={"actions": [self.action, unassigned]})
        await self.call(recaps.save_recap, *self.args, body, user="alice")
        publish = recaps.PublishRecap(version=1, channel_id=self.satellite.id)
        error = await self.expect_error(422, recaps.publish_recap, *self.args, publish, user="alice")
        self.assertEqual(error.detail, recaps.MISSING_ASSIGNEE)
        view = await self.call(recaps.get_recap, *self.args, user="alice")
        self.assertIsNone(view.recap.published_message_id)

        fixed = self.body.model_copy(update={"version": 1, "actions": [
            self.action, unassigned.model_copy(update={"assignee_id": self.users["alice"].id}),
        ]})
        await self.call(recaps.save_recap, *self.args, fixed, user="alice")
        published = await self.call(recaps.publish_recap, *self.args, publish.model_copy(update={"version": 2}), user="alice")
        task_ids = [action["task_id"] for action in published.actions]
        self.assertTrue(all(task_ids))
        self.assertEqual(len(set(task_ids)), 2)
        for task_id, action in zip(task_ids, fixed.actions):
            task = await self.call(star_tasks.get_task, self.star.id, task_id, user="bob")
            self.assertEqual((task.title, task.assignee_id), (action.title, action.assignee_id))
            self.assertEqual(task.source_message_id, published.published_message_id)
        box = await self.call(inbox.list_inbox, user="bob", limit=20)
        self.assertEqual([item.data["task_id"] for item in box.items if item.kind == "task_assigned"], [task_ids[0]])

        retried = await self.call(recaps.publish_recap, *self.args, publish.model_copy(update={"version": 2}), user="alice")
        self.assertEqual([action["task_id"] for action in retried.actions], task_ids)
        page = await self.call(star_tasks.list_tasks, self.star.id, user="bob")
        self.assertEqual(len(page.items), 2)

    async def test_republishing_an_old_publication_creates_the_missing_tasks(self):
        from app.models.meeting_recap import MeetingRecap

        await self.call(recaps.save_recap, *self.args, self.body, user="alice")
        publish = recaps.PublishRecap(version=1, channel_id=self.satellite.id)
        published = await self.call(recaps.publish_recap, *self.args, publish, user="alice")
        async with self.Session() as db:
            # Итоги, опубликованные до автосоздания задач: поручение без задачи.
            recap = await db.get(MeetingRecap, self.rec_id)
            recap.actions = [{**action, "task_id": None} for action in recap.actions]
            await db.commit()
        again = await self.call(recaps.publish_recap, *self.args, publish, user="alice")
        self.assertEqual(again.published_message_id, published.published_message_id)
        self.assertIsNotNone(again.actions[0]["task_id"])
        self.assertNotEqual(again.actions[0]["task_id"], published.actions[0]["task_id"])
