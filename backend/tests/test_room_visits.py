"""История посещений комнат: вход и выход из вебхуков LiveKit, причины, потерянные выходы, доступ."""

from datetime import datetime, timedelta, timezone
from unittest import mock

from sqlalchemy import select, update

from app.api import admin as admin_api
from app.api import star_community
from app.api import voice as voice_api
from app.core import livekit, room_visits, voice
from app.models.room_visit import RoomVisit
from tests.stars_base import StarsTestBase
from tests.voice_fakes import FakeRoomService, configure_livekit


class RoomVisitsTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        configure_livekit(self)
        self.lk = FakeRoomService()
        patcher = mock.patch.object(livekit, "room_service", self.lk)
        patcher.start()
        self.addCleanup(patcher.stop)
        room_visits.reset_for_tests()
        self.star = await self.star_with_roles(kind="work")
        self.room = next(c for c in self.star.channels if c.kind == "planet")
        self.lk_room = voice.room_name(self.room.id)

    async def enter(self, user: str):
        await self.call(voice_api.join_planet, self.star.id, self.room.id, user=user)
        uid = self.users[user].id
        self.lk.rooms.setdefault(self.lk_room, set()).add(uid)
        await voice.handle_webhook(
            {"event": "participant_joined", "room": {"name": self.lk_room}, "participant": {"identity": uid}}
        )

    async def leave(self, user: str, event="participant_left", **participant):
        uid = self.users[user].id
        self.lk.rooms.get(self.lk_room, set()).discard(uid)
        await voice.handle_webhook(
            {"event": event, "room": {"name": self.lk_room}, "participant": {"identity": uid, **participant}}
        )

    async def visits(self, user: str | None = None) -> list[RoomVisit]:
        async with self.Session() as db:
            query = select(RoomVisit).order_by(RoomVisit.joined_at)
            if user:
                query = query.where(RoomVisit.user_id == self.users[user].id)
            return list((await db.execute(query)).scalars())

    async def test_enter_and_leave_with_reasons(self):
        await self.enter("alice")
        [visit] = await self.visits("alice")
        self.assertIsNone(visit.left_at)
        self.assertEqual(visit.channel_name, self.room.name)

        # Переподключение той же вкладкой — визит продолжается, человек остаётся в комнате.
        await self.enter("alice")
        await self.leave("alice", disconnectReason="DUPLICATE_IDENTITY")
        self.assertEqual(len(await self.visits("alice")), 1)
        self.assertIn(self.users["alice"].id, {p.user_id for p in voice.participants(self.room.id)})

        await self.leave("alice", disconnectReason="CLIENT_INITIATED")
        [visit] = await self.visits("alice")
        self.assertIsNotNone(visit.left_at)
        self.assertEqual((visit.end_reason, visit.end_detail), ("left", "CLIENT_INITIATED"))

        await self.enter("bob")
        await self.leave("bob", event="participant_connection_aborted")
        await self.enter("bob")
        await self.leave("bob", disconnect_reason=3)  # SERVER_SHUTDOWN числом
        await self.enter("bob")
        await self.leave("bob", disconnectReason="SIGNAL_CLOSE")
        self.assertEqual(
            [(v.end_reason, v.end_detail) for v in await self.visits("bob")],
            [("aborted", None), ("voice_restart", "SERVER_SHUTDOWN"), ("aborted", "SIGNAL_CLOSE")],
        )

    async def test_removed_by_moderator_and_room_deleted(self):
        await self.enter("alice")
        await self.call(voice_api.remove_participant, self.star.id, self.room.id, self.users["alice"].id, user="mod")
        # Следом LiveKit присылает выход с PARTICIPANT_REMOVED — причина не перетирается.
        await self.leave("alice", disconnectReason="PARTICIPANT_REMOVED")
        [visit] = await self.visits("alice")
        self.assertEqual(visit.end_reason, "removed")

        await self.enter("bob")
        await voice.close_planet(self.star.id, self.room.id)
        [visit] = await self.visits("bob")
        self.assertEqual(visit.end_reason, "room_closed")

    async def test_restart_closes_missed_departures_and_opens_missed_entries(self):
        await self.enter("alice")
        await self.enter("bob")
        # Бэкенд не работал: Алиса за это время вышла, а админ вошёл.
        self.lk.rooms[self.lk_room].discard(self.users["alice"].id)
        self.lk.rooms[self.lk_room].add(self.users["admin"].id)
        voice.reset()
        await voice.resync()
        self.assertTrue(voice.restored)
        self.assertEqual((await self.visits("alice"))[0].end_reason, "server_restart")
        self.assertIsNone((await self.visits("bob"))[0].left_at)
        self.assertEqual(len(await self.visits("bob")), 1)
        [admin_visit] = await self.visits("admin")
        self.assertIsNone(admin_visit.left_at)

    async def test_sweep_closes_lost_departures_after_grace(self):
        await self.enter("alice")
        voice.restored = True
        # Выход потерялся: в реестре Алисы нет, а визит открыт.
        voice._planets.clear_local()
        async with self.Session() as db:
            self.assertEqual(await room_visits.sweep(db), 0)  # только что вошла — ждём
            await db.execute(update(RoomVisit).values(joined_at=datetime.now(timezone.utc) - timedelta(minutes=5)))
            await db.commit()
            room_visits.reset_for_tests()
            self.assertEqual(await room_visits.sweep(db), 1)
        self.assertEqual((await self.visits("alice"))[0].end_reason, "lost")

    async def test_retention(self):
        await self.enter("alice")
        await self.leave("alice")
        async with self.Session() as db:
            await db.execute(update(RoomVisit).values(joined_at=datetime.now(timezone.utc) - timedelta(days=91)))
            await db.commit()
            await room_visits.sweep(db)
        self.assertEqual(await self.visits(), [])

    async def test_star_admins_see_visits_without_phones(self):
        await self.enter("alice")
        await self.leave("alice")
        await self.enter("bob")
        out = await self.call(star_community.list_room_visits, self.star.id, user="admin",
                              channel_id=None, user_id=None, before=None, limit=50)
        self.assertEqual([v.user.username for v in out], ["bob", "alice"])
        self.assertIsNone(out[0].left_at)
        self.assertEqual(out[1].end_label, "Вышел: кнопкой или закрыл окно")
        self.assertNotIn("+7", out[0].model_dump_json())
        only_alice = await self.call(star_community.list_room_visits, self.star.id, user="owner",
                                     channel_id=self.room.id, user_id=self.users["alice"].id, before=None, limit=50)
        self.assertEqual(len(only_alice), 1)
        # Модератору и участникам — нельзя.
        for who in ("mod", "alice"):
            await self.expect_error(403, star_community.list_room_visits, self.star.id, user=who,
                                    channel_id=None, user_id=None, before=None, limit=50)

    async def test_gaming_star_has_no_visit_screen_but_black_hole_sees_all(self):
        gaming = await self.make_star("gaming", name="Игры")
        await self.expect_error(404, star_community.list_room_visits, gaming.id, user="owner",
                                channel_id=None, user_id=None, before=None, limit=50)
        await self.enter("alice")
        async with self.Session() as db:
            out = await admin_api.user_room_visits(self.users["alice"].id, me=self.users["owner"], db=db, limit=200)
        self.assertEqual(len(out), 1)
        self.assertEqual((out[0].star_kind, out[0].channel_name), ("work", self.room.name))
