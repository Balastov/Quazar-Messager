"""Автозапись по брони «Записывать встречу».

Сервер сам встречи не пишет — пишет браузер или приложение участника (app/core/recordings.py).
Поэтому во время брони с record, когда в комнате кто-то есть, а запись не идёт, сервер просит
приложение участника включить её (WS star_auto_record): сначала главного в комнате, потом остальных
по очереди — если приложение не включило запись за ASK_WAIT (старая версия, телефон без записи).

- Записывающий вышел — его часть сохраняется, следующую включит приложение другого участника.
- Кто-то нажал «Остановить» — до конца брони запись сама не включится (StarBooking.record_stopped).
- Встреча затянулась — автозапись останавливается через OVERTIME после конца брони.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import recordings, voice
from app.models.recording import RoomRecording
from app.models.star import StarBooking

log = logging.getLogger(__name__)

# Сколько ждём, что приложение включит запись, прежде чем попросить следующего.
ASK_WAIT = timedelta(seconds=15)
# Все в комнате уже не смогли — когда пробовать по кругу снова (кто-то обновил приложение).
RETRY_AFTER = timedelta(minutes=1)
OVERTIME = timedelta(minutes=30)

# booking_id -> (кого уже просили в этом круге, когда просили последний раз)
_asked: dict[str, tuple[set[str], datetime]] = {}


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def current(db: AsyncSession, channel_id: str, now: datetime | None = None) -> StarBooking | None:
    """Идущая сейчас бронь комнаты с «Записывать встречу», запись которой не останавливали."""
    now = now or _now()
    return (
        await db.execute(
            select(StarBooking).where(
                StarBooking.channel_id == channel_id, StarBooking.record.is_(True),
                StarBooking.record_stopped.is_(False), StarBooking.starts_at <= now, StarBooking.ends_at > now,
            ).order_by(StarBooking.starts_at)
        )
    ).scalars().first()


def people(channel_id: str) -> list[str]:
    """Кто может вести автозапись: участники Звезды в комнате (не гости), главный — первым."""
    inside = [p.user_id for p in voice.participants(channel_id) if not p.visitor and not voice.is_guest(p.user_id)]
    host = voice.host(channel_id)
    return ([host] if host in inside else []) + [uid for uid in inside if uid != host]


async def stopped_by_person(db: AsyncSession, channel_id: str) -> None:
    """Запись в комнате остановили кнопкой — до конца этой брони сама не включится."""
    booking = await current(db, channel_id)
    if booking:
        booking.record_stopped = True
        _asked.pop(booking.id, None)
        await db.commit()


async def part(db: AsyncSession, rec: RoomRecording) -> int:
    """Какая по счёту запись этой брони (уже сохранённые + эта)."""
    done = await db.scalar(
        select(func.count()).select_from(RoomRecording).where(
            RoomRecording.booking_id == rec.booking_id, RoomRecording.id != rec.id,
            RoomRecording.message_id.is_not(None),
        )
    )
    return (done or 0) + 1


async def tick(db: AsyncSession, now: datetime | None = None) -> int:
    from app.ws.hub import manager

    now = now or _now()
    done = 0
    running = (
        await db.execute(
            select(RoomRecording, StarBooking.ends_at)
            .outerjoin(StarBooking, StarBooking.id == RoomRecording.booking_id)
            .where(RoomRecording.status == "recording", RoomRecording.booking_id.is_not(None))
        )
    ).all()
    for rec, ends_at in running:
        if ends_at is None or now > ends_at + OVERTIME:
            await recordings.finish(db, rec, "booking over")
            done += 1

    due = (
        await db.execute(
            select(StarBooking).where(
                StarBooking.record.is_(True), StarBooking.record_stopped.is_(False),
                StarBooking.starts_at <= now, StarBooking.ends_at > now,
            )
        )
    ).scalars().all()
    live: set[str] = set()
    for booking in due:
        live.add(booking.id)
        order = people(booking.channel_id)
        if not order or await recordings.active(db, booking.channel_id):
            _asked.pop(booking.id, None)
            continue
        tried, last = _asked.get(booking.id, (set(), None))
        if last and now - last < ASK_WAIT:
            continue
        left = [uid for uid in order if uid not in tried]
        if not left:
            if now - last < RETRY_AFTER:
                continue
            tried, left = set(), order
        who = left[0]
        tried.add(who)
        _asked[booking.id] = (tried, now)
        await manager.send_to_user(who, {
            "type": "star_auto_record", "star_id": booking.star_id, "channel_id": booking.channel_id,
            "booking_id": booking.id, "title": booking.title,
        })
        log.info("auto record: asked %s for booking %s", who, booking.id)
        done += 1
    for key in set(_asked) - live:
        del _asked[key]
    return done


def reset_for_tests() -> None:
    _asked.clear()
