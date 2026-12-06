"""Кто прочитал сообщение в Спутниках, чатах комнат и ветках.

Отдельных отметок на каждое сообщение нет: берём отметку «прочитано до» человека (star_unread) —
сообщение прочитано, если отметка не раньше его времени. Поэтому известно, кто прочитал, но не когда.

- Лента Спутника или чата комнаты — star_channel_reads; кто может прочитать — аудитория канала:
  участники Звезды (и Звёзд, куда Спутник подключён) без посетителей по гостевой ссылке, у чата
  комнаты — те, кто может в неё войти (room_chat.audience).
- Ответ в ветке — star_thread_reads; кто может прочитать — люди ветки: автор корня, ответившие и
  подписанные на ветку (из тех, кто видит канал). Иначе в большом Спутнике под каждым ответом был бы
  «не прочитал» весь офис.

Отметки видят все, кто видит канал (как решил владелец продукта). Изменения рассылаются аудитории
канала пачками — не чаще раза в FLUSH_SECONDS на канал: иначе каждое прочтение в большом Спутнике
будило бы всех.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import floors as floors_svc
from app.core import room_chat, shares
from app.models.star import (
    Star,
    StarChannel,
    StarChannelRead,
    StarMember,
    StarMessage,
    StarThreadRead,
    StarThreadSubscription,
)

log = logging.getLogger(__name__)

FLUSH_SECONDS = 2.0


async def channel_audience(db: AsyncSession, star: Star, channel: StarChannel) -> set[str]:
    """Кто может читать ленту канала (star — Звезда-хозяин канала)."""
    if channel.kind == "planet":
        return await room_chat.audience(db, star, channel) if room_chat.has_chat(channel) else set()
    star_ids = await shares.audience_star_ids(db, channel.id, star.id)
    rows = await db.execute(
        select(StarMember.user_id).where(StarMember.star_id.in_(star_ids), StarMember.role != floors_svc.VISITOR)
    )
    return set(rows.scalars())


async def channel_marks(db: AsyncSession, channel_id: str, user_ids: set[str]) -> dict[str, datetime]:
    if not user_ids:
        return {}
    rows = await db.execute(
        select(StarChannelRead.user_id, StarChannelRead.read_at).where(
            StarChannelRead.channel_id == channel_id, StarChannelRead.user_id.in_(user_ids)
        )
    )
    return dict(rows.all())


async def thread_people(db: AsyncSession, root: StarMessage) -> set[str]:
    """Автор корня, ответившие и подписанные на ветку."""
    people = set(
        (await db.execute(select(StarMessage.sender_id).where(StarMessage.thread_id == root.id))).scalars()
    )
    people |= set(
        (await db.execute(
            select(StarThreadSubscription.user_id).where(StarThreadSubscription.root_id == root.id)
        )).scalars()
    )
    if root.sender_id:
        people.add(root.sender_id)
    people.discard(None)
    return people


async def readers(
    db: AsyncSession, star: Star, channel: StarChannel, message: StarMessage
) -> tuple[list[str], list[str]]:
    """(прочитали, ещё не прочитали) — id людей, без автора сообщения."""
    audience = await channel_audience(db, star, channel)
    if message.thread_id:
        root = await db.get(StarMessage, message.thread_id)
        people = (await thread_people(db, root) if root else set()) & audience
        rows = await db.execute(
            select(StarThreadRead.user_id, StarThreadRead.read_at).where(
                StarThreadRead.root_id == message.thread_id, StarThreadRead.user_id.in_(people)
            )
        ) if people else None
        marks = dict(rows.all()) if rows is not None else {}
    else:
        people = audience
        marks = await channel_marks(db, channel.id, people)
    people.discard(message.sender_id)
    read = [uid for uid in people if uid in marks and marks[uid] >= message.created_at]
    unread = [uid for uid in people if uid not in read]
    return read, unread


# --- Рассылка изменений -------------------------------------------------------------------------

_pending: dict[str, dict[str, datetime]] = {}
_tasks: dict[str, asyncio.Task] = {}


def announce(channel_id: str, user_id: str, read_at: datetime) -> None:
    """Отметка человека в канале выросла — разошлём аудитории вместе с соседними."""
    batch = _pending.setdefault(channel_id, {})
    if user_id not in batch or batch[user_id] < read_at:
        batch[user_id] = read_at
    if channel_id not in _tasks:
        _tasks[channel_id] = asyncio.get_running_loop().create_task(_flush_later(channel_id))


async def _flush_later(channel_id: str) -> None:
    try:
        await asyncio.sleep(FLUSH_SECONDS)
        await flush(channel_id)
    except Exception:  # noqa: BLE001 — рассылка не должна ронять сервер
        log.exception("read receipts flush failed for %s", channel_id)
    finally:
        _tasks.pop(channel_id, None)


async def flush(channel_id: str) -> None:
    from app.core.database import AsyncSessionLocal
    from app.ws.hub import manager

    batch = _pending.pop(channel_id, None)
    if not batch:
        return
    async with AsyncSessionLocal() as db:
        channel = await db.get(StarChannel, channel_id)
        star = await db.get(Star, channel.star_id) if channel else None
        if not channel or not star:
            return
        audience = await channel_audience(db, star, channel)
    if not audience:
        return
    await manager.broadcast_to_users(list(audience), {
        "type": "star_channel_reads",
        "channel_id": channel_id,
        "marks": {uid: at.isoformat() for uid, at in batch.items() if uid in audience},
    })
