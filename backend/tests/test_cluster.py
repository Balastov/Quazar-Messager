"""Две копии backend через Redis: события, «кто в сети» и звонки между копиями.

Поднимает два настоящих процесса uvicorn (роль api) на общей PostgreSQL и Redis и подключает
людей к разным копиям. Нужны TEST_DATABASE_URL и TEST_REDIS_URL; без них тест пропускается.
Для теста создаётся отдельная база <имя>_cluster (миграции применяет сам backend при старте).
"""

import asyncio
import json
import os
import signal
import socket
import subprocess
import sys
import time
import unittest
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

BACKEND = Path(__file__).resolve().parents[1]
DATABASE_URL = os.environ.get("TEST_DATABASE_URL", "")
REDIS_URL = os.environ.get("TEST_REDIS_URL", "")
JWT_SECRET = "cluster-test-secret"


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Client:
    """WebSocket одного устройства: копит пришедшие события."""

    def __init__(self, ws):
        self.ws = ws
        self.events: list[dict] = []
        self.task = asyncio.create_task(self._read())

    async def _read(self):
        try:
            async for raw in self.ws:
                self.events.append(json.loads(raw))
        except Exception:  # noqa: BLE001 — соединение закрыли
            pass

    async def send(self, event: dict):
        await self.ws.send(json.dumps(event))

    async def wait_for(self, check, timeout: float = 10.0) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for event in self.events:
                if check(event):
                    return event
            await asyncio.sleep(0.05)
        raise AssertionError(f"no matching event; got {[e.get('type') for e in self.events]}")

    async def close(self):
        await self.ws.close()
        self.task.cancel()


