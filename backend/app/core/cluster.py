"""Несколько копий backend: общее состояние и шина событий через Redis.

Без SHARED_STATE_URL backend работает одной копией, как раньше: всё в памяти процесса,
шина молчит, блокировки не нужны (между проверкой и записью нет await). Так идут тесты и разработка.

С SHARED_STATE_URL (прод: две копии api и одна worker):
- шина (publish / on) — события другим копиям: «отправь человеку», «закрой соединения»,
  «перечитай запись общей таблицы»; своя копия делает то же сама, не дожидаясь Redis;
- Replicated — общая таблица (Планеты, звонки, стуки, кто в сети). Читают из локальной копии
  без await, меняют через edit(): блокировка в Redis → свежая запись из Redis → правка →
  запись обратно → остальные копии перечитывают эту запись;
- живые копии отмечаются ключом с коротким сроком: соединения упавшей копии не считаются.
"""

from __future__ import annotations

import asyncio
import json
import logging
import socket
import time
import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any, AsyncIterator, Awaitable, Callable, Generic, Iterator, TypeVar

from app.core.config import settings

log = logging.getLogger(__name__)

INSTANCE_ID = f"{socket.gethostname()}-{uuid.uuid4().hex[:8]}"
PREFIX = "qz:"
BUS = PREFIX + "bus"
ALIVE_TTL_SEC = max(2, int(settings.CLUSTER_ALIVE_TTL_SEC))
BEAT_SEC = max(0.2, float(settings.CLUSTER_BEAT_SEC))
LOCK_TTL_MS = 15_000

_redis: Any = None
_handlers: dict[str, Callable[[dict], Awaitable[None]]] = {}
_maps: dict[str, "Replicated"] = {}
_sweepers: list[Callable[[], Awaitable[None]]] = []
_tasks: list[asyncio.Task] = []
_alive: dict[str, float] = {}  # instance → когда последний раз видели живым (monotonic)


def enabled() -> bool:
    return _redis is not None


def client() -> Any:
    return _redis


def role() -> str:
    return (settings.QUAZAR_ROLE or "all").strip().lower()


def runs_background() -> bool:
    """Фоновые задачи (расписание, расшифровка, сверка голоса) — только в одной копии."""
    return role() in ("all", "worker")


def key(*parts: str) -> str:
    return PREFIX + ":".join(parts)


# --- Шина ---------------------------------------------------------------------------------------

def on(kind: str):
    """Обработчик события шины от других копий."""

    def wrap(fn: Callable[[dict], Awaitable[None]]):
        _handlers[kind] = fn
        return fn

    return wrap


async def publish(kind: str, **data: Any) -> None:
    """Другим копиям. Своя копия делает то же сама — до отправки."""
    if _redis is None:
        return
    try:
        await _redis.publish(BUS, json.dumps({"k": kind, "src": INSTANCE_ID, "d": data}, default=str))
    except Exception:  # noqa: BLE001 — недоступный Redis не должен ронять запрос
        log.warning("cluster publish %s failed", kind, exc_info=True)


async def _dispatch(raw: Any) -> None:
    try:
        message = json.loads(raw)
    except (TypeError, ValueError):
        return
    if not isinstance(message, dict) or message.get("src") == INSTANCE_ID:
        return
    _alive[str(message.get("src"))] = time.monotonic()
    handler = _handlers.get(str(message.get("k")))
    if handler is None:
        return
    try:
        await handler(message.get("d") or {})
    except Exception:  # noqa: BLE001
        log.exception("cluster handler %s failed", message.get("k"))


async def _listen() -> None:
    delay = 0.5
    first = True
    while True:
        pubsub = _redis.pubsub(ignore_subscribe_messages=True)
        try:
            await pubsub.subscribe(BUS)
            if not first:
                # Пока не слышали шину, могли пропустить правки общих таблиц.
                await load_all()
            first = False
            delay = 0.5
            async for message in pubsub.listen():
                if message.get("type") == "message":
                    await _dispatch(message.get("data"))
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.warning("cluster bus lost, reconnecting in %.1fs", delay, exc_info=True)
            await asyncio.sleep(delay)
            delay = min(delay * 2, 10)
        finally:
            try:
                await pubsub.aclose()
            except Exception:  # noqa: BLE001
                pass


