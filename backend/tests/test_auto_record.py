"""Автозапись по брони «Записывать встречу» (app/core/auto_record.py). Нужна PostgreSQL."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app.core import auto_record, recordings, voice
from app.models.recording import RoomRecording
from app.models.star import StarBooking, StarMessage
from tests import test_recordings


def _now():
    return datetime.now(timezone.utc)


class AutoRecordTest(test_recordings.RecordingsTest):
    """Заготовки RecordingsTest (комната, вход, запись); его собственные тесты здесь не повторяем."""

    async def asyncSetUp(self):
        await super().asyncSetUp()
        auto_record.reset_for_tests()
        self.addCleanup(auto_record.reset_for_tests)

    async def booking(self, record=True, starts=-5, ends=30, title="Планёрка"):
        async with self.Session() as db:
            b = StarBooking(star_id=self.star.id, channel_id=self.room.id, title=title, created_by=self.uid("alice"),
                            attendees=[], starts_at=_now() + timedelta(minutes=starts),
                            ends_at=_now() + timedelta(minutes=ends), record=record)
            db.add(b)
            await db.commit()
            return b.id

    async def tick(self, now=None):
        async with self.Session() as db:
            return await auto_record.tick(db, now)

    def asked(self):
        return [(uid, e) for uid, e in self.events if e.get("type") == "star_auto_record"]

    async def start_auto(self, user, booking_id):
        return await self.client.post(f"/stars/{self.star.id}/planets/{self.room.id}/recording", headers=self.bearer(user),
                                      json={"label": "21.11 14:00", "booking_id": booking_id})

    async def booking_row(self, booking_id):
        async with self.Session() as db:
            return await db.get(StarBooking, booking_id)

    async def active(self):
        async with self.Session() as db:
            return await recordings.active(db, self.room.id)

    async def test_host_is_asked_first_then_the_next_person(self):
        booking_id = await self.booking()
        self.assertEqual(await self.tick(), 0)  # в комнате никого — просить некого
        await self.enter("alice")
        await self.enter("bob")
        self.assertEqual(voice.host(self.room.id), self.uid("alice"))
        await self.tick()
        self.assertEqual([uid for uid, _ in self.asked()], [self.uid("alice")])
        event = self.asked()[0][1]
        self.assertEqual((event["booking_id"], event["channel_id"], event["title"]), (booking_id, self.room.id, "Планёрка"))
        await self.tick()  # ждём ответа главного
        self.assertEqual(len(self.asked()), 1)
        # Приложение главного не включило запись (старое) — через 15 секунд просим следующего.
        await self.tick(_now() + timedelta(seconds=16))
        self.assertEqual([uid for uid, _ in self.asked()], [self.uid("alice"), self.uid("bob")])

    async def test_any_member_inside_starts_it_for_the_booking_but_not_otherwise(self):
        booking_id = await self.booking()
        await self.enter("bob")
        await self.enter("alice")  # просто участник, не главный
        self.assertEqual((await self.start("alice")).status_code, 403)  # вручную нельзя
        r = await self.start_auto("alice", booking_id)
        self.assertEqual(r.status_code, 201, r.text)
        rec = await self.active()
        self.assertEqual(rec.booking_id, booking_id)
        self.events.clear()
        await self.tick()
        self.assertEqual(self.asked(), [])  # запись идёт — никого не просим

    async def test_no_auto_start_without_record_after_the_end_or_for_another_booking(self):
        off = await self.booking(record=False)
        await self.enter("alice")
        await self.tick()
        self.assertEqual(self.asked(), [])
        self.assertEqual((await self.start_auto("alice", off)).status_code, 409)
        past = await self.booking(starts=-60, ends=-30, title="Вчера")
        self.assertEqual((await self.start_auto("alice", past)).status_code, 409)

    async def test_stop_button_disables_it_but_leaving_hands_over(self):
        booking_id = await self.booking()
        await self.enter("alice")
        await self.enter("bob")
        first = (await self.start_auto("alice", booking_id)).json()["id"]
        await self.chunk(first, "audio", 0, b"part-one", user="alice")
        # Алиса выходит: её приложение останавливает запись с leaving — следующую включит другой.
        r = await self.client.post(f"/stars/{self.star.id}/recordings/{first}/stop?leaving=true",
                                   headers=self.bearer("alice"))
        self.assertEqual(r.status_code, 204, r.text)
        await self.leave("alice")
        self.assertFalse((await self.booking_row(booking_id)).record_stopped)
        self.events.clear()
        await self.tick()
        self.assertEqual([uid for uid, _ in self.asked()], [self.uid("bob")])
        second = (await self.start_auto("bob", booking_id)).json()["id"]
        await self.chunk(second, "audio", 0, b"part-two", user="bob")
        # Боб нажал «Остановить» — до конца брони запись сама не включится.
        self.assertEqual((await self.stop(second, user="bob")).status_code, 204)
        self.assertTrue((await self.booking_row(booking_id)).record_stopped)
        self.events.clear()
        await self.tick(_now() + timedelta(minutes=2))
        self.assertEqual(self.asked(), [])
        self.assertEqual((await self.start_auto("bob", booking_id)).status_code, 409)
        # В чате — две части с темой встречи.
        async with self.Session() as db:
            texts = (await db.execute(select(StarMessage.text).where(StarMessage.channel_id == self.room.id,
                                                                     StarMessage.kind == "recording")
                                      .order_by(StarMessage.created_at))).scalars().all()
        self.assertEqual(texts, ["Запись встречи «Планёрка»", "Запись встречи «Планёрка» (часть 2)"])

    async def test_overtime_stops_the_auto_recording(self):
        booking_id = await self.booking(starts=-20, ends=10)
        await self.enter("alice")
        rec_id = (await self.start_auto("alice", booking_id)).json()["id"]
        await self.tick(_now() + timedelta(minutes=39))  # 29 минут после конца брони — ещё пишем
        self.assertIsNotNone(await self.active())
        await self.tick(_now() + timedelta(minutes=41))
        async with self.Session() as db:
            self.assertNotEqual((await db.get(RoomRecording, rec_id)).status, "recording")

    async def test_guests_and_visitors_are_not_asked(self):
        await self.booking()
        self.assertEqual(auto_record.people(self.room.id), [])
        await self.enter("bob")
        self.assertEqual(auto_record.people(self.room.id), [self.uid("bob")])


for _name in [n for n in vars(test_recordings.RecordingsTest) if n.startswith("test_")]:
    setattr(AutoRecordTest, _name, None)
