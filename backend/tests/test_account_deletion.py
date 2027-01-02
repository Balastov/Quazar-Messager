"""Удаление своего аккаунта: подтверждение, наследники Звёзд, что остаётся у собеседников. Нужна PostgreSQL."""
import secrets
from datetime import datetime, timedelta, timezone

import httpx
from sqlalchemy import func, select, update

from app.core import device_sessions as sessions
from app.core.database import get_db
from app.core.phone_verification import digest
from app.core.security import create_access_token
from app.main import app
from app.models.chat import Chat, ChatMember
from app.models.device import DeviceSession
from app.models.message import Message
from app.models.phone_verification import PhoneVerification
from app.models.star import Star, StarMember
from app.models.user import User
from tests.stars_base import StarsTestBase

URL = "/users/me/deletion"


class AccountDeletionTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()

        async def database():
            async with self.Session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        self.addCleanup(app.dependency_overrides.clear)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        async with self.Session() as db:
            await db.execute(update(User).values(phone_verified_at=datetime.now(timezone.utc)))
            await db.commit()
        self.headers = await self.sign_in("owner")

    async def sign_in(self, who):
        token = create_access_token(self.users[who].id)
        async with self.Session() as db:
            await sessions.ensure(db, token, self.users[who], "iPhone")
        return {"Authorization": f"Bearer {token}"}

    async def proof(self, who="owner"):
        token, at = secrets.token_urlsafe(32), datetime.now(timezone.utc)
        async with self.Session() as db:
            db.add(PhoneVerification(token_hash=digest(token), phone=self.users[who].phone, user_id=self.users[who].id, purpose="reauth",
                                     ip_hash="test", campaign_id="test", state="verified", created_at=at, verified_at=at,
                                     expires_at=at + timedelta(minutes=5)))
            await db.commit()
        return {"phone_proof": token}

    async def chat(self, kind, *members):
        async with self.Session() as db:
            chat = Chat(type=kind, name="Группа" if kind == "group" else None)
            db.add(chat)
            await db.flush()
            for n, who in enumerate(members):
                db.add(ChatMember(chat_id=chat.id, user_id=self.users[who].id, role="member" if n or kind != "group" else "owner"))
            db.add(Message(chat_id=chat.id, sender_id=self.users[members[0]].id, payload="x"))
            await db.commit()
            return chat.id

    async def delete(self):
        return await self.client.post(URL, headers=self.headers, json=await self.proof())

    async def test_needs_a_fresh_proof(self):
        for body in ({}, {"phone_proof": "чужой"}, {"password": "x"}, await self.proof("alice")):
            self.assertIn((await self.client.post(URL, headers=self.headers, json=body)).status_code, (400, 403))
        async with self.Session() as db:
            self.assertIsNotNone(await db.get(User, self.users["owner"].id))

    async def test_account_is_gone_and_its_login_stops_working(self):
        response = await self.delete()
        self.assertEqual(response.status_code, 204, response.text)
        self.assertEqual((await self.client.get("/users/me", headers=self.headers)).status_code, 401)
        async with self.Session() as db:
            self.assertIsNone(await db.get(User, self.users["owner"].id))
            self.assertEqual(await db.scalar(select(func.count()).select_from(DeviceSession).where(DeviceSession.user_id == self.users["owner"].id)), 0)
            # Имя и номер снова свободны.
            db.add(User(username="owner", phone=self.users["owner"].phone))
            await db.commit()

    async def test_without_a_verified_phone_a_fresh_login_is_enough(self):
        async def change(**values):
            async with self.Session() as db:
                await db.execute(update(User).where(User.id == self.users["owner"].id).values(phone_verified_at=None, password_hash=None))
                if values:
                    await db.execute(update(DeviceSession).values(**values))
                await db.commit()
        await change(created_at=datetime.now(timezone.utc) - timedelta(hours=1))
        self.assertEqual((await self.client.post(URL, headers=self.headers, json={})).status_code, 403)
        await change(created_at=datetime.now(timezone.utc))
        self.assertEqual((await self.client.post(URL, headers=self.headers, json={})).status_code, 204)

    async def test_stars_pass_to_the_eldest_or_disappear(self):
        shared = await self.star_with_roles()
        lonely = await self.make_star(name="Одинокая")
        plan = (await self.client.get(URL, headers=self.headers)).json()["stars"]
        self.assertEqual([(s["name"], s["heir"]) for s in plan], [("Звезда", "admin"), ("Одинокая", None)])
        self.events.clear()
        response = await self.delete()
        self.assertEqual(response.status_code, 204, response.text)
        async with self.Session() as db:
            self.assertEqual((await db.get(Star, shared.id)).owner_id, self.users["admin"].id)
            self.assertIsNone(await db.get(Star, lonely.id))
            roles = dict((await db.execute(select(StarMember.user_id, StarMember.role).where(StarMember.star_id == shared.id))).all())
        self.assertEqual(roles[self.users["admin"].id], "owner")
        self.assertNotIn(self.users["owner"].id, roles)
        seen = [e["type"] for uid, e in self.events if uid == self.users["bob"].id]
        self.assertEqual(seen, ["star_member_removed", "star_member_upsert", "star_updated"])

    async def test_others_keep_their_chats(self):
        direct, group = await self.chat("direct", "owner", "alice"), await self.chat("group", "owner", "alice", "bob")
        saved, empty = await self.chat("saved", "owner"), await self.chat("group", "owner")
        response = await self.delete()
        self.assertEqual(response.status_code, 204, response.text)
        async with self.Session() as db:
            self.assertEqual(set((await db.execute(select(Chat.id))).scalars()), {direct, group})
            self.assertEqual(list((await db.execute(select(Message.sender_id))).scalars()), [None, None])
            owners = (await db.execute(select(ChatMember.user_id).where(ChatMember.chat_id == group, ChatMember.role == "owner"))).scalars().all()
            self.assertEqual(len(owners), 1)
        # Списки собеседника с пустым местом открываются.
        alice = await self.sign_in("alice")
        response = await self.client.get("/chats", headers=alice)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual({c["id"] for c in response.json()}, {direct, group})
        self.assertNotIn(saved, response.text)
        self.assertNotIn(empty, response.text)

    async def test_superuser_and_official_stay(self):
        for field in ("is_superuser", "is_official"):
            async with self.Session() as db:
                await db.execute(update(User).where(User.id == self.users["owner"].id).values(is_superuser=False, is_official=False))
                await db.execute(update(User).where(User.id == self.users["owner"].id).values(**{field: True}))
                await db.commit()
            self.assertEqual((await self.client.get(URL, headers=self.headers)).status_code, 403)
            self.assertEqual((await self.delete()).status_code, 403)