# --- Живые копии ---------------------------------------------------------------------------------

async def _beat() -> None:
    await _redis.set(key("inst", INSTANCE_ID), role(), ex=ALIVE_TTL_SEC)


async def alive(instance: str) -> bool:
    """Копия работает. Свежие подтверждения кэшируются на пару секунд."""
    if not _redis or instance == INSTANCE_ID:
        return True
    seen = _alive.get(instance)
    if seen is not None and time.monotonic() - seen < BEAT_SEC:
        return True
    if await _redis.exists(key("inst", instance)):
        _alive[instance] = time.monotonic()
        return True
    _alive.pop(instance, None)
    return False


def sweeper(fn: Callable[[], Awaitable[None]]):
    """Периодическая уборка общих таблиц (просроченные стуки, звонки без ответа упавшей копии)."""
    _sweepers.append(fn)
    return fn


async def _beat_loop() -> None:
    while True:
        try:
            await _beat()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.warning("cluster heartbeat failed", exc_info=True)
        for fn in list(_sweepers):
            try:
                await fn()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                log.exception("cluster sweeper %s failed", getattr(fn, "__name__", fn))
        await asyncio.sleep(BEAT_SEC)


# --- Блокировка ---------------------------------------------------------------------------------

_UNLOCK = """
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end
return 0
"""


@asynccontextmanager
async def lock(name: str, timeout: float = 10.0) -> AsyncIterator[None]:
    """Взаимное исключение между копиями. Одной копией — ничего не делает (как раньше)."""
    if _redis is None:
        yield
        return
    token = uuid.uuid4().hex
    lock_key = key("lock", name)
    deadline = time.monotonic() + timeout
    wait = 0.005
    while not await _redis.set(lock_key, token, nx=True, px=LOCK_TTL_MS):
        if time.monotonic() > deadline:
            raise TimeoutError(f"cluster lock {name} is busy")
        await asyncio.sleep(wait)
        wait = min(wait * 2, 0.1)
    try:
        yield
    finally:
        try:
            await _redis.eval(_UNLOCK, 1, lock_key, token)
        except Exception:  # noqa: BLE001 — истечёт сама
            log.warning("cluster unlock %s failed", name, exc_info=True)


_claimed: set[str] = set()


async def claim(name: str, ttl_sec: int = 60) -> bool:
    """Занять имя (одна операция на всех копиях, например «ответ в этой переписке уже готовится»)."""
    if _redis is None:
        if name in _claimed:
            return False
        _claimed.add(name)
        return True
    return bool(await _redis.set(key("claim", name), INSTANCE_ID, nx=True, ex=ttl_sec))


async def release(name: str) -> None:
    if _redis is None:
        _claimed.discard(name)
        return
    try:
        await _redis.delete(key("claim", name))
    except Exception:  # noqa: BLE001 — истечёт сама
        log.warning("cluster release %s failed", name, exc_info=True)


# --- Общая таблица --------------------------------------------------------------------------------

T = TypeVar("T")


@dataclass
class Box(Generic[T]):
    value: T | None
    # keep() — ничего не менялось: не записывать и не будить другие копии.
    unchanged: bool = False

    def keep(self) -> None:
        self.unchanged = True


