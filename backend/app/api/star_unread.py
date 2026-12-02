"""Непрочитанное в Звёздах: счётчики при запуске и отметка «прочитано до» для всех устройств."""
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.stars import _chat
from app.core import star_unread
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.user import User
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
async def list_unread(current_user: CurrentUser, db: Db):
    """Непрочитанное во всех моих Звёздах — только каналы, где оно есть."""
    return [ChannelUnreadOut(**vars(u)) for u in await star_unread.unread_for(db, current_user.id)]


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
    return ReadOut(read_at=read_at)
