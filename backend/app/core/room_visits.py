"""История посещений комнат: вход, выход и чем закончился визит.

Пишется из вебхуков LiveKit (app/core/voice.py). Визит открывается при participant_joined и
закрывается при participant_left / participant_connection_aborted — причину выхода LiveKit
присылает в participant.disconnect_reason. Выход, который сервер не увидел (бэкенд или голосовой
сервер перезапускались, вебхук потерялся), закрывается сам: при восстановлении реестра после
перезапуска и фоновой сверкой с реестром — с пометкой, что время выхода примерное.

Ошибка записи не ломает голос: только предупреждение в лог.
"""
from __future__ import annotations

import logging
import time
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.room_visit import RoomVisit
from app.models.star import StarChannel

log = logging.getLogger(__name__)

# Код → как его показать. Порядок не важен.
REASONS = {
    "left": "Вышел: кнопкой или закрыл окно",
    "aborted": "Связь оборвалась",
    "removed": "Выведен из комнаты",
    "room_closed": "Комната закрыта",
    "voice_restart": "Голосовой сервер перезапускался",
    "server_restart": "Вышел, пока сервер перезапускался — время выхода примерное",
    "lost": "Выход не дошёл до сервера — визит закрыт автоматически, время примерное",
}

# participant.disconnect_reason в LiveKit: строкой (protojson) или числом.
_LIVEKIT = [
    "UNKNOWN_REASON", "CLIENT_INITIATED", "DUPLICATE_IDENTITY", "SERVER_SHUTDOWN", "PARTICIPANT_REMOVED",
    "ROOM_DELETED", "STATE_MISMATCH", "JOIN_FAILURE", "MIGRATION", "SIGNAL_CLOSE", "ROOM_CLOSED",
    "USER_UNAVAILABLE", "USER_REJECTED", "SIP_TRUNK_FAILURE", "CONNECTION_TIMEOUT", "MEDIA_FAILURE",
]
_BY_LIVEKIT = {
    "UNKNOWN_REASON": "left",
    "CLIENT_INITIATED": "left",
    "SERVER_SHUTDOWN": "voice_restart",
    "PARTICIPANT_REMOVED": "removed",
    "ROOM_DELETED": "room_closed",
    "ROOM_CLOSED": "room_closed",
}
# Тот же человек зашёл заново (другая вкладка, переподключение): прежнее подключение LiveKit
# закрывает с этой причиной — визит продолжается.
DUPLICATE = "DUPLICATE_IDENTITY"

# Открытый визит, которого нет в реестре дольше этого, — выход потерялся.
LOST_AFTER_SEC = 120
SWEEP_EVERY_SEC = 60
_last_sweep = float("-inf")
_last_cleanup = float("-inf")


def now() -> datetime:
    return datetime.now(timezone.utc)


def label(reason: str | None) -> str:
    return REASONS.get(reason or "", reason or "")


def livekit_reason(raw) -> str | None:
    """Название причины LiveKit (CLIENT_INITIATED…) из строки или числа; None — не прислали."""
    if raw is None or raw == "":
        return None
    if isinstance(raw, int) or (isinstance(raw, str) and raw.isdigit()):
        index = int(raw)
        return _LIVEKIT[index] if 0 <= index < len(_LIVEKIT) else str(raw)
    return str(raw)[:40]


def departure(event_kind: str, raw_reason) -> tuple[str, str | None]:
    """Код причины выхода и причина LiveKit как есть."""
    detail = livekit_reason(raw_reason)
    if event_kind == "participant_connection_aborted":
        return "aborted", detail
    if detail is None:
        return "left", None
    return _BY_LIVEKIT.get(detail, "aborted"), detail


