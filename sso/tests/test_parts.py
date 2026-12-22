"""Ключ подписи и хранилища. Redis — только если задан SSO_TEST_REDIS_URL (в CI задан)."""

import os
import stat
import tempfile
import unittest

from app.keys import load_or_create
from app.store import MemoryStore, RedisStore


class KeyTest(unittest.TestCase):
    def test_key_is_created_once_private_and_reused(self):
        path = os.path.join(tempfile.mkdtemp(), "sub", "key.pem")
        first = load_or_create(path)
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        second = load_or_create(path)
        self.assertEqual(first.kid, second.kid)
        self.assertEqual(first.public_jwk, second.public_jwk)


class StoreCases:
    async def test_take_is_single_use(self):
        await self.store.put("k", {"a": 1}, 60)
        self.assertEqual(await self.store.get("k"), {"a": 1})
        self.assertEqual(await self.store.take("k"), {"a": 1})
        self.assertIsNone(await self.store.take("k"))

    async def test_delete(self):
        await self.store.put("d", {"a": 1}, 60)
        await self.store.delete("d")
        self.assertIsNone(await self.store.get("d"))


class MemoryStoreTest(StoreCases, unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.store = MemoryStore()

    async def test_expired_record_is_gone(self):
        await self.store.put("e", {"a": 1}, 0)
        self.assertIsNone(await self.store.get("e"))


@unittest.skipUnless(os.environ.get("SSO_TEST_REDIS_URL"), "нет SSO_TEST_REDIS_URL")
class RedisStoreTest(StoreCases, unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.store = RedisStore(os.environ["SSO_TEST_REDIS_URL"])
        self.assertTrue(await self.store.ping())

    async def asyncTearDown(self):
        await self.store._redis.aclose()


if __name__ == "__main__":
    unittest.main()