@unittest.skipUnless(DATABASE_URL and REDIS_URL, "нужны TEST_DATABASE_URL и TEST_REDIS_URL")
class TwoCopiesTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        import redis.asyncio as aioredis

        url = make_url(DATABASE_URL)
        self.db_name = f"{url.database}_cluster"
        admin = create_async_engine(url, isolation_level="AUTOCOMMIT")
        async with admin.connect() as conn:
            await conn.execute(text(f'DROP DATABASE IF EXISTS "{self.db_name}" WITH (FORCE)'))
            await conn.execute(text(f'CREATE DATABASE "{self.db_name}"'))
        await admin.dispose()
        self.db_url = url.set(database=self.db_name).render_as_string(hide_password=False)

        self.redis = aioredis.from_url(REDIS_URL, decode_responses=True)
        await self.redis.flushdb()

        self.procs: list[subprocess.Popen] = []
        self.ports = [_free_port(), _free_port()]
        # Первая копия применяет миграции, вторая стартует следом.
        for port in self.ports:
            self.procs.append(self._start(port))
            await self._wait_ready(port)

        self.engine = create_async_engine(self.db_url)
        self.Session = async_sessionmaker(self.engine, expire_on_commit=False)
        await self._seed()

    async def asyncTearDown(self):
        for proc in self.procs:
            if proc.poll() is None:
                proc.send_signal(signal.SIGTERM)
        for proc in self.procs:
            try:
                proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                proc.kill()
        await self.engine.dispose()
        await self.redis.flushdb()
        await self.redis.aclose()
        admin = create_async_engine(make_url(DATABASE_URL), isolation_level="AUTOCOMMIT")
        async with admin.connect() as conn:
            await conn.execute(text(f'DROP DATABASE IF EXISTS "{self.db_name}" WITH (FORCE)'))
        await admin.dispose()

    def _start(self, port: int) -> subprocess.Popen:
        env = {
            **os.environ,
            "DATABASE_URL": self.db_url,
            "SHARED_STATE_URL": REDIS_URL,
            "QUAZAR_ROLE": "api",
            "JWT_SECRET": JWT_SECRET,
            "CLUSTER_BEAT_SEC": "0.5",
            "CLUSTER_ALIVE_TTL_SEC": "2",
            "CALL_RECONNECT_GRACE_SEC": "2",
            "VAPID_PUBLIC_KEY": "",
            "VAPID_PRIVATE_KEY": "",
            "LIVEKIT_API_KEY": "",
            "LIVEKIT_API_SECRET": "",
        }
        return subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port)],
            cwd=BACKEND, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )

    async def _wait_ready(self, port: int):
        import httpx

        deadline = time.monotonic() + 60
        async with httpx.AsyncClient() as client:
            while time.monotonic() < deadline:
                try:
                    if (await client.get(f"http://127.0.0.1:{port}/healthz")).status_code == 200:
                        return
                except httpx.HTTPError:
                    pass
                await asyncio.sleep(0.2)
        self.fail(f"backend on {port} did not start")

    async def _seed(self):
        os.environ["JWT_SECRET"] = JWT_SECRET
        from app.core import security
        from app.core.config import settings
        from app.models.chat import Chat, ChatMember
        from app.models.user import User

        settings.JWT_SECRET = JWT_SECRET
        async with self.Session() as db:
            self.alice = User(username="alice", phone="+79990000001", first_name="Алиса")
            self.bob = User(username="bob", phone="+79990000002", first_name="Боб")
            db.add_all([self.alice, self.bob])
            await db.flush()
            self.chat = Chat(type="direct")
            db.add(self.chat)
            await db.flush()
            db.add_all([ChatMember(chat_id=self.chat.id, user_id=self.alice.id),
                        ChatMember(chat_id=self.chat.id, user_id=self.bob.id)])
            await db.commit()
        self.tokens = {u.id: security.create_access_token(u.id, method="password") for u in (self.alice, self.bob)}

    async def connect(self, user, copy: int) -> Client:
        import websockets

        ws = await websockets.connect(f"ws://127.0.0.1:{self.ports[copy]}/ws?token={self.tokens[user.id]}")
        return Client(ws)

    async def test_events_presence_and_calls_cross_copies(self):
        bob = await self.connect(self.bob, 1)
        await bob.wait_for(lambda e: e["type"] == "presence_snapshot")
        alice = await self.connect(self.alice, 0)

        # Bob (copy 2) sees Alice (copy 1) come online.
        await bob.wait_for(lambda e: e["type"] == "presence" and e["user_id"] == self.alice.id and e["online"])
        snapshot = await alice.wait_for(lambda e: e["type"] == "presence_snapshot")
        self.assertIn((self.bob.id, "online"), {(u["user_id"], u["status"]) for u in snapshot["users"]})

        # A message sent through copy 1 reaches Bob on copy 2.
        await alice.send({"type": "send_message", "chat_id": self.chat.id, "payload": "привет"})
        await bob.wait_for(lambda e: e["type"] == "new_message")

        # A call across copies: invite, accept, signaling, hangup.
        await alice.send({"type": "call_invite", "call_id": "c1", "chat_id": self.chat.id, "callee_id": self.bob.id})
        await bob.wait_for(lambda e: e["type"] == "call_invite" and e["call_id"] == "c1")
        await alice.wait_for(lambda e: e["type"] == "call_ringing")
        await bob.send({"type": "call_accept", "call_id": "c1"})
        await alice.wait_for(lambda e: e["type"] == "call_accept")
        await alice.send({"type": "call_offer", "call_id": "c1", "sdp": {"type": "offer", "sdp": "x"}})
        await bob.wait_for(lambda e: e["type"] == "call_offer")
        await bob.send({"type": "call_hangup", "call_id": "c1"})
        await alice.wait_for(lambda e: e["type"] == "call_hangup")
        self.assertEqual(await self.redis.hlen("qz:map:calls"), 0)

        # Alice leaves: Bob sees her offline after the grace period.
        await alice.close()
        await bob.wait_for(
            lambda e: e["type"] == "presence" and e["user_id"] == self.alice.id and not e["online"], timeout=20
        )
        await bob.close()

    async def test_copy_that_dies_takes_its_people_offline(self):
        bob = await self.connect(self.bob, 1)
        alice = await self.connect(self.alice, 0)
        await bob.wait_for(lambda e: e["type"] == "presence" and e["user_id"] == self.alice.id and e["online"])
        # Copy 1 is killed together with Alice's connection (no clean shutdown).
        self.procs[0].kill()
        await bob.wait_for(
            lambda e: e["type"] == "presence" and e["user_id"] == self.alice.id and not e["online"], timeout=30
        )
        await alice.close()
        await bob.close()

    async def test_rolling_restart_keeps_the_other_copy_serving(self):
        bob = await self.connect(self.bob, 1)
        alice = await self.connect(self.alice, 0)
        await bob.wait_for(lambda e: e["type"] == "presence" and e["user_id"] == self.alice.id and e["online"])
        # Copy 1 restarts (as during a deploy); Alice reconnects to copy 2 within the grace period.
        self.procs[0].send_signal(signal.SIGTERM)
        self.procs[0].wait(timeout=30)
        alice2 = await self.connect(self.alice, 1)
        await alice2.wait_for(lambda e: e["type"] == "presence_snapshot")
        await asyncio.sleep(10)  # longer than the offline grace
        offline = [e for e in bob.events if e["type"] == "presence" and e["user_id"] == self.alice.id and not e["online"]]
        self.assertEqual(offline, [], "Alice must not blink offline during a rolling restart")
        self.procs[0] = self._start(self.ports[0])
        await self._wait_ready(self.ports[0])
        await alice2.send({"type": "send_message", "chat_id": self.chat.id, "payload": "я тут"})
        await bob.wait_for(lambda e: e["type"] == "new_message")
        await alice.close()
        await alice2.close()
        await bob.close()


if __name__ == "__main__":
    unittest.main()
