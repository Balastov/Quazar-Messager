"""Своя линия уведомлений — для телефонов без сервисов Google (новые Huawei): Firebase туда не доставляет.

Приложение держит один долгий запрос (POST /ws/push, app/api/live.py), сервер пишет в него те же сообщения, что ушли бы
через Firebase (fcm.message_for). Это не /ws: событий чатов и «в сети» здесь нет, поэтому телефон может спать.

Адрес такого телефона — «live:…» рядом с адресами Firebase (FcmDevice). Сообщение сначала ложится в live_pushes и
ждёт там, пока телефон не подтвердит, что получил: связь с мобильным телефоном обрывается часто и незаметно.
"""

from __future__ import annotations

import asyncio
import json
import logging
import signal
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, AsyncIterator, Awaitable, Callable

from sqlalchemy import and_, delete, or_, select, update

from app.core import cluster, fcm
from app.core.database import AsyncSessionLocal
from app.models.push import FcmDevice, LivePush
from app.ws.hub import manager

logger = logging.getLogger(__name__)

PREFIX = "live:"
# Пустая строка в тишине: не даёт операторам закрыть соединение. Чаще — телефон не спит и садит батарею.
# Сколько ждать её телефону, знает приложение (native/core, LiveLine.SILENCE_MS).
BEAT_SEC = 240
# Телефон не выходил на связь столько — приложение удалили или закрыли насовсем: звонить туда бесполезно.
FORGET_AFTER = timedelta(days=3)
# Столько же держит Firebase.
KEEP = 100


@dataclass(eq=False)
class Line:
    user_id: str
    session_id: str | None
    woken: asyncio.Event = field(default_factory=asyncio.Event)
    closed: bool = False

    def close(self) -> None:
        self.closed = True
        self.woken.set()


# Телефон (FcmDevice.id) → его линия в этой копии backend.
_lines: dict[str, Line] = {}


def is_live(token: str) -> bool:
    return token.startswith(PREFIX)


def fresh():
    """Условие: телефон без Google недавно был на связи."""
    return and_(FcmDevice.token.startswith(PREFIX), FcmDevice.updated_at > datetime.now(timezone.utc) - FORGET_AFTER)


def _wake(device_ids: list[str]) -> None:
    for device_id in device_ids:
        if line := _lines.get(device_id):
            line.woken.set()


@cluster.on("live_push")
async def _on_push(data: dict) -> None:
    _wake(data.get("devices") or [])


async def send(user_id: str, payload: dict[str, Any], token: str | None = None, *, sessions=AsyncSessionLocal) -> int:
    """На все телефоны человека без Google (или на один). Возвращает, скольким положили."""
    now = datetime.now(timezone.utc)
    async with sessions() as db:
        query = select(FcmDevice.id, FcmDevice.app_version).where(FcmDevice.user_id == user_id, FcmDevice.token.startswith(PREFIX))
        rows = (await db.execute(query.where(FcmDevice.token == token) if token else query)).all()
        if not rows:
            return 0
        await db.execute(delete(FcmDevice).where(FcmDevice.id.in_([r.id for r in rows]), FcmDevice.updated_at <= now - FORGET_AFTER))
        # Держим строки до конца: телефон, который прямо сейчас выходит из аккаунта, сорвал бы отправку и остальным.
        rows = (await db.execute(select(FcmDevice.id, FcmDevice.app_version).where(FcmDevice.id.in_([r.id for r in rows]))
                                 .order_by(FcmDevice.id).with_for_update(read=True, key_share=True))).all()
        devices = []
        for device_id, version in rows:
            message = fcm.message_for(payload, version)
            if message is None:
                continue
            ttl = int(message["android"]["ttl"].rstrip("s"))
            db.add(LivePush(device_id=device_id, body=json.dumps(_for_phone(message), ensure_ascii=False), expires_at=now + timedelta(seconds=ttl)))
            await db.flush()
            extra = select(LivePush.id).where(LivePush.device_id == device_id).order_by(LivePush.id.desc()).offset(KEEP)
            await db.execute(delete(LivePush).where(LivePush.device_id == device_id, or_(LivePush.expires_at <= now, LivePush.id.in_(extra))))
            devices.append(device_id)
        await db.commit()
    _wake(devices)
    await cluster.publish("live_push", devices=devices)
    return len(devices)


