"""Короткоживущие записи шлюза: начатые входы, коды, токены. Ключи — SHA-256 от секретов.

В проде — Redis (переживает перезапуск, общий для копий). Без REDIS_URL — словарь в памяти.
"""

from __future__ import annotations

import json
import time
from typing import Any, Protocol

from redis.asyncio import Redis

PREFIX = "sso:"


class Store(Protocol):
    async def put(self, key: str, value: dict[str, Any], ttl: int) -> None: ...

    async def take(self, key: str) -> dict[str, Any] | None:
        """Прочитать и удалить одним действием: из двух одновременных запросов запись получит один."""

    async def get(self, key: str) -> dict[str, Any] | None: ...

    async def delete(self, key: str) -> None: ...


class MemoryStore:
    def __init__(self) -> None:
        self._data: dict[str, tuple[float, dict[str, Any]]] = {}

    def _alive(self, key: str) -> dict[str, Any] | None:
        item = self._data.get(key)
        if item is None:
            return None
        if item[0] <= time.monotonic():
            self._data.pop(key, None)
            return None
        return item[1]

    async def put(self, key: str, value: dict[str, Any], ttl: int) -> None:
        self._data[key] = (time.monotonic() + ttl, json.loads(json.dumps(value)))

    async def take(self, key: str) -> dict[str, Any] | None:
        value = self._alive(key)
        self._data.pop(key, None)
        return value

    async def get(self, key: str) -> dict[str, Any] | None:
        return self._alive(key)

    async def delete(self, key: str) -> None:
        self._data.pop(key, None)


class RedisStore:
    def __init__(self, url: str) -> None:
        self._redis = Redis.from_url(url, decode_responses=True)

    async def put(self, key: str, value: dict[str, Any], ttl: int) -> None:
        await self._redis.set(PREFIX + key, json.dumps(value), ex=ttl)

    async def take(self, key: str) -> dict[str, Any] | None:
        raw = await self._redis.getdel(PREFIX + key)
        return json.loads(raw) if raw else None

    async def get(self, key: str) -> dict[str, Any] | None:
        raw = await self._redis.get(PREFIX + key)
        return json.loads(raw) if raw else None

    async def delete(self, key: str) -> None:
        await self._redis.delete(PREFIX + key)

    async def ping(self) -> bool:
        return bool(await self._redis.ping())


def make_store(url: str) -> Store:
    return RedisStore(url) if url else MemoryStore()
