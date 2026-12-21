"""Доверенные номера: добавление (код от бота или звонок с номера) и вход через доверенный номер.
Нужна PostgreSQL (см. stars_base)."""

import re
from datetime import timedelta
from unittest import mock

import httpx
from sqlalchemy import select, update

from app.core import device_sessions as sessions, phone_verification as verification, zvonok
from app.core.config import settings
from app.core.database import get_db
from app.core.security import create_access_token, token_claims
from app.main import app
from app.models.device import DeviceSession
from app.models.chat import ChatMember
from app.models.message import Message
from app.models.trusted_phone import TrustedPhone
from app.models.user import User
from tests.stars_base import StarsTestBase

AGENT = "Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537"
STRANGER = "+79160001122"
DESTINATION = "+79863067372"


class TrustedPhonesTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.alice, self.bob = self.users["alice"], self.users["bob"]
        self.token = create_access_token(self.alice.id)
        async with self.Session() as db:
            await sessions.ensure(db, self.token, self.alice, AGENT)
            # Боб где-то вошёл — код от бота ему виден.
            await sessions.ensure(db, create_access_token(self.bob.id), self.bob, "Chrome/1 Android")
        patcher = mock.patch.multiple(settings, ZVONOK_API_KEY="test-secret", ZVONOK_CAMPAIGN_ID="1280695808", ZVONOK_DAILY_LIMIT=500)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.calls = []

        async def create(phone):
            self.calls.append(phone)
            return zvonok.Confirmation(str(len(self.calls)), DESTINATION, verification.now())
        self.result = mock.AsyncMock(return_value="pending")
        for name, value in (("create", mock.AsyncMock(side_effect=create)), ("result", self.result)):
            patcher = mock.patch.object(zvonok, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = mock.patch.object(verification, "POLL_SECONDS", 0)
        patcher.start()
        self.addCleanup(patcher.stop)

        async def database():
            async with self.Session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        self.addCleanup(app.dependency_overrides.clear)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="https://quazar-msg.ru",
                                        headers={"user-agent": AGENT})
        self.addAsyncCleanup(self.client.aclose)

    def auth(self):
        return {"authorization": f"Bearer {self.token}"}

    async def post(self, path, body, auth=True):
        return await self.client.post(path, json=body, headers=self.auth() if auth else None)

    async def messages_to(self, user):
        """Сообщения бота в чатах человека, по порядку."""
        async with self.Session() as db:
            mine = select(ChatMember.chat_id).where(ChatMember.user_id == user.id)
            rows = (await db.execute(select(Message.payload).where(Message.sender_id != user.id, Message.chat_id.in_(mine))
                                     .order_by(Message.created_at))).scalars().all()
        return list(rows)

    async def last_code(self, user):
        found = re.search(r"\*\*(\d{6})\*\*", (await self.messages_to(user))[-1])
        self.assertIsNotNone(found)
        return found.group(1)

    async def age_trusted(self):
        """Пропустить «карантин» новых доверенных номеров."""
        async with self.Session() as db:
            await db.execute(update(TrustedPhone).values(created_at=TrustedPhone.created_at - timedelta(hours=25)))
            await db.commit()

    async def add_bob(self, *, aged=True):
        start = await self.post("/users/me/trusted-phones/start", {"phone": self.bob.phone, "method": "bot"})
        self.assertEqual(start.status_code, 200, start.text)
        token = start.json()["token"]
        checked = await self.post("/users/me/trusted-phones/check", {"token": token, "code": await self.last_code(self.bob)})
        self.assertEqual(checked.status_code, 200, checked.text)
        if aged:
            await self.age_trusted()
        return checked.json()

    async def test_number_in_quazar_is_confirmed_by_a_code_sent_to_its_owner(self):
        options = await self.post("/users/me/trusted-phones/options", {"phone": self.bob.phone})
        self.assertEqual(options.json()["methods"], ["bot", "call"])
        start = await self.post("/users/me/trusted-phones/start", {"phone": self.bob.phone})
        self.assertEqual(start.json()["method"], "bot")
        self.assertEqual(start.headers["cache-control"], "no-store")
        token = start.json()["token"]
        text = (await self.messages_to(self.bob))[-1]
        self.assertIn("Кто просит: @alice", text)
        for line in ("Код: **", "Когда: запрос в", "Зачем:", "Кому передать: только @alice"):
            self.assertIn(line, text)
        code = await self.last_code(self.bob)
        wrong = await self.post("/users/me/trusted-phones/check", {"token": token, "code": f"{(int(code) + 1) % 10 ** 6:06d}"})
        self.assertEqual(wrong.status_code, 400)
        self.assertIn("Осталось попыток: 2", wrong.json()["detail"])
        self.assertEqual((await self.post("/users/me/trusted-phones/check", {"token": token})).json()["state"], "pending")
        done = await self.post("/users/me/trusted-phones/check", {"token": token, "code": code})
        self.assertEqual(done.json()["state"], "verified")
        self.assertEqual(done.json()["trusted_phone"]["phone"], self.bob.phone)
        self.assertEqual(done.json()["trusted_phone"]["method"], "bot")
        # Код у Боба заменён отметкой, Алиса получила уведомление.
        self.assertNotIn(code, (await self.messages_to(self.bob))[-1])
        self.assertIn("Добавлен доверенный номер", (await self.messages_to(self.alice))[-1])
        again = await self.post("/users/me/trusted-phones/check", {"token": token, "code": code})
        self.assertEqual(again.json()["state"], "expired")
        listed = (await self.client.get("/users/me/trusted-phones", headers=self.auth())).json()
        self.assertEqual([row["phone"] for row in listed], [self.bob.phone])
        # Связь односторонняя: у Боба доверенных номеров нет.
        async with self.Session() as db:
            self.assertEqual((await db.execute(select(TrustedPhone).where(TrustedPhone.user_id == self.bob.id))).all(), [])

    async def test_number_outside_quazar_is_confirmed_by_a_call_from_that_number(self):
        options = await self.post("/users/me/trusted-phones/options", {"phone": STRANGER})
        self.assertEqual(options.json()["methods"], ["call"])
        refused = await self.post("/users/me/trusted-phones/start", {"phone": STRANGER, "method": "bot"})
        self.assertEqual(refused.status_code, 400)
        start = await self.post("/users/me/trusted-phones/start", {"phone": STRANGER})
        self.assertEqual(start.status_code, 200, start.text)
        self.assertEqual(start.json()["method"], "call")
        self.assertEqual(start.json()["call_phone"], DESTINATION)
        # Проверка ждёт звонка именно с доверенного номера, а не с номера аккаунта.
        self.assertEqual(self.calls, [STRANGER])
        token = start.json()["token"]
        self.assertEqual((await self.post("/users/me/trusted-phones/check", {"token": token})).json()["state"], "pending")
        self.result.return_value = "verified"
        done = await self.post("/users/me/trusted-phones/check", {"token": token})
        self.assertEqual(done.json()["state"], "verified")
        self.assertEqual(done.json()["trusted_phone"]["method"], "call")
        # Чужой аккаунт той же попыткой не воспользуется.
        self.assertEqual((await self.post("/users/me/trusted-phones/check", {"token": token})).json()["state"], "expired")

    async def test_own_number_duplicates_and_old_sessions_are_refused(self):
        own = await self.post("/users/me/trusted-phones/options", {"phone": self.alice.phone})
        self.assertEqual(own.status_code, 400)
        await self.add_bob()
        duplicate = await self.post("/users/me/trusted-phones/options", {"phone": self.bob.phone})
        self.assertEqual(duplicate.status_code, 409)
        async with self.Session() as db:
            await db.execute(update(DeviceSession).values(created_at=DeviceSession.created_at - timedelta(hours=2)))
            await db.execute(update(User).where(User.id == self.alice.id).values(phone_verified_at=sessions.now()))
            await db.commit()
        stale = await self.post("/users/me/trusted-phones/start", {"phone": STRANGER})
        self.assertEqual(stale.status_code, 403, stale.text)
        self.assertEqual(self.calls, [])

    async def test_sign_in_through_a_trusted_number_in_quazar(self):
        trusted = (await self.add_bob())["trusted_phone"]
        body = {"phone": self.alice.phone, "trusted_phone": self.bob.phone}
        options = await self.post("/auth/trusted-login/options", body, auth=False)
        self.assertEqual(options.json()["methods"], ["bot", "call"])
        start = await self.post("/auth/trusted-login/start", body, auth=False)
        self.assertEqual(start.status_code, 200, start.text)
        text = (await self.messages_to(self.bob))[-1]
        self.assertIn("Восстановление доступа через ваш номер", text)
        self.assertIn("Кому передать: только самому владельцу", text)
        self.assertIn("Chrome · Windows", text)
        code = await self.last_code(self.bob)
        done = await self.post("/auth/trusted-login/check", {"token": start.json()["token"], "code": code}, auth=False)
        self.assertEqual(done.status_code, 200, done.text)
        claims = token_claims(done.json()["access_token"])
        self.assertEqual(claims["sub"], self.alice.id)
        self.assertIn("через доверенный номер", (await self.messages_to(self.alice))[-1])
        async with self.Session() as db:
            row = await db.get(TrustedPhone, trusted["id"])
            self.assertIsNotNone(row.last_used_at)
        again = await self.post("/auth/trusted-login/check", {"token": start.json()["token"], "code": code}, auth=False)
        self.assertIsNone(again.json()["access_token"])

    async def test_sign_in_by_call_and_untrusted_pairs(self):
        await self.add_bob()
        # Боб доверенный для Алисы, но не наоборот.
        reverse = await self.post("/auth/trusted-login/options", {"phone": self.bob.phone, "trusted_phone": self.alice.phone}, auth=False)
        self.assertEqual(reverse.status_code, 400)
        start = await self.post("/auth/trusted-login/start",
                                {"phone": self.alice.phone, "trusted_phone": self.bob.phone, "method": "call"}, auth=False)
        self.assertEqual(start.json()["method"], "call")
        self.assertEqual(self.calls, [self.bob.phone])
        self.result.return_value = "verified"
        done = await self.post("/auth/trusted-login/check", {"token": start.json()["token"]}, auth=False)
        self.assertEqual(token_claims(done.json()["access_token"])["sub"], self.alice.id)

    async def test_removed_number_no_longer_signs_in(self):
        trusted = (await self.add_bob())["trusted_phone"]
        bob_token = create_access_token(self.bob.id)
        foreign = await self.client.delete(f"/users/me/trusted-phones/{trusted['id']}", headers={"authorization": f"Bearer {bob_token}"})
        self.assertEqual(foreign.status_code, 404)
        start = await self.post("/auth/trusted-login/start", {"phone": self.alice.phone, "trusted_phone": self.bob.phone}, auth=False)
        code = await self.last_code(self.bob)
        removed = await self.client.delete(f"/users/me/trusted-phones/{trusted['id']}", headers=self.auth())
        self.assertEqual(removed.status_code, 204)
        done = await self.post("/auth/trusted-login/check", {"token": start.json()["token"], "code": code}, auth=False)
        self.assertEqual(done.status_code, 403)

    async def test_new_number_waits_a_day_before_it_signs_in(self):
        added = (await self.add_bob(aged=False))["trusted_phone"]
        self.assertIn("через 24 часа", (await self.messages_to(self.alice))[-1])
        body = {"phone": self.alice.phone, "trusted_phone": self.bob.phone}
        early = await self.post("/auth/trusted-login/options", body, auth=False)
        self.assertEqual(early.status_code, 403)
        self.assertIn("начнёт работать", early.json()["detail"])
        self.assertEqual((await self.post("/auth/trusted-login/start", body, auth=False)).status_code, 403)
        listed = (await self.client.get("/users/me/trusted-phones", headers=self.auth())).json()
        self.assertGreater(listed[0]["active_from"], added["created_at"])
        await self.age_trusted()
        self.assertEqual((await self.post("/auth/trusted-login/options", body, auth=False)).status_code, 200)