def _for_phone(message: dict[str, Any]) -> dict[str, Any]:
    """Готовое уведомление Firebase показал бы сам; здесь его показывает приложение."""
    shown = message.get("notification")
    look = message["android"].get("notification") or {}
    return {"data": message.get("data") or {}, **({"title": shown["title"], "text": shown["body"], "channel": look.get("channel_id"), "tag": look.get("tag")} if shown else {})}


async def find(db, user_id: str, address: str) -> str | None:
    """Телефон вышел на линию. None — сервер его не знает: пусть представится заново (PUT /push/fcm)."""
    found = (await db.execute(update(FcmDevice).where(FcmDevice.token == address, FcmDevice.token.startswith(PREFIX), FcmDevice.user_id == user_id)
                              .values(updated_at=datetime.now(timezone.utc)).returning(FcmDevice.id))).scalar_one_or_none()
    await db.commit()
    return found


async def received(address: str, ids: list[int]) -> None:
    async with AsyncSessionLocal() as db:
        device = select(FcmDevice.id).where(FcmDevice.token == address, FcmDevice.token.startswith(PREFIX)).scalar_subquery()
        await db.execute(delete(LivePush).where(LivePush.device_id == device, LivePush.id.in_(ids)))
        await db.commit()


def connect(device_id: str, line: Line) -> None:
    """Прежняя линия того же телефона больше не нужна: он её уже бросил."""
    if old := _lines.get(device_id):
        old.close()
    _lines[device_id] = line


async def stream(device_id: str, line: Line, still_allowed: Callable[[], Awaitable[bool]]) -> AsyncIterator[bytes]:
    sent: set[int] = set()
    try:
        yield b"\n"
        while not line.closed:
            line.woken.clear()
            async with AsyncSessionLocal() as db:
                rows = (await db.execute(select(LivePush.id, LivePush.body).where(
                    LivePush.device_id == device_id, LivePush.expires_at > datetime.now(timezone.utc)).order_by(LivePush.id))).all()
            for push_id, body in rows:
                if push_id not in sent:
                    yield json.dumps({"id": push_id, **json.loads(body)}, ensure_ascii=False).encode() + b"\n"
            sent = {push_id for push_id, _ in rows}
            try:
                await asyncio.wait_for(line.woken.wait(), BEAT_SEC)
            except asyncio.TimeoutError:
                if not await still_allowed():
                    return
                yield b"\n"
    finally:
        if _lines.get(device_id) is line:
            del _lines[device_id]


def _close_user(user_id: str, session_id: str | None, except_session: str | None) -> None:
    """Вход завершили: телефон переподключится, получит 401 и выйдет (а после «Катапультирования» сотрёт ключи)."""
    for line in list(_lines.values()):
        if line.user_id == user_id and (session_id is None or line.session_id == session_id) and (except_session is None or line.session_id != except_session):
            line.close()


manager.on_close.append(_close_user)


def close_all() -> None:
    for line in list(_lines.values()):
        line.close()


def stop_with_server() -> None:
    """При перезапуске uvicorn ждёт конца всех запросов, а эти сами не кончаются: закрываем их по тому же сигналу."""
    previous = signal.getsignal(signal.SIGTERM)
    if not callable(previous):
        return
    loop = asyncio.get_running_loop()

    def stop(number, frame):
        loop.call_soon_threadsafe(close_all)
        previous(number, frame)

    try:
        signal.signal(signal.SIGTERM, stop)
    except ValueError:  # не главный поток: так бывает только в тестах
        pass
