"""Закрытые встречи и публикация итогов в Спутник Комнаты."""

from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import select

from app.api import meeting_recaps as recaps, recordings as recordings_api, star_files as files_api, stars
from app.core import meeting_privacy
from app.models.meeting_recap import RoomMeetingRecap
from app.models.recording import RecordingParticipant, RoomRecording
from app.models.star import StarBooking, StarFile, StarMessage, StarMessageRevision
from app.models.user import User
from app.schemas.star import CreateChannel
from tests.stars_base import StarsTestBase


class HiddenMeetingsTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.star = await self.star_with_roles("work")
        self.room = next(channel for channel in self.star.channels if channel.room_kind == "meeting")
        self.satellite = next(channel for channel in self.star.channels if channel.kind == "satellite")
        async with self.Session() as db:
            rec = RoomRecording(star_id=self.star.id, channel_id=self.room.id, started_by=self.users["alice"].id,
                                status="finished", title="Совет директоров")
            db.add(rec)
            await db.flush()
            message = StarMessage(star_id=self.star.id, channel_id=self.room.id, sender_id=self.users["alice"].id,
                                  text="Запись встречи", kind="recording", ref_id=rec.id)
            db.add(message)
            await db.flush()
            rec.message_id = message.id
            db.add(StarFile(id=rec.video_file_id, star_id=self.star.id, channel_id=self.room.id,
                            uploader_id=self.users["alice"].id, name="video.webm", mime="video/webm", size=10,
                            message_id=message.id))
            db.add(RecordingParticipant(recording_id=rec.id, identity=self.users["bob"].id,
                                        user_id=self.users["bob"].id, name="Боб"))
            await db.commit()
            self.rec_id, self.video_id, self.message_id = rec.id, rec.video_file_id, message.id
        self.args = (self.star.id, self.rec_id)
        self.body = recaps.SaveRecap(version=0, title="Итоги совета", decisions="Покупаем завод")

    async def hide(self, hidden=True, user="alice"):
        return await self.call(recordings_api.set_recording_hidden, *self.args,
                               recordings_api.RecordingPrivacy(hidden=hidden), user=user)

    async def room_feed(self, user):
        return await self.call(stars.list_messages, self.star.id, self.room.id, user=user, limit=30, before_id=None)

    async def test_hidden_recording_is_visible_only_to_participants_owner_and_quazar_admin(self):
        out = await self.hide()
        self.assertTrue(out.hidden)
        self.assertFalse(out.locked)
        self.assertEqual(out.title, "Совет директоров")
        for user in ("alice", "bob", "owner"):
            card = next(m for m in await self.room_feed(user) if m.id == self.message_id).recording
            self.assertFalse(card.locked, user)
            self.assertEqual(card.title, "Совет директоров")
            await self.call(recaps.get_recap, *self.args, user=user)
        for user in ("mod", "admin"):
            message = next(m for m in await self.room_feed(user) if m.id == self.message_id)
            self.assertEqual(message.text, meeting_privacy.HIDDEN_RECORDING_TEXT)
            self.assertTrue(message.recording.locked)
            self.assertEqual((message.recording.title, message.recording.participants, message.recording.video),
                             ("", [], None))
            await self.expect_error(404, recaps.get_recap, *self.args, user=user)
            await self.expect_error(404, recordings_api.get_recording, *self.args, user=user)
            await self.expect_error(404, files_api.download_file, self.star.id, self.video_id, user=user)
            listed = await self.call(files_api.list_files, self.star.id, user=user, q="", channel_id=None, kind="all",
                                     before=None, limit=50, sort="date", order="desc", offset=0)
            self.assertNotIn(self.video_id, [f.id for f in listed.files])
        # Модератор не участник — ни открыть, ни закрыть встречу не может.
        await self.expect_error(404, recordings_api.set_recording_hidden, *self.args,
                                recordings_api.RecordingPrivacy(hidden=False), user="mod")
        async with self.Session() as db:
            user = await db.get(User, self.users["mod"].id)
            user.is_superuser = True
            await db.commit()
            self.users["mod"].is_superuser = True
        self.assertFalse((await self.call(recordings_api.get_recording, *self.args, user="mod")).locked)
        # Участник без права управлять записью закрыть её обратно не может.
        await self.expect_error(403, recordings_api.set_recording_hidden, *self.args,
                                recordings_api.RecordingPrivacy(hidden=False), user="bob")
        opened = await self.hide(False, "owner")
        self.assertFalse(opened.hidden)
        card = next(m for m in await self.room_feed("admin") if m.id == self.message_id).recording
        self.assertEqual(card.title, "Совет директоров")

    async def test_recap_goes_to_the_meeting_room_chat_and_hides_with_the_meeting(self):
        await self.call(recaps.save_recap, *self.args, self.body, user="alice")
        view = await self.call(recaps.get_recap, *self.args, user="alice")
        self.assertEqual((view.room_id, view.hidden, view.can_hide), (self.room.id, False, True))
        other = await self.call(stars.create_channel, self.star.id, CreateChannel(kind="planet", name="Курилка"), user="owner")
        with self.assertRaises(HTTPException) as ctx:
            await self.call(recaps.publish_recap, *self.args, recaps.PublishRecap(version=1, channel_id=other.id), user="alice")
        self.assertEqual(ctx.exception.status_code, 422)
        published = await self.call(recaps.publish_recap, *self.args,
                                    recaps.PublishRecap(version=1, channel_id=self.room.id), user="alice")
        message = next(m for m in await self.room_feed("mod") if m.id == published.published_message_id)
        self.assertIn("Покупаем завод", message.text)
        self.assertEqual((message.kind, message.recap.id, message.recap.hidden), ("meeting_recap", self.rec_id, False))
        # Правка оставляет прежнюю версию текста — закрытие встречи её стирает.
        await self.call(recaps.save_recap, *self.args, self.body.model_copy(update={"version": 1, "decisions": "Продаём завод"}),
                        user="alice")
        await self.call(recaps.publish_recap, *self.args, recaps.PublishRecap(version=2, channel_id=self.room.id), user="alice")
        await self.hide()
        message = next(m for m in await self.room_feed("mod") if m.id == published.published_message_id)
        self.assertEqual(message.text, meeting_privacy.HIDDEN_RECAP_TEXT)
        self.assertTrue(message.recap.hidden)
        async with self.Session() as db:
            self.assertEqual((await db.scalars(select(StarMessageRevision).where(
                StarMessageRevision.message_id == published.published_message_id))).all(), [])
        await self.hide(False)
        message = next(m for m in await self.room_feed("mod") if m.id == published.published_message_id)
        self.assertIn("Продаём завод", message.text)

    async def test_hidden_meeting_publishes_only_a_placeholder_into_a_satellite(self):
        await self.hide()
        await self.call(recaps.save_recap, *self.args, self.body, user="alice")
        published = await self.call(recaps.publish_recap, *self.args,
                                    recaps.PublishRecap(version=1, channel_id=self.satellite.id), user="alice")
        feed = await self.call(stars.list_messages, self.star.id, self.satellite.id, user="mod", limit=30, before_id=None)
        message = next(m for m in feed if m.id == published.published_message_id)
        self.assertEqual(message.text, meeting_privacy.HIDDEN_RECAP_TEXT)
        self.assertNotIn("завод", message.text)

    async def test_room_recap_without_recording_can_be_hidden_for_booking_people(self):
        now = datetime.now(timezone.utc)
        async with self.Session() as db:
            booking = StarBooking(star_id=self.star.id, channel_id=self.room.id, created_by=self.users["alice"].id,
                                  title="Секретная планёрка", starts_at=now - timedelta(hours=2),
                                  ends_at=now - timedelta(hours=1), attendees=[self.users["bob"].id])
            db.add(booking)
            await db.commit()
        args, opts = (self.star.id, booking.id), {"room_id": self.room.id}
        await self.call(recaps.save_recap, *args, self.body.model_copy(update={"hidden": True}), user="alice", **opts)
        for user in ("alice", "bob", "owner"):
            self.assertTrue((await self.call(recaps.get_recap, *args, user=user, **opts)).hidden)
        await self.expect_error(404, recaps.get_recap, *args, user="mod", **opts)
        page = await self.call(recaps.list_room_recaps, self.star.id, self.room.id, user="mod")
        self.assertEqual([(i.title, i.locked) for i in page.items], [(meeting_privacy.HIDDEN_RECAP_TEXT, True)])
        page = await self.call(recaps.list_room_recaps, self.star.id, self.room.id, user="bob")
        self.assertEqual([(i.title, i.locked) for i in page.items], [("Итоги совета", False)])
        await self.call(recaps.save_recap, *args, self.body.model_copy(update={"version": 1, "hidden": False}),
                        user="alice", **opts)
        async with self.Session() as db:
            self.assertFalse((await db.get(RoomMeetingRecap, (self.room.id, booking.id))).hidden)
        await self.call(recaps.get_recap, *args, user="mod", **opts)
