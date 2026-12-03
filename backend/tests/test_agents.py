"""ИИ-агенты: код из промпта → ключ → действия от имени человека в выбранных Звёздах и с выбранными правами."""

from datetime import datetime, timedelta, timezone
from unittest import mock

import httpx
from sqlalchemy import select, update

from app.core import agents, livekit
from app.core.database import get_db
from app.core.security import create_access_token
from app.main import app
from app.models.agent import AgentCode
from app.models.auth_event import AuthEvent
from app.models.inbox import InboxNotification
from app.models.star import StarAudit, StarMessage
from app.models.user import User
from tests.stars_base import StarsTestBase
from tests.voice_fakes import FakeRoomService, configure_livekit


class AgentsTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        agents.reset_for_tests()
        configure_livekit(self)
        patcher = mock.patch.object(livekit, "room_service", FakeRoomService())
        patcher.start()
        self.addCleanup(patcher.stop)
        self.star = await self.star_with_roles("work")
        self.other = await self.make_star("work", name="Другая")
        self.sat = next(c for c in self.star.channels if c.kind == "satellite")
        self.room = next(c for c in self.star.channels if c.kind == "planet" and c.room_kind == "meeting")

        async def database():
            async with self.Session() as db:
                yield db
        app.dependency_overrides[get_db] = database
        self.addCleanup(app.dependency_overrides.clear)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="https://quazar-msg.ru")
        self.addAsyncCleanup(self.client.aclose)
        self.alice = {"Authorization": f"Bearer {create_access_token(self.users['alice'].id)}"}

    async def connect(self, scopes=("rooms", "bookings", "read", "tasks", "recaps"), stars=None, name="Claude"):
        r = await self.client.post("/agents/codes", headers=self.alice,
                                   json={"star_ids": stars or [self.star.id], "scopes": list(scopes)})
        self.assertEqual(r.status_code, 201, r.text)
        code = r.json()["code"]
        self.assertRegex(code, r"^QZA-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$")
        r = await self.client.post("/agent/v1/exchange", json={"code": code.lower().replace("-", " "), "name": name})
        self.assertEqual(r.status_code, 200, r.text)
        return code, {"Authorization": f"Bearer {r.json()['key']}"}

    async def test_code_is_single_use_and_the_key_describes_itself(self):
        code, key = await self.connect()
        again = await self.client.post("/agent/v1/exchange", json={"code": code})
        self.assertEqual(again.status_code, 401)
        me = (await self.client.get("/agent/v1/me", headers=key)).json()
        self.assertEqual(me["agent_name"], "Claude")
        self.assertEqual(me["stars"], [{"id": self.star.id, "name": self.star.name}])
        self.assertEqual(me["base_url"], "https://quazar-msg.ru/api/agent/v1")
        self.assertTrue(any("bookings" in a for a in me["actions"]))
        self.assertFalse(any("guest-links" in a for a in me["actions"]))  # «звать» не дали
        # Подключение видно человеку: «Активность» и журнал входов.
        async with self.Session() as db:
            note = (await db.execute(select(InboxNotification).where(InboxNotification.user_id == self.users["alice"].id))).scalar_one()
            self.assertEqual((note.kind, note.title), ("agent_connected", "Подключён ИИ-агент «Claude»"))
            event = (await db.execute(select(AuthEvent).where(AuthEvent.event == "agent"))).scalar_one()
            self.assertEqual(event.reason, "connected")

    async def test_expired_code_and_brute_force(self):
        r = await self.client.post("/agents/codes", headers=self.alice, json={"star_ids": [self.star.id]})
        async with self.Session() as db:
            await db.execute(update(AgentCode).values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1)))
            await db.commit()
        self.assertEqual((await self.client.post("/agent/v1/exchange", json={"code": r.json()["code"]})).status_code, 401)
        for _ in range(agents.EXCHANGE_TRIES):
            await self.client.post("/agent/v1/exchange", json={"code": "QZA-0000-0000-0000-0000"})
        fresh = (await self.client.post("/agents/codes", headers=self.alice, json={"star_ids": [self.star.id]})).json()["code"]
        self.assertEqual((await self.client.post("/agent/v1/exchange", json={"code": fresh})).status_code, 429)

    async def test_only_my_work_stars(self):
        # Alice не участник «Другой» — такую Звезду агенту не выдать.
        r = await self.client.post("/agents/codes", headers=self.alice, json={"star_ids": [self.other.id]})
        self.assertEqual(r.status_code, 422)

    async def test_actions_respect_scopes_stars_and_are_labelled(self):
        _, key = await self.connect()
        view = (await self.client.get(f"/agent/v1/stars/{self.star.id}", headers=key)).json()
        self.assertIn("Переговорная", [room["name"] for room in view["rooms"]])
        self.assertIn(self.users["bob"].id, [m["id"] for m in view["members"]])
        self.assertNotIn("phone", str(view))
        # Чужая Звезда и непредоставленные права — 403.
        self.assertEqual((await self.client.get(f"/agent/v1/stars/{self.other.id}", headers=key)).status_code, 403)
        denied = await self.client.post(f"/agent/v1/stars/{self.star.id}/channels/{self.sat.id}/messages", headers=key,
                                        json={"text": "привет"})
        self.assertEqual(denied.status_code, 403)
        self.assertIn("Писать в Спутники", denied.json()["detail"])

        start = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(days=1)
        booking = await self.client.post(f"/agent/v1/stars/{self.star.id}/rooms/{self.room.id}/bookings", headers=key, json={
            "title": "Планёрка", "starts_at": start.isoformat(), "ends_at": (start + timedelta(hours=1)).isoformat(),
            "attendees": [self.users["bob"].id]})
        self.assertEqual(booking.status_code, 201, booking.text)
        self.assertTrue(booking.json()["record"])  # «Записывать встречу» — по умолчанию, как в приложении
        quiet = await self.client.post(f"/agent/v1/stars/{self.star.id}/rooms/{self.room.id}/bookings", headers=key, json={
            "title": "Без записи", "starts_at": (start + timedelta(hours=2)).isoformat(),
            "ends_at": (start + timedelta(hours=3)).isoformat(), "record": False})
        self.assertFalse(quiet.json()["record"])
        task = await self.client.post(f"/agent/v1/stars/{self.star.id}/tasks", headers=key,
                                      json={"title": "Подготовить отчёт", "assignee_id": self.users["bob"].id})
        self.assertEqual(task.status_code, 201, task.text)
        done = await self.client.patch(f"/agent/v1/stars/{self.star.id}/tasks/{task.json()['id']}", headers=key,
                                       json={"status": "done"})
        self.assertEqual((done.status_code, done.json()["status"]), (200, "done"))
        async with self.Session() as db:
            audit = (await db.execute(select(StarAudit).where(StarAudit.action == "agent_action"))).scalars().all()
        self.assertEqual({a.details["what"] for a in audit}, {"booking", "task", "task_updated"})
        self.assertTrue(all(a.details["agent"] == "Claude" and a.actor_id == self.users["alice"].id for a in audit))

    async def test_posting_is_signed_and_reading_works(self):
        _, key = await self.connect(scopes=("rooms", "read", "post"))
        r = await self.client.post(f"/agent/v1/stars/{self.star.id}/channels/{self.sat.id}/messages", headers=key,
                                   json={"text": "Итоги: релиз в пятницу"})
        self.assertEqual(r.status_code, 201, r.text)
        async with self.Session() as db:
            msg = await db.get(StarMessage, r.json()["id"])
        self.assertEqual((msg.sender_id, msg.agent_name), (self.users["alice"].id, "Claude"))
        feed = (await self.client.get(f"/agent/v1/stars/{self.star.id}/channels/{self.sat.id}/messages", headers=key)).json()
        self.assertEqual(feed[-1]["text"], "Итоги: релиз в пятницу")
        # Сообщения человека из приложения — без подписи.
        own = await self.client.post(f"/stars/{self.star.id}/channels/{self.sat.id}/messages", headers=self.alice, json={"text": "сам"})
        self.assertIsNone(own.json()["agent_name"])

    async def test_revoke_and_logout_everywhere_switch_the_agent_off(self):
        _, key = await self.connect()
        grants = (await self.client.get("/agents", headers=self.alice)).json()
        self.assertEqual([g["name"] for g in grants], ["Claude"])
        await self.client.delete(f"/agents/{grants[0]['id']}", headers=self.alice)
        self.assertEqual((await self.client.get("/agent/v1/me", headers=key)).status_code, 401)
        self.assertEqual((await self.client.get("/agents", headers=self.alice)).json(), [])

        _, key = await self.connect()
        async with self.Session() as db:
            await db.execute(update(User).where(User.id == self.users["alice"].id)
                             .values(sessions_revoked_at=datetime.now(timezone.utc) + timedelta(seconds=1)))
            await db.commit()
        self.assertEqual((await self.client.get("/agent/v1/me", headers=key)).status_code, 401)
        # Кривые ключи — тоже 401, без подробностей.
        for bad in ("", "Bearer qza.x", "Bearer qza.nope.secret", "Bearer qzb.1.2"):
            self.assertEqual((await self.client.get("/agent/v1/me", headers={"Authorization": bad})).status_code, 401)
