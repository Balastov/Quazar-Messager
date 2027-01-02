"""Своя линия уведомлений для телефонов без сервисов Google (app/core/live.py). На PostgreSQL."""

import asyncio
import json
from datetime import datetime, timedelta, timezone
from unittest import mock

import httpx
from fastapi import FastAPI
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import live as live_api
from app.api import push as push_api
from app.core import live, push
from app.core.config import settings
from app.core.database import get_db
from app.core.security import create_access_token
from app.models.push import FcmDevice, LivePush
from tests.stars_base import StarsTestBase

PHONE = "live:" + "a1" * 16
CALL = {"type": "incoming_call", "call_id": "c1", "chat_id": "ch", "caller_id": "u1", "caller_name": "Анна",
        "media": {"audio": True}, "ends_at_ms": 1700000000000, "decline_token": "secret"}
MESSAGE = {"type": "chat_message", "title": "Боб", "chat_id": "ch", "message_id": "m1", "sender_name": "Боб"}


async def yes():
    return True


class LiveTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        for patcher in (
            # Ключей Firebase нет: своя линия от них не зависит.
            mock.patch.multiple(settings, FIREBASE_SERVICE_ACCOUNT_FILE="", APNS_KEY_FILE="", VAPID_PUBLIC_KEY="", VAPID_PRIVATE_KEY=""),
            mock.patch.object(push, "AsyncSessionLocal", self.Session),
            mock.patch.object(live, "AsyncSessionLocal", self.Session),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.addCleanup(live._lines.clear)
        app = FastAPI()
        app.include_router(push_api.router)
        app.include_router(live_api.router)

        async def database():
            async with self.Session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    def bearer(self, who):
        return {"Authorization": f"Bearer {create_access_token(self.users[who].id)}"}

    async def register(self, who="bob"):
        response = await self.client.put("/push/fcm", headers=self.bearer(who), json={"token": PHONE, "app_version": "4.4.0"})
        self.assertEqual(response.status_code, 200)
        async with self.Session() as db:
            return await db.scalar(select(FcmDevice.id).where(FcmDevice.token == PHONE))

    def open(self, device_id, who="bob", session=None, allowed=yes):
        line = live.Line(self.users[who].id, session)
        live.connect(device_id, line)
        return line, live.stream(device_id, line, allowed)

    async def read(self, lines):
        while (row := await asyncio.wait_for(anext(lines), 5)) == b"\n":
            pass
        return json.loads(row)

    async def waiting(self):
        async with self.Session() as db:
            return await db.scalar(select(func.count()).select_from(LivePush))

    async def test_a_call_reaches_an_open_line_and_waits_until_the_phone_confirms(self):
        bob = self.users["bob"].id
        self.assertFalse(await push.user_has_push(bob))
        device = await self.register()
        self.assertTrue(await push.user_has_push(bob))
        _, lines = self.open(device)
        self.assertEqual(await anext(lines), b"\n")
        reading = asyncio.create_task(self.read(lines))
        await asyncio.sleep(0.05)
        self.assertEqual(await push.send_push_to_user(bob, CALL), 1)
        got = await reading
        self.assertEqual(got["data"], {"kind": "call", "callId": "c1", "chatId": "ch", "callerId": "u1", "callerName": "Анна", "video": "0",
                                       "endsAt": "1700000000000", "declineToken": "secret"})
        # Связь пропала, не успев подтвердить: на новой линии придёт снова.
        _, again = self.open(device)
        self.assertEqual((await self.read(again))["id"], got["id"])
        await self.client.post("/push/live/received", json={"address": PHONE, "ids": [got["id"]]})
        self.assertEqual(await self.waiting(), 0)

    async def test_a_phone_signing_out_meanwhile_does_not_break_sending(self):
        await self.register()
        leaving, flush = [], AsyncSession.flush

        async def slow_flush(db, *args):
            if not leaving:
                leaving.append(asyncio.create_task(self.client.post("/push/fcm/unregister", json={"token": PHONE})))
                await asyncio.sleep(0.3)
            await flush(db, *args)

        with mock.patch.object(AsyncSession, "flush", slow_flush):
            self.assertEqual(await live.send(self.users["bob"].id, CALL, sessions=self.Session), 1)
        self.assertEqual((await asyncio.wait_for(leaving[0], 5)).status_code, 200)
        self.assertEqual(await self.waiting(), 0)

    async def test_messages_wait_for_a_sleeping_phone_but_not_forever(self):
        device, bob = await self.register(), self.users["bob"].id
        await push.send_push_to_user(bob, MESSAGE)
        await push.send_push_to_user(bob, CALL)
        async with self.Session() as db:
            await db.execute(update(LivePush).where(LivePush.body.contains("c1")).values(expires_at=datetime.now(timezone.utc)))
            await db.commit()
        line, lines = self.open(device)
        # Звонок давно кончился, а сообщение ещё нужно.
        self.assertEqual((await self.read(lines))["data"]["messageId"], "m1")
        line.close()
        self.assertEqual([x async for x in lines], [])
        with mock.patch.object(live, "KEEP", 2):
            for _ in range(5):
                await push.send_push_to_user(bob, MESSAGE)
        self.assertEqual(await self.waiting(), 2)

    async def test_ready_notifications_carry_their_look(self):
        device = await self.register()
        answer = await self.client.post("/push/fcm/test", headers=self.bearer("bob"), json={"token": PHONE})
        self.assertEqual(answer.json(), {"ok": True, "status": None, "error": None})
        # Чужим телефоном проверить нельзя.
        self.assertFalse((await self.client.post("/push/fcm/test", headers=self.bearer("alice"), json={"token": PHONE})).json()["ok"])
        _, lines = self.open(device)
        got = await self.read(lines)
        self.assertEqual((got["title"], got["channel"], got["tag"]), ("Quazar — проверка уведомлений", "general", "quazar-app-push-test"))

    async def test_an_abandoned_phone_is_forgotten(self):
        await self.register()
        async with self.Session() as db:
            await db.execute(update(FcmDevice).values(updated_at=datetime.now(timezone.utc) - live.FORGET_AFTER - timedelta(minutes=1)))
            await db.commit()
        self.assertFalse(await push.user_has_push(self.users["bob"].id))
        self.assertEqual(await push.send_push_to_user(self.users["bob"].id, CALL), 0)
        answer = await self.client.post("/ws/push", headers=self.bearer("bob"), json={"address": PHONE})
        self.assertEqual(answer.status_code, 404)

    async def test_signing_out_closes_the_line(self):
        device = await self.register()
        line, lines = self.open(device, session="s1")
        await anext(lines)
        self.assertEqual((await self.client.post("/ws/push", json={"address": PHONE})).status_code // 100, 4)
        # Настоящие close_user и _close_local: в StarsTestBase подменена только рассылка.
        await live.manager.close_user(self.users["bob"].id, except_session="s1")
        self.assertFalse(line.closed)
        await live.manager.close_user(self.users["bob"].id, session_id="s1")
        self.assertEqual([x async for x in lines], [])
        self.assertEqual(live._lines, {})
        await self.client.post("/push/fcm/unregister", json={"token": PHONE})
        self.assertFalse(await push.user_has_push(self.users["bob"].id))

    async def test_silence_checks_that_the_phone_is_still_signed_in(self):
        device, asked = await self.register(), []

        async def allowed():
            asked.append(1)
            return len(asked) < 2

        with mock.patch.object(live, "BEAT_SEC", 0.01):
            _, lines = self.open(device, allowed=allowed)
            self.assertEqual([x async for x in lines], [b"\n", b"\n"])
