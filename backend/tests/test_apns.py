"""Уведомления и звонки приложения для iPhone и iPad через Apple Push Notification service.

Apple не вызывается: запросы перехватывает httpx.MockTransport. Тесты с базой — на PostgreSQL.
"""

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import httpx
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jose import jwt
from sqlalchemy import select

from app.api import apple_links
from app.api import push as push_api
from app.core import apns, push
from app.core.config import settings
from app.core.database import get_db
from app.core.security import create_access_token
from app.models.push import ApnsDevice
from tests.stars_base import StarsTestBase

KEY = ec.generate_private_key(ec.SECP256R1())
PRIVATE_PEM = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
PUBLIC_PEM = KEY.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
PHONE, PAD, CALLS = "a1" * 32, "b2" * 32, "c3" * 32
CALL = {"type": "incoming_call", "call_id": "c1", "chat_id": "ch", "caller_id": "u1", "caller_name": "Анна",
        "media": {"audio": True, "video": True}, "ends_at_ms": 1700000000000, "decline_token": "secret"}
MESSAGE = {"type": "chat_message", "title": "Боб", "body": "Новое сообщение", "chat_id": "ch", "message_id": "m1"}


class FakeApple:
    def __init__(self, case: unittest.TestCase):
        self.sent: list[dict] = []
        self.answers: dict[str, httpx.Response] = {}
        path = Path(tempfile.mkdtemp()) / "apns.json"
        path.write_text(json.dumps({"key": PRIVATE_PEM, "key_id": "KEY1", "team_id": "TEAM1"}))
        apns.reset()
        case.addCleanup(apns.reset)
        transport = httpx.MockTransport(self.handler)
        for patcher in (
            mock.patch.object(settings, "APNS_KEY_FILE", str(path)),
            mock.patch.object(apns, "_client", lambda: httpx.AsyncClient(transport=transport)),
        ):
            patcher.start()
            case.addCleanup(patcher.stop)

    def handler(self, request: httpx.Request) -> httpx.Response:
        token = request.url.path.rsplit("/", 1)[1]
        self.sent.append({"host": request.url.host, "token": token, "headers": request.headers, "body": json.loads(request.content)})
        return self.answers.get(token, httpx.Response(200))


class LinksTest(unittest.TestCase):
    """Каким приложением Apple открывает ссылки сайта."""

    def setUp(self):
        app = FastAPI()
        app.include_router(apple_links.router)
        self.client = TestClient(app)

    def test_the_team_comes_from_the_key(self):
        FakeApple(self)
        answer = self.client.get("/.well-known/apple-app-site-association")
        self.assertEqual(answer.headers["content-type"], "application/json")
        detail = answer.json()["applinks"]["details"][0]
        self.assertEqual(detail["appIDs"], ["TEAM1.ru.quazarmsg.app"])
        self.assertEqual(detail["components"], [{"/": "/invite/*"}, {"/": "/visit/*"}])
        self.assertEqual(answer.json()["webcredentials"]["apps"], ["TEAM1.ru.quazarmsg.app"])

    def test_no_key_no_file(self):
        apns.reset()
        self.addCleanup(apns.reset)
        with mock.patch.object(settings, "APNS_KEY_FILE", ""):
            self.assertEqual(self.client.get("/.well-known/apple-app-site-association").status_code, 404)


class RequestTest(unittest.TestCase):
    def test_a_call_wakes_the_app(self):
        token, headers, body = apns.request_for(CALL, apns.Device(PHONE, CALLS))
        self.assertEqual(token, CALLS)
        self.assertEqual((headers["apns-push-type"], headers["apns-topic"]), ("voip", "ru.quazarmsg.app.voip"))
        self.assertEqual(body, {"aps": {}, "callId": "c1", "chatId": "ch", "callerId": "u1", "callerName": "Анна", "video": True,
                                "endsAt": 1700000000000, "declineToken": "secret"})

    def test_without_a_call_address_a_call_is_a_plain_notification(self):
        token, headers, body = apns.request_for(CALL, apns.Device(PHONE))
        self.assertEqual((token, headers["apns-push-type"]), (PHONE, "alert"))
        self.assertEqual(body["aps"]["alert"], {"title": "Входящий видеозвонок", "body": "Анна"})

    def test_the_end_of_a_call_is_never_sent(self):
        # Уведомление PushKit, после которого приложение не показало звонок, система наказывает.
        self.assertIsNone(apns.request_for({"type": "call_cancel", "call_id": "c1"}, apns.Device(PHONE, CALLS)))

    def test_messages_stack_and_others_replace(self):
        token, headers, body = apns.request_for(MESSAGE, apns.Device(PHONE, CALLS))
        self.assertEqual((token, headers["apns-topic"]), (PHONE, "ru.quazarmsg.app"))
        self.assertNotIn("apns-collapse-id", headers)
        self.assertEqual(body, {"aps": {"alert": {"title": "Боб", "body": "Новое сообщение"}, "sound": "default",
                                        "thread-id": "quazar-chat-ch", "mutable-content": 1},
                                "kind": "message", "chatId": "ch", "messageId": "m1"})
        star = apns.request_for({"type": "star_message", "title": "#общий", "body": "Привет", "star_id": "s", "channel_id": "c",
                                 "message_id": "m"}, apns.Device(PHONE))[2]
        self.assertNotIn("mutable-content", star["aps"])
        for event in ({"type": "star_door", "knock_id": "k" * 80}, {"type": "inbox", "notification_id": "n"}):
            headers = apns.request_for(event, apns.Device(PHONE))[1]
            self.assertLessEqual(len(headers["apns-collapse-id"]), 64)


class DeliverTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.apple = FakeApple(self)

    async def test_signs_requests_and_picks_the_server_of_the_build(self):
        results = await apns.deliver([apns.Device(PHONE), apns.Device(PAD, sandbox=True)], MESSAGE)
        self.assertEqual([(token, o.ok) for token, o in results], [(PHONE, True), (PAD, True)])
        self.assertEqual({r["token"]: r["host"] for r in self.apple.sent}, {PHONE: "api.push.apple.com", PAD: "api.sandbox.push.apple.com"})
        entry = self.apple.sent[0]["headers"]["authorization"].removeprefix("bearer ")
        self.assertEqual(jwt.get_unverified_header(entry)["kid"], "KEY1")
        self.assertEqual(jwt.decode(entry, PUBLIC_PEM, algorithms=["ES256"])["iss"], "TEAM1")
        # Чаще раза в 20 минут Apple новый пропуск не примет.
        await apns.deliver([apns.Device(PHONE)], MESSAGE)
        self.assertEqual(self.apple.sent[-1]["headers"]["authorization"], f"bearer {entry}")

    async def test_tells_a_gone_device_from_a_bad_key(self):
        self.apple.answers = {PHONE: httpx.Response(410, json={"reason": "Unregistered"}),
                              PAD: httpx.Response(403, json={"reason": "InvalidProviderToken"})}
        with self.assertLogs("app.core.apns", "WARNING"):
            gone, refused = [o for _, o in await apns.deliver([apns.Device(PHONE), apns.Device(PAD)], MESSAGE)]
        self.assertTrue(gone.stale)
        self.assertFalse(refused.stale)
        self.assertIn("InvalidProviderToken", refused.reason)

    async def test_silent_without_a_key(self):
        with mock.patch.object(settings, "APNS_KEY_FILE", "/missing"):
            self.assertFalse(apns.configured())
            self.assertFalse((await apns.deliver([apns.Device(PHONE)], MESSAGE))[0][1].ok)
        self.assertEqual(self.apple.sent, [])


class ClientTest(unittest.IsolatedAsyncioTestCase):
    async def test_speaks_http2(self):
        # Без пакета h2 httpx откажется создать такого клиента, а по HTTP/1 Apple не отвечает.
        async with apns._client() as client:
            self.assertIsNotNone(client)


class DevicesTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.apple = FakeApple(self)
        for patcher in (
            mock.patch.multiple(settings, FIREBASE_SERVICE_ACCOUNT_FILE="", VAPID_PUBLIC_KEY="", VAPID_PRIVATE_KEY=""),
            mock.patch.object(push, "AsyncSessionLocal", self.Session),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        app = FastAPI()
        app.include_router(push_api.router)

        async def database():
            async with self.Session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    async def ask(self, method, path, who=None, **body):
        headers = {"Authorization": "Bearer " + create_access_token(self.users[who].id)} if who else {}
        return await self.client.request(method, f"/push/apns{path}", headers=headers, json=body)

    async def devices(self, who):
        async with self.Session() as db:
            rows = await db.execute(select(ApnsDevice.token, ApnsDevice.voip_token).where(ApnsDevice.user_id == self.users[who].id))
            return {tuple(row) for row in rows}

    async def test_a_device_follows_the_account_and_keeps_one_row(self):
        for _ in range(2):
            self.assertEqual((await self.ask("PUT", "", "bob", token=PHONE, voip_token=CALLS)).status_code, 200)
        self.assertEqual(await self.devices("bob"), {(PHONE, CALLS)})
        # Переустановили: адрес уведомлений новый, устройство прежнее.
        await self.ask("PUT", "", "bob", token=PAD, voip_token=CALLS)
        self.assertEqual(await self.devices("bob"), {(PAD, CALLS)})
        await self.ask("PUT", "", "alice", token=PAD, voip_token=CALLS)
        self.assertEqual((await self.devices("bob"), await self.devices("alice")), (set(), {(PAD, CALLS)}))
        self.assertEqual((await self.ask("PUT", "", "bob", token="../../evil")).status_code, 422)
        await self.ask("POST", "/unregister", token=PAD)
        self.assertEqual(await self.devices("alice"), set())

    async def test_calls_reach_a_sleeping_phone_and_dead_addresses_go(self):
        bob = self.users["bob"].id
        self.assertFalse(await push.user_has_push(bob))
        await self.ask("PUT", "", "bob", token=PHONE, voip_token=CALLS)
        self.assertTrue(await push.user_has_push(bob))
        self.assertEqual(await push.send_push_to_user(bob, CALL), 1)
        self.assertEqual(self.apple.sent[-1]["token"], CALLS)
        # Адрес звонков умер — уведомления остаются.
        self.apple.answers[CALLS] = httpx.Response(410, json={"reason": "Unregistered"})
        self.assertEqual(await push.send_push_to_user(bob, CALL), 0)
        self.assertEqual(await self.devices("bob"), {(PHONE, None)})
        self.apple.answers[PHONE] = httpx.Response(400, json={"reason": "BadDeviceToken"})
        await push.send_push_to_user(bob, MESSAGE)
        self.assertEqual(await self.devices("bob"), set())

    async def test_check_from_settings(self):
        self.assertIn("не зарегистрировано", (await self.ask("POST", "/test", "bob", token=PHONE)).json()["error"])
        await self.ask("PUT", "", "bob", token=PHONE)
        self.assertTrue((await self.ask("POST", "/test", "bob", token=PHONE)).json()["ok"])
        self.assertEqual(self.apple.sent[-1]["body"]["kind"], "test")
        self.assertFalse((await self.ask("POST", "/test", "alice", token=PHONE)).json()["ok"])


if __name__ == "__main__":
    unittest.main()
