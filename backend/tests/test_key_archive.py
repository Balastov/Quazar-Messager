"""Прежние ключи переписки, запечатанные на ключ аккаунта: сервер хранит, но не читает. Нужна PostgreSQL."""

import base64
from unittest import mock

import httpx
from sqlalchemy import select, update

from app.core import device_sessions as sessions
from app.core.database import get_db
from app.core.security import create_access_token
from app.main import app
from app.models.key_archive import KeyArchive
from app.models.user import User
from app.ws.hub import manager
from tests.stars_base import StarsTestBase

AGENT = "Mozilla/5.0 (Macintosh) AppleWebKit/605 Safari/605"
KEY = base64.b64encode(b"\x07" * 32).decode()
OTHER = base64.b64encode(b"\x08" * 32).decode()


class KeyArchiveTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.alice = self.users["alice"]
        self.token = create_access_token(self.alice.id)
        async with self.Session() as db:
            await sessions.ensure(db, self.token, self.alice, AGENT)
            await db.execute(update(User).where(User.id == self.alice.id).values(public_key=KEY))
            await db.commit()

        async def database():
            async with self.Session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        self.addCleanup(app.dependency_overrides.clear)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="https://quazar-msg.ru",
                                        headers={"user-agent": AGENT, "authorization": f"Bearer {self.token}"})
        self.addAsyncCleanup(self.client.aclose)
        self.sent = []

        async def send(user_id, event):
            self.sent.append((user_id, event))

        patcher = mock.patch.object(manager, "send_to_user", send)
        patcher.start()
        self.addCleanup(patcher.stop)

    async def test_stores_archive_for_the_current_key_and_tells_own_devices(self):
        response = await self.client.post("/users/me/key-archive", json={"for_key": KEY, "blob": "KAR1:abc"})
        self.assertEqual(response.status_code, 204, response.text)
        self.assertEqual(self.sent, [(self.alice.id, {"type": "key_archive"})])
        response = await self.client.get("/users/me/key-archive")
        self.assertEqual(response.json(), [{"for_key": KEY, "blob": "KAR1:abc"}])

    async def test_refuses_a_stale_key_or_another_format(self):
        response = await self.client.post("/users/me/key-archive", json={"for_key": OTHER, "blob": "KAR1:abc"})
        self.assertEqual(response.status_code, 409)
        response = await self.client.post("/users/me/key-archive", json={"for_key": KEY, "blob": "ENC_BACKUP:v1:x"})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.sent, [])

    async def test_keeps_only_the_latest_twenty_and_only_own(self):
        for i in range(23):
            response = await self.client.post("/users/me/key-archive", json={"for_key": KEY, "blob": f"KAR1:{i}"})
            self.assertEqual(response.status_code, 204)
        blobs = [row["blob"] for row in (await self.client.get("/users/me/key-archive")).json()]
        self.assertEqual(len(blobs), 20)
        self.assertEqual(blobs[0], "KAR1:22")
        self.assertNotIn("KAR1:0", blobs)
        async with self.Session() as db:
            self.assertEqual(len((await db.execute(select(KeyArchive))).scalars().all()), 20)
        bob = create_access_token(self.users["bob"].id)
        async with self.Session() as db:
            await sessions.ensure(db, bob, self.users["bob"], AGENT)
        response = await self.client.get("/users/me/key-archive", headers={"authorization": f"Bearer {bob}"})
        self.assertEqual(response.json(), [])
