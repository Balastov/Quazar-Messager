"""Отложенная отправка и напоминания о сообщениях. Срабатывают в app.core.scheduler.

Отложенное сообщение шифруется клиентом сразу, при планировании: сервер его не читает и
в назначенное время просто превращает в обычное сообщение.
"""

from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import premium
from app.core.blocks import block_state, direct_peer
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.chat import Chat, ChatMember
from app.models.message import Message, MessageReminder, ScheduledMessage
from app.models.star import Star, StarChannel, StarMessage, StarMessageReminder
from app.models.user import User
from app.schemas.message import MAX_PAYLOAD_LENGTH, NotificationTarget
from app.ws.hub import manager

scheduled_router = APIRouter(prefix="/chats/{chat_id}/scheduled", tags=["scheduled"])
reminders_router = APIRouter(prefix="/reminders", tags=["reminders"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]

# Не раньше чем через столько — иначе это обычная отправка.
MIN_DELAY = timedelta(seconds=30)
MAX_DELAY = timedelta(days=365)
MAX_PENDING_PER_USER = 100


def pending_limit(user: User) -> int:
    """Отложенные сообщения и напоминания, ждущие отправки (в чатах и Звёздах отдельно) — по Premium."""
    return premium.limit(user, "scheduled")


async def pending_count(db: AsyncSession, user_id: str) -> int:
    """Всё, что ждёт своего часа: отложенные сообщения и напоминания — в чатах и в Звёздах."""
    from app.models.star import ScheduledStarMessage

    total = 0
    for model, column in ((ScheduledMessage, ScheduledMessage.sender_id), (ScheduledStarMessage, ScheduledStarMessage.sender_id),
                          (MessageReminder, MessageReminder.user_id), (StarMessageReminder, StarMessageReminder.user_id)):
        total += (await db.execute(select(func.count()).select_from(model).where(column == user_id))).scalar_one()
    return total


async def check_pending(db: AsyncSession, user: User) -> None:
    if await pending_count(db, user.id) >= pending_limit(user):
        raise HTTPException(status_code=429, detail=pending_limit_text(user))


def pending_limit_text(user: User) -> str:
    more = "" if premium.active(user) else f" С Quazar Premium — до {premium.LIMITS['scheduled'][1]}."
    return f"Отложить можно не больше {pending_limit(user)} сообщений и напоминаний сразу.{more}"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _check_time(at: datetime) -> datetime:
    if at.tzinfo is None:
        raise HTTPException(status_code=422, detail="Время нужно с часовым поясом")
    now = _now()
    if at < now + MIN_DELAY:
        raise HTTPException(status_code=422, detail="Время уже прошло или слишком близко")
    if at > now + MAX_DELAY:
        raise HTTPException(status_code=422, detail="Не дальше чем через год")
    return at


async def _assert_member(db: AsyncSession, chat_id: str, user_id: str) -> None:
    member = (
        await db.execute(
            select(ChatMember).where(ChatMember.chat_id == chat_id, ChatMember.user_id == user_id)
        )
    ).scalar_one_or_none()
    if not member:
        raise HTTPException(status_code=403, detail="Access denied")


# --- Отложенные сообщения ------------------------------------------------------


class ScheduleBody(BaseModel):
    payload: str = Field(min_length=1, max_length=MAX_PAYLOAD_LENGTH)
    send_at: datetime
    reply_to_id: str | None = None
    notification_mentions: list[NotificationTarget] = Field(default_factory=list, max_length=100)


class ScheduledOut(BaseModel):
    id: str
    chat_id: str
    payload: str
    reply_to_id: str | None
    send_at: datetime
    created_at: datetime

    model_config = {"from_attributes": True}


async def scheduled_changed(user_id: str, chat_id: str) -> None:
    """Список отложенных изменился — пусть все мои устройства перечитают."""
    await manager.send_to_user(user_id, {"type": "scheduled_changed", "chat_id": chat_id})


@scheduled_router.get("", response_model=list[ScheduledOut])
async def list_scheduled(chat_id: str, current_user: CurrentUser, db: Db):
    await _assert_member(db, chat_id, current_user.id)
    rows = await db.execute(
        select(ScheduledMessage)
        .where(ScheduledMessage.chat_id == chat_id, ScheduledMessage.sender_id == current_user.id)
        .order_by(ScheduledMessage.send_at)
    )
    return list(rows.scalars().all())


@scheduled_router.post("", response_model=ScheduledOut, status_code=status.HTTP_201_CREATED)
async def schedule_message(chat_id: str, body: ScheduleBody, current_user: CurrentUser, db: Db):
    await _assert_member(db, chat_id, current_user.id)
    if (await db.get(Chat, chat_id)).type == "news":
        raise HTTPException(status_code=403, detail="Новостной чат доступен только для чтения")
    send_at = _check_time(body.send_at)
    peer = await direct_peer(db, chat_id, current_user.id)
    if peer and (await block_state(db, current_user.id, peer))[0]:
        raise HTTPException(
            status_code=403, detail="Вы заблокировали пользователя — разблокируйте, чтобы писать"
        )
    await check_pending(db, current_user)
    if body.reply_to_id:
        reply = (
            await db.execute(
                select(Message.id).where(Message.id == body.reply_to_id, Message.chat_id == chat_id)
            )
        ).scalar_one_or_none()
        if not reply:
            raise HTTPException(status_code=422, detail="Сообщение для ответа не найдено")

    item = ScheduledMessage(
        chat_id=chat_id,
        sender_id=current_user.id,
        payload=body.payload,
        notification_mentions=body.notification_mentions,
        reply_to_id=body.reply_to_id,
        send_at=send_at,
    )
    db.add(item)
    await db.commit()
    await scheduled_changed(current_user.id, chat_id)
    return item


@scheduled_router.delete("/{scheduled_id}", status_code=status.HTTP_204_NO_CONTENT)
async def cancel_scheduled(chat_id: str, scheduled_id: str, current_user: CurrentUser, db: Db):
    result = await db.execute(
        delete(ScheduledMessage).where(
            ScheduledMessage.id == scheduled_id,
            ScheduledMessage.chat_id == chat_id,
            ScheduledMessage.sender_id == current_user.id,
        )
    )
    await db.commit()
    if not result.rowcount:
        raise HTTPException(status_code=404, detail="Уже отправлено или отменено")
    await scheduled_changed(current_user.id, chat_id)


# --- Напоминания ---------------------------------------------------------------
# Личные чаты (MessageReminder) и Спутники/чаты комнат (StarMessageReminder) — один список
# «Мои напоминания». Текст личного сообщения сервер не знает (E2E), текст Спутника — знает.

PREVIEW_LENGTH = 160


class ReminderBody(BaseModel):
    chat_id: str
    message_id: str
    remind_at: datetime


class StarReminderBody(BaseModel):
    star_id: str
    channel_id: str
    message_id: str
    remind_at: datetime


class ReminderOut(BaseModel):
    id: str
    # chat — личный или групповой чат; star — Спутник или чат комнаты.
    kind: str = "chat"
    chat_id: str | None = None
    star_id: str | None = None
    channel_id: str | None = None
    thread_id: str | None = None
    message_id: str
    remind_at: datetime
    # Только для Спутников: начало текста, «#канал», имя Звезды.
    preview: str | None = None
    place: str | None = None
    star_name: str | None = None


def preview(text: str | None) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= PREVIEW_LENGTH else text[: PREVIEW_LENGTH - 1] + "…"


def place_of(channel: StarChannel) -> str:
    return f"#{channel.name}" if channel.kind == "satellite" else channel.name


def _chat_out(row: MessageReminder) -> ReminderOut:
    return ReminderOut(id=row.id, chat_id=row.chat_id, message_id=row.message_id, remind_at=row.remind_at)


async def reminders_changed(user_id: str) -> None:
    """Список напоминаний изменился — пусть все мои устройства перечитают."""
    await manager.send_to_user(user_id, {"type": "reminders_changed"})


@reminders_router.get("", response_model=list[ReminderOut])
async def list_reminders(current_user: CurrentUser, db: Db):
    chat_rows = (
        await db.execute(select(MessageReminder).where(MessageReminder.user_id == current_user.id))
    ).scalars().all()
    star_rows = (
        await db.execute(
            select(StarMessageReminder, StarMessage, StarChannel, Star.name)
            .join(StarMessage, StarMessage.id == StarMessageReminder.message_id)
            .join(StarChannel, StarChannel.id == StarMessageReminder.channel_id)
            .join(Star, Star.id == StarMessageReminder.star_id)
            .where(StarMessageReminder.user_id == current_user.id)
        )
    ).all()
    out = [_chat_out(row) for row in chat_rows] + [
        ReminderOut(
            id=row.id,
            kind="star",
            star_id=row.star_id,
            channel_id=row.channel_id,
            thread_id=message.thread_id,
            message_id=row.message_id,
            remind_at=row.remind_at,
            preview=preview(message.text),
            place=place_of(channel),
            star_name=star_name,
        )
        for row, message, channel, star_name in star_rows
    ]
    return sorted(out, key=lambda r: (r.remind_at, r.id))


@reminders_router.post("", response_model=ReminderOut, status_code=status.HTTP_201_CREATED)
async def set_reminder(body: ReminderBody, current_user: CurrentUser, db: Db):
    """Напомнить о сообщении; повторно на то же сообщение — переставить время."""
    await _assert_member(db, body.chat_id, current_user.id)
    remind_at = _check_time(body.remind_at)
    message = (
        await db.execute(
            select(Message.id).where(Message.id == body.message_id, Message.chat_id == body.chat_id)
        )
    ).scalar_one_or_none()
    if not message:
        raise HTTPException(status_code=404, detail="Сообщение не найдено")
    existing = (await db.execute(select(MessageReminder.id).where(
        MessageReminder.user_id == current_user.id, MessageReminder.message_id == body.message_id))).first()
    if not existing:
        await check_pending(db, current_user)
    row = (
        await db.execute(
            insert(MessageReminder)
            .values(
                user_id=current_user.id,
                chat_id=body.chat_id,
                message_id=body.message_id,
                remind_at=remind_at,
            )
            .on_conflict_do_update(
                index_elements=[MessageReminder.user_id, MessageReminder.message_id],
                set_={"remind_at": remind_at},
            )
            .returning(MessageReminder)
        )
    ).scalar_one()
    out = _chat_out(row)
    await db.commit()
    await reminders_changed(current_user.id)
    return out


@reminders_router.post("/star", response_model=ReminderOut, status_code=status.HTTP_201_CREATED)
async def set_star_reminder(body: StarReminderBody, current_user: CurrentUser, db: Db):
    """Напомнить о сообщении Спутника или чата комнаты. Повторно — переставить время."""
    from app.api.stars import _chat, _star_message

    remind_at = _check_time(body.remind_at)
    star, _, channel = await _chat(db, body.star_id, body.channel_id, current_user.id)
    message = await _star_message(db, body.star_id, body.channel_id, body.message_id)
    existing = (await db.execute(select(StarMessageReminder.id).where(
        StarMessageReminder.user_id == current_user.id, StarMessageReminder.message_id == body.message_id))).first()
    if not existing:
        await check_pending(db, current_user)
    row = (
        await db.execute(
            insert(StarMessageReminder)
            .values(
                user_id=current_user.id,
                star_id=body.star_id,
                channel_id=body.channel_id,
                message_id=body.message_id,
                remind_at=remind_at,
            )
            .on_conflict_do_update(
                index_elements=[StarMessageReminder.user_id, StarMessageReminder.message_id],
                set_={"remind_at": remind_at, "star_id": body.star_id},
            )
            .returning(StarMessageReminder)
        )
    ).scalar_one()
    out = ReminderOut(
        id=row.id,
        kind="star",
        star_id=row.star_id,
        channel_id=row.channel_id,
        thread_id=message.thread_id,
        message_id=row.message_id,
        remind_at=row.remind_at,
        preview=preview(message.text),
        place=place_of(channel),
        star_name=star.name,
    )
    await db.commit()
    await reminders_changed(current_user.id)
    return out


@reminders_router.delete("/{reminder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def cancel_reminder(reminder_id: str, current_user: CurrentUser, db: Db):
    removed = 0
    for model in (MessageReminder, StarMessageReminder):
        result = await db.execute(
            delete(model).where(model.id == reminder_id, model.user_id == current_user.id)
        )
        removed += result.rowcount or 0
    await db.commit()
    if not removed:
        raise HTTPException(status_code=404, detail="Напоминание не найдено")
    await reminders_changed(current_user.id)
