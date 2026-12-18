"""Закрытые встречи: запись встречи и итоги видят только участники.

Запись (RoomRecording.hidden): включивший запись, люди из списка «Участники» записи (его можно поправить
в «Изменить запись»), владелец Звезды и администратор Квазара. Модераторы и админы Звезды — только если
сами участники. Остальные видят в чате карточку «Закрытая встреча» без названия, участников, файлов,
расшифровок и итогов; файлы, расшифровки, итоги, Звездочёт и агенты им тоже не отдают.

Итоги комнаты без записи (RoomMeetingRecap.hidden): автор итогов, организатор и участники брони,
владелец Звезды и администратор Квазара.

В тексте сообщений закрытой встречи нет ничего лишнего («Закрытая запись встречи», «Итоги закрытой
встречи»): текст уходит в push, ботам, в поиск и цитаты. Настоящие итоги открываются из карточки.
"""

from __future__ import annotations

from sqlalchemy import exists, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.models.meeting_recap import RoomMeetingRecap
from app.models.recording import RecordingParticipant, RoomRecording
from app.models.star import StarBooking, StarMember
from app.models.user import User

HIDDEN_RECORDING_TEXT = "Закрытая запись встречи"
HIDDEN_RECAP_TEXT = "Итоги закрытой встречи"


async def sees_everything(db: AsyncSession, star_id: str, user_id: str | None) -> bool:
    """Владелец Звезды и администратор Квазара видят и закрытые встречи."""
    if not user_id:
        return False
    if await db.scalar(select(User.is_superuser).where(User.id == user_id)):
        return True
    role = await db.scalar(select(StarMember.role).where(StarMember.star_id == star_id, StarMember.user_id == user_id))
    return role == "owner"


def _attended(user_id: str) -> ColumnElement[bool]:
    return or_(
        RoomRecording.started_by == user_id,
        exists().where(RecordingParticipant.recording_id == RoomRecording.id, RecordingParticipant.user_id == user_id),
    )


async def recording_filter(db: AsyncSession, star_id: str, user_id: str | None) -> ColumnElement[bool]:
    """Условие для запросов по RoomRecording: какие записи этой Звезды человек может видеть."""
    if await sees_everything(db, star_id, user_id):
        return true()
    if not user_id:
        return RoomRecording.hidden.is_(False)
    return or_(RoomRecording.hidden.is_(False), _attended(user_id))


async def visible_recording_ids(db: AsyncSession, star_id: str, ids: list[str], user_id: str | None) -> set[str]:
    """Из этих записей — те, что человек видит целиком (открытые и закрытые, где он участник)."""
    if not ids:
        return set()
    query = select(RoomRecording.id).where(RoomRecording.id.in_(ids))
    return set(await db.scalars(query.where(await recording_filter(db, star_id, user_id))))


async def can_view_recording(db: AsyncSession, rec: RoomRecording, user_id: str | None) -> bool:
    if not rec.hidden:
        return True
    return bool(await visible_recording_ids(db, rec.star_id, [rec.id], user_id))


async def hidden_file_ids(db: AsyncSession, star_id: str, user_id: str | None) -> set[str]:
    """Видео и звук закрытых записей Звезды, которые этому человеку не положены."""
    if await sees_everything(db, star_id, user_id):
        return set()
    query = select(RoomRecording.video_file_id, RoomRecording.audio_file_id).where(
        RoomRecording.star_id == star_id, RoomRecording.hidden.is_(True),
    )
    if user_id:
        query = query.where(~_attended(user_id))
    rows = await db.execute(query)
    return {fid for pair in rows.all() for fid in pair}


def room_recap_people(recap: RoomMeetingRecap, booking: StarBooking | None) -> set[str]:
    people = {recap.created_by} if recap.created_by else set()
    if booking is not None:
        if booking.created_by:
            people.add(booking.created_by)
        people.update(str(uid) for uid in booking.attendees or [])
    return people


async def can_view_room_recap(db: AsyncSession, star_id: str, recap: RoomMeetingRecap,
                              booking: StarBooking | None, user_id: str | None) -> bool:
    if not recap.hidden:
        return True
    if user_id and user_id in room_recap_people(recap, booking):
        return True
    return await sees_everything(db, star_id, user_id)


async def visible_room_recaps(db: AsyncSession, star_id: str, recaps: list[RoomMeetingRecap],
                              user_id: str | None) -> set[tuple[str, str]]:
    """(room_id, id) итогов комнат, которые человек видит."""
    hidden = [r for r in recaps if r.hidden]
    visible = {(r.room_id, r.id) for r in recaps if not r.hidden}
    if not hidden:
        return visible
    if await sees_everything(db, star_id, user_id):
        return visible | {(r.room_id, r.id) for r in hidden}
    booking_ids = {r.booking_id for r in hidden if r.booking_id}
    bookings = {b.id: b for b in await db.scalars(select(StarBooking).where(StarBooking.id.in_(booking_ids)))} \
        if booking_ids else {}
    return visible | {
        (r.room_id, r.id) for r in hidden
        if user_id and user_id in room_recap_people(r, bookings.get(r.booking_id or ""))
    }


async def can_hide_recording(db: AsyncSession, rec: RoomRecording, user_id: str | None) -> bool:
    """Закрыть или открыть запись: включивший, модератор-участник, владелец Звезды, администратор Квазара."""
    from app.core import recordings

    if not user_id or not await can_view_recording(db, rec, user_id):
        return False
    return await recordings.can_manage(db, rec, user_id) or await sees_everything(db, rec.star_id, user_id)