class Replicated(Generic[T]):
    """Таблица ключ → объект, общая для всех копий.

    Чтение — из памяти (без await). Правка — только через edit()/put()/delete(): иначе другие
    копии её не увидят. dump/load переводят объект в JSON и обратно.
    """

    def __init__(self, name: str, dump: Callable[[T], dict], load: Callable[[dict], T]):
        self.name = name
        self._dump = dump
        self._load = load
        self.local: dict[str, T] = {}
        _maps[name] = self

    # чтение
    def get(self, k: str) -> T | None:
        return self.local.get(k)

    def __getitem__(self, k: str) -> T:
        return self.local[k]

    def __contains__(self, k: object) -> bool:
        return k in self.local

    def __len__(self) -> int:
        return len(self.local)

    def items(self) -> Iterator[tuple[str, T]]:
        return iter(list(self.local.items()))

    def values(self) -> list[T]:
        return list(self.local.values())

    def keys(self) -> list[str]:
        return list(self.local.keys())

    def clear_local(self) -> None:
        self.local.clear()

    # Redis
    @property
    def _hash(self) -> str:
        return key("map", self.name)

    def _decode(self, raw: Any) -> T | None:
        if raw is None:
            return None
        try:
            return self._load(json.loads(raw))
        except Exception:  # noqa: BLE001 — битая запись не должна ронять копию
            log.exception("cluster map %s: bad record", self.name)
            return None

    async def refresh(self, k: str) -> None:
        """Перечитать одну запись из Redis (после правки в другой копии)."""
        if _redis is None:
            return
        value = self._decode(await _redis.hget(self._hash, k))
        if value is None:
            self.local.pop(k, None)
        else:
            self.local[k] = value

    async def load(self) -> None:
        if _redis is None:
            return
        raw = await _redis.hgetall(self._hash)
        fresh: dict[str, T] = {}
        for k, v in raw.items():
            value = self._decode(v)
            if value is not None:
                fresh[k] = value
        # Тот же словарь: на него могут ссылаться модули.
        self.local.clear()
        self.local.update(fresh)

    @asynccontextmanager
    async def edit(self, k: str) -> AsyncIterator[Box[T]]:
        """Правка записи: box.value — текущий объект (или None); присвойте None, чтобы удалить."""
        if _redis is None:
            box: Box[T] = Box(self.local.get(k))
            yield box
            if box.unchanged:
                return
            if box.value is None:
                self.local.pop(k, None)
            else:
                self.local[k] = box.value
            return
        async with lock(f"{self.name}:{k}"):
            await self.refresh(k)
            box = Box(self.local.get(k))
            try:
                yield box
            except BaseException:
                await self.refresh(k)  # правки на месте откатываем к записанному
                raise
            if box.unchanged:
                await self.refresh(k)
                return
            if box.value is None:
                await _redis.hdel(self._hash, k)
                self.local.pop(k, None)
            else:
                await _redis.hset(self._hash, k, json.dumps(self._dump(box.value), default=str))
                self.local[k] = box.value
            await publish("map", name=self.name, key=k)

    async def put(self, k: str, value: T | None) -> None:
        async with self.edit(k) as box:
            box.value = value

    async def delete(self, k: str) -> None:
        await self.put(k, None)

    async def clear(self) -> None:
        if _redis is not None:
            await _redis.delete(self._hash)
            await publish("map_clear", name=self.name)
        self.local.clear()


@on("map")
async def _on_map(data: dict) -> None:
    table = _maps.get(str(data.get("name")))
    if table is not None:
        await table.refresh(str(data.get("key")))


@on("map_clear")
async def _on_map_clear(data: dict) -> None:
    table = _maps.get(str(data.get("name")))
    if table is not None:
        table.local.clear()


async def load_all() -> None:
    for table in list(_maps.values()):
        await table.load()


# --- Запуск ---------------------------------------------------------------------------------------

async def start(url: str | None = None) -> None:
    global _redis
    url = settings.SHARED_STATE_URL if url is None else url
    if not url or _redis is not None:
        return
    import redis.asyncio as aioredis

    # Блокирующий пул: при всплеске команды ждут свободное соединение, а не падают с «Too many connections».
    pool = aioredis.BlockingConnectionPool.from_url(
        url, decode_responses=True, health_check_interval=30,
        max_connections=settings.REDIS_MAX_CONNECTIONS, timeout=10,
    )
    _redis = aioredis.Redis.from_pool(pool)  # aclose() закроет и пул
    await _redis.ping()
    await _beat()
    await load_all()
    _tasks.append(asyncio.create_task(_listen()))
    _tasks.append(asyncio.create_task(_beat_loop()))
    # Подписка на шину успевает до первых запросов.
    await asyncio.sleep(0)
    log.info("cluster: instance %s (%s) joined via Redis", INSTANCE_ID, role())


async def stop() -> None:
    global _redis
    for task in _tasks:
        task.cancel()
    for task in _tasks:
        try:
            await task
        except (asyncio.CancelledError, Exception):  # noqa: BLE001
            pass
    _tasks.clear()
    if _redis is not None:
        try:
            await _redis.delete(key("inst", INSTANCE_ID))
            await _redis.aclose()
        except Exception:  # noqa: BLE001
            pass
    _redis = None
    _alive.clear()
