"""Непрочитанное в Звёздах: счётчики при запуске и отметка «прочитано до» для всех устройств."""
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.stars import _chat, _star_message, _user_out
from app.core import pseudonyms, read_receipts, star_unread
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.star import Star
from app.models.user import User
from app.schemas.star import StarUserOut
from app.ws.hub import manager

router = APIRouter(prefix="/stars", tags=["stars"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]


class ChannelUnreadOut(BaseModel):
    star_id: str
    channel_id: str
    count: int
    mentions: int


@router.get("/unread", response_model=list[ChannelUnreadOut])
async def list_unread(current_user: CurrentUser, db: Db, with_guide: Annotated[bool, Query(alias="guide")] = False):
    """Непрочитанное во всех моих Звёздах — только каналы, где оно есть."""
    return [ChannelUnreadOut(**vars(u)) for u in await star_unread.unread_for(db, current_user.id, with_guide=with_guide)]


class ReadBody(BaseModel):
    # Время последнего прочитанного сообщения; нет — «всё, что есть сейчас».
    at: datetime | None = None


class ReadOut(BaseModel):
    read_at: datetime


@router.post("/{star_id}/channels/{channel_id}/read", response_model=ReadOut)
async def mark_read(star_id: str, channel_id: str, body: ReadBody, current_user: CurrentUser, db: Db):
    """Прочитал Спутник или чат комнаты: отметка общая для всех устройств, остальным — событие."""
    await _chat(db, star_id, channel_id, current_user.id)
    read_at = await star_unread.mark_read(db, current_user.id, channel_id, body.at)
    await manager.send_to_user(current_user.id, {
        "type": "star_channel_read", "star_id": star_id, "channel_id": channel_id, "read_at": read_at.isoformat(),
    })
    # Остальным — для «кто прочитал» (пачкой, см. read_receipts).
    read_receipts.announce(channel_id, current_user.id, read_at)
    return ReadOut(read_at=read_at)


# --- Кто прочитал ----------------------------------------------------------------------------


async def _home_star(db: AsyncSession, star: Star, channel_star_id: str) -> Star:
    """Общий Спутник: аудитория считается от Звезды-хозяина."""
    if channel_star_id == star.id:
        return star
    return await db.get(Star, channel_star_id) or star


class ChannelReadsOut(BaseModel):
    # Кто может читать ленту (id) и до какого момента прочитал каждый, у кого есть отметка.
    audience: list[str]
    marks: dict[str, datetime]


@router.get("/{star_id}/channels/{channel_id}/reads", response_model=ChannelReadsOut)
async def channel_reads(star_id: str, channel_id: str, current_user: CurrentUser, db: Db, response: Response):
    """Отметки «прочитано до» всех, кто видит канал: по ним клиент считает «прочитали N из M»."""
    star, _, channel = await _chat(db, star_id, channel_id, current_user.id)
    home = await _home_star(db, star, channel.star_id)
    audience = await read_receipts.channel_audience(db, home, channel)
    marks = await read_receipts.channel_marks(db, channel.id, audience)
    response.headers["Cache-Control"] = "no-store"
    return ChannelReadsOut(audience=sorted(audience), marks=marks)


class ReadersOut(BaseModel):
    read: list[StarUserOut]
    unread: list[StarUserOut]


@router.get("/{star_id}/channels/{channel_id}/messages/{message_id}/readers", response_model=ReadersOut)
async def message_readers(
    star_id: str, channel_id: str, message_id: str, current_user: CurrentUser, db: Db, response: Response
):
    """Кто прочитал сообщение и кто ещё нет — всем, кто видит канал. Без времени: отметка одна на канал."""
    star, _, channel = await _chat(db, star_id, channel_id, current_user.id)
    message = await _star_message(db, star_id, channel_id, message_id)
    home = await _home_star(db, star, channel.star_id)
    read_ids, unread_ids = await read_receipts.readers(db, home, channel, message)
    users = {
        u.id: u for u in (await db.execute(select(User).where(User.id.in_(read_ids + unread_ids)))).scalars()
    }
    response.headers["Cache-Control"] = "no-store"
    return await pseudonyms.in_star(db, star_id, ReadersOut(
        read=[_user_out(users[uid]) for uid in read_ids if uid in users],
        unread=[_user_out(users[uid]) for uid in unread_ids if uid in users],
    ))