async def opened(db: AsyncSession, *, star_id: str, channel_id: str, identity: str, user_id: str | None,
                 guest_name: str | None = None, visitor: bool = False, at: datetime | None = None) -> None:
    """Вошёл в комнату. Уже есть открытый визит (переподключение) — он продолжается."""
    from app.core import guide, recordings

    try:
        await recordings.on_attendee_joined(db, channel_id, identity, user_id, guest_name)
        existing = (await db.execute(select(RoomVisit.id).where(
            RoomVisit.channel_id == channel_id, RoomVisit.identity == identity, RoomVisit.left_at.is_(None),
        ).limit(1))).scalar_one_or_none()
        if existing:
            return
        name = (await db.execute(select(StarChannel.name).where(StarChannel.id == channel_id))).scalar_one_or_none()
        db.add(RoomVisit(star_id=star_id, channel_id=channel_id, channel_name=(name or "")[:100], identity=identity[:80],
                         user_id=user_id, guest_name=(guest_name or None) and guest_name[:80], visitor=visitor,
                         person_id=await guide.person_id_of(db, identity),
                         joined_at=at or now()))
        await db.commit()
    except Exception:  # noqa: BLE001 — история не должна ломать голос
        await db.rollback()
        log.exception("room visits: failed to open %s in %s", identity, channel_id)


async def closed(db: AsyncSession, channel_id: str, identity: str | None, reason: str,
                 detail: str | None = None, at: datetime | None = None) -> int:
    """Вышел (identity=None — все открытые визиты комнаты)."""
    try:
        query = update(RoomVisit).where(RoomVisit.channel_id == channel_id, RoomVisit.left_at.is_(None))
        if identity is not None:
            query = query.where(RoomVisit.identity == identity)
        result = await db.execute(query.values(left_at=at or now(), end_reason=reason, end_detail=detail))
        await db.commit()
        return result.rowcount
    except Exception:  # noqa: BLE001
        await db.rollback()
        log.exception("room visits: failed to close %s in %s", identity, channel_id)
        return 0


async def reconcile(db: AsyncSession, present: dict, reason: str, *, older_than: datetime | None = None) -> int:
    """Сверка с реестром «кто в комнате»: present — {(channel_id, identity): (star_id, VoiceParticipant)}.

    Открытые визиты тех, кого в реестре нет, закрываются с причиной reason (older_than — только
    открытые раньше этого момента: только что вошедший мог ещё не попасть в реестр). Тем, кто в
    реестре есть, а визита нет (вошли, пока бэкенд перезапускался), визит открывается.
    """
    rows = (await db.execute(select(RoomVisit.id, RoomVisit.channel_id, RoomVisit.identity, RoomVisit.joined_at)
                             .where(RoomVisit.left_at.is_(None)))).all()
    stale = [vid for vid, channel_id, identity, joined in rows
             if (channel_id, identity) not in present and (older_than is None or joined < older_than)]
    if stale:
        await db.execute(update(RoomVisit).where(RoomVisit.id.in_(stale))
                         .values(left_at=now(), end_reason=reason, end_detail=None))
        await db.commit()
    for (channel_id, identity), (star_id, person) in present.items():
        await opened(db, star_id=star_id, channel_id=channel_id, identity=identity,
                     user_id=None if identity.startswith("guest-") else identity, guest_name=person.guest_name,
                     visitor=person.visitor, at=person.joined_at)
    return len(stale)


async def sweep(db: AsyncSession) -> int:
    """Планировщик: раз в минуту закрыть визиты, выход из которых потерялся; раз в час — старше срока хранения."""
    global _last_sweep, _last_cleanup
    from app.core import voice

    closed_count = 0
    moment = time.monotonic()
    if voice.restored and moment - _last_sweep >= SWEEP_EVERY_SEC:
        _last_sweep = moment
        closed_count = await reconcile(db, voice.present(), "lost",
                                       older_than=now() - timedelta(seconds=LOST_AFTER_SEC))
    if moment - _last_cleanup >= 3600:
        _last_cleanup = moment
        await db.execute(delete(RoomVisit).where(RoomVisit.joined_at < now() - timedelta(days=settings.ROOM_VISITS_DAYS)))
        await db.commit()
    return closed_count


def reset_for_tests() -> None:
    global _last_sweep, _last_cleanup
    _last_sweep = float("-inf")
    _last_cleanup = float("-inf")
