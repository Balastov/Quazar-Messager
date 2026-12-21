"""Запись встреч в комнатах рабочих Звёзд: включить, принять куски видео и звука, остановить.

Подробности — app/core/recordings.py.
"""

from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.star_files import _quota, _used
from app.api.stars import _chat, _forbid, _load_viewer
from app.core import auto_record, meeting_privacy, recording_tracks, recordings, room_chat, star_files
from app.core import stars as rules
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.recording import RecordingParticipant, RoomRecording
from app.models.star import StarChannel, StarMember, StarMessage
from app.models.user import User
from app.schemas.star import RecordingOut

router = APIRouter(prefix="/stars", tags=["recordings"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]

VIDEO_MIMES = {"video/webm", "video/mp4"}
AUDIO_MIMES = {"audio/webm", "audio/mp4", "audio/ogg"}


class StartRecording(BaseModel):
    # Подпись для имён файлов в местном времени («21.11 14:00»).
    label: str = Field(default="", max_length=40)
    video_mime: str = "video/webm"
    audio_mime: str = "audio/webm"
    # Включает само приложение по брони «Записывать встречу» (app/core/auto_record.py).
    booking_id: str | None = Field(default=None, max_length=36)


class StartRecordingOut(BaseModel):
    id: str


class MetadataParticipant(BaseModel):
    id: str | None = Field(default=None, min_length=1, max_length=36)
    user_id: str | None = Field(default=None, min_length=1, max_length=36)
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class RecordingMetadata(BaseModel):
    version: int = Field(ge=0)
    title: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]
    participants: list[MetadataParticipant] = Field(max_length=500)


@router.post("/{star_id}/planets/{channel_id}/recording", response_model=StartRecordingOut, status_code=201)
async def start_recording(star_id: str, channel_id: str, body: StartRecording, current_user: CurrentUser, db: Db):
    star, me, channel = await _chat(db, star_id, channel_id, current_user.id)
    if channel.kind != "planet":
        raise HTTPException(status_code=400, detail="Записывать можно только встречи в комнатах")
    if star.kind != "work":
        raise _forbid("Записывать встречи можно в комнатах рабочих Звёзд")
    booking = await auto_record.current(db, channel_id) if body.booking_id else None
    if body.booking_id and (booking is None or booking.id != body.booking_id):
        raise HTTPException(status_code=409, detail="Запись по брони сейчас не нужна: бронь закончилась или запись остановили")
    if booking is not None:
        # По брони запись включает приложение любого участника Звезды в комнате: так решил автор брони.
        if me.role == "visitor" or not room_chat.has_chat(channel):
            raise _forbid("Включить запись по брони могут участники Звезды")
    elif not recordings.can_record(star, me, channel):
        raise _forbid("Включить запись могут модераторы и главный в комнате")
    if not recordings.inside(channel_id, current_user.id):
        raise HTTPException(status_code=409, detail="Сначала войдите в Комнату")
    separate_tracks = me.role != "visitor" and await recording_tracks.enabled(db)
    if separate_tracks:
        # У RoomRecording уже есть отдельная запись статуса. Пока она
        # создаётся, блокировка Комнаты не даст начать вторую запись.
        await db.scalar(select(StarChannel.id).where(StarChannel.id == channel_id).with_for_update())
    if await recordings.active(db, channel_id):
        raise HTTPException(status_code=409, detail="В комнате уже идёт запись")
    try:
        star_files.ensure_free_space()
    except star_files.StorageFull:
        raise HTTPException(status_code=507, detail="На сервере закончилось место — запись не начнётся") from None
    unlimited = current_user.is_superuser or bool(
        (await db.execute(select(User.is_superuser).where(User.id == star.owner_id))).scalar_one_or_none()
    )
    if not unlimited and await _used(db, star_id) + recordings.MIN_QUOTA_LEFT > _quota(await db.get(User, star.owner_id)):
        raise HTTPException(status_code=507, detail="В Звезде почти не осталось места под файлы — удалите старые")
    rec = RoomRecording(
        star_id=star_id, channel_id=channel_id, started_by=current_user.id, label=body.label.strip(),
        video_mime=body.video_mime if body.video_mime in VIDEO_MIMES else "video/webm",
        audio_mime=body.audio_mime if body.audio_mime in AUDIO_MIMES else "audio/webm",
        booking_id=booking.id if booking is not None else None,
    )
    db.add(rec)
    await db.flush()
    await recordings.capture_present(db, rec)
    recording_id = rec.id
    for kind in recordings.KINDS:
        star_files.file_path(recordings.file_id(rec, kind)).touch()
    await recordings.set_flag(star_id, channel_id, current_user.id, True)
    try:
        if separate_tracks and recordings.inside(channel_id, current_user.id):
            await recording_tracks.start_capture(db, rec)
            if not recordings.inside(channel_id, current_user.id):
                await db.flush()
                await recording_tracks.stop_capture(db, rec.id)
        await db.commit()
    except BaseException:
        # Отмена запроса или сбой БД не оставляют фонового рекордера без записи.
        await db.rollback()
        await recording_tracks.abort_capture(recording_id)
        await recordings.set_flag(star_id, channel_id, current_user.id, False)
        raise
    return StartRecordingOut(id=rec.id)


async def _own_recording(db: AsyncSession, star_id: str, rec_id: str, user_id: str) -> RoomRecording:
    rec = (
        await db.execute(select(RoomRecording).where(RoomRecording.id == rec_id).with_for_update())
    ).scalar_one_or_none()
    if not rec or rec.star_id != star_id or rec.started_by != user_id:
        raise HTTPException(status_code=404, detail="Запись не найдена")
    return rec


@router.put("/{star_id}/recordings/{rec_id}/metadata", response_model=RecordingOut)
async def update_metadata(star_id: str, rec_id: str, body: RecordingMetadata, current_user: CurrentUser, db: Db):
    from app.api.stars import _broadcast, _recordings_out

    rec = await db.scalar(select(RoomRecording).where(RoomRecording.id == rec_id)
                          .with_for_update().execution_options(populate_existing=True))
    if not rec or rec.star_id != star_id or not rec.message_id or rec.status not in ("finished", "expired"):
        raise HTTPException(status_code=404, detail="Запись не найдена")
    _, me, _ = await _chat(db, star_id, rec.channel_id, current_user.id)
    if not await meeting_privacy.can_view_recording(db, rec, current_user.id):
        raise HTTPException(status_code=404, detail="Запись не найдена")
    if rec.started_by != current_user.id and not rules.is_staff(me.role):
        raise _forbid("Изменить чужую запись может модератор Звезды")
    message = await db.get(StarMessage, rec.message_id)
    if message is None or message.kind != "recording" or message.ref_id != rec.id:
        raise HTTPException(status_code=404, detail="Запись не найдена")
    if body.version != rec.metadata_version:
        raise HTTPException(status_code=409, detail="Запись уже изменена. Обновите её и повторите")
    existing = {p.id: p for p in await db.scalars(select(RecordingParticipant).where(
        RecordingParticipant.recording_id == rec.id))}
    members = {u.id: u for u in await db.scalars(select(User).join(StarMember, StarMember.user_id == User.id)
                                              .where(StarMember.star_id == star_id))}
    kept, identities = set(), set()
    for item in body.participants:
        person = existing.get(item.id) if item.id else None
        if item.id and (person is None or item.id in kept):
            raise HTTPException(status_code=422, detail="Неизвестный или повторяющийся участник записи")
        if person is not None and person.user_id != item.user_id:
            raise HTTPException(status_code=422, detail="Нельзя менять аккаунт участника записи")
        if item.user_id:
            user = members.get(item.user_id)
            if user is None and (person is None or person.name != item.name):
                raise HTTPException(status_code=422, detail="Пользователь не состоит в Звезде")
            name = user.display_name[:100] if user else person.name
            identity = item.user_id
        else:
            name = item.name
            identity = person.identity if person else f"manual-{uuid4()}"
        if identity in identities:
            raise HTTPException(status_code=422, detail="Участник указан несколько раз")
        identities.add(identity)
        if person is None:
            # Preserve stable IDs even if a member is submitted without their existing participant ID.
            person = next((p for p in existing.values() if p.identity == identity), None)
        if person is None:
            person = RecordingParticipant(id=str(uuid4()), recording_id=rec.id, identity=identity,
                                          user_id=item.user_id, name=name)
            db.add(person)
        else:
            person.name = name
        kept.add(person.id)
    for pid, person in existing.items():
        if pid not in kept:
            await db.delete(person)
    rec.title = body.title
    rec.metadata_version += 1
    await db.commit()
    await _broadcast_recording(db, rec)
    out = (await _recordings_out(db, [rec.id], current_user.id))[rec.id]
    if out.locked:
        # Себя убрали из участников закрытой встречи — запись больше не видна.
        raise HTTPException(status_code=404, detail="Запись не найдена")
    return out


async def _broadcast_recording(db: AsyncSession, rec: RoomRecording) -> None:
    """Карточка записи у всех: закрытую — заглушкой, участники дозапрашивают её сами (GET …/recordings/{id})."""
    from app.api.stars import _broadcast, _recordings_out

    out = (await _recordings_out(db, [rec.id]))[rec.id]
    await _broadcast(db, rec.star_id, {"type": "star_recording", "channel_id": rec.channel_id,
                                       "message_id": rec.message_id, "recording": out.model_dump(mode="json")})


async def _visible_recording(db: AsyncSession, star_id: str, rec_id: str, user_id: str, *, lock: bool = False) -> RoomRecording:
    query = select(RoomRecording).where(RoomRecording.id == rec_id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    rec = await db.scalar(query)
    if not rec or rec.star_id != star_id or not rec.message_id:
        raise HTTPException(status_code=404, detail="Запись не найдена")
    await _chat(db, star_id, rec.channel_id, user_id)
    if not await meeting_privacy.can_view_recording(db, rec, user_id):
        raise HTTPException(status_code=404, detail="Запись не найдена")
    return rec


@router.get("/{star_id}/recordings/{rec_id}", response_model=RecordingOut)
async def get_recording(star_id: str, rec_id: str, current_user: CurrentUser, db: Db):
    """Карточка записи для этого человека: закрытая встреча — целиком, если он её участник."""
    from app.api.stars import _recordings_out

    rec = await _visible_recording(db, star_id, rec_id, current_user.id)
    return (await _recordings_out(db, [rec.id], current_user.id))[rec.id]


class RecordingPrivacy(BaseModel):
    hidden: bool


@router.put("/{star_id}/recordings/{rec_id}/hidden", response_model=RecordingOut)
async def set_recording_hidden(star_id: str, rec_id: str, body: RecordingPrivacy, current_user: CurrentUser, db: Db):
    """Закрыть встречу (запись, расшифровки и итоги видят только участники, владелец Звезды и администратор
    Квазара) или открыть её снова. Может включивший запись, модератор-участник, владелец, администратор Квазара."""
    from app.api.meeting_recaps import sync_publication
    from app.api.stars import _recordings_out, publish_star_message_edit
    from app.models.meeting_recap import MeetingRecap

    rec = await _visible_recording(db, star_id, rec_id, current_user.id, lock=True)
    if not await meeting_privacy.can_hide_recording(db, rec, current_user.id):
        raise _forbid("Закрыть встречу может включивший запись, владелец Звезды или модератор — участник встречи")
    edited = None
    if rec.hidden != body.hidden:
        rec.hidden = body.hidden
        message = await db.get(StarMessage, rec.message_id)
        if message is not None and message.kind == "recording":
            message.text = meeting_privacy.HIDDEN_RECORDING_TEXT if body.hidden else await recordings.message_text(db, rec)
        edited = await sync_publication(db, star_id, await db.get(MeetingRecap, rec.id), body.hidden)
        await db.commit()
        await _broadcast_recording(db, rec)
        if edited is not None:
            await publish_star_message_edit(db, star_id, edited)
    return (await _recordings_out(db, [rec.id], current_user.id))[rec.id]


@router.put("/{star_id}/recordings/{rec_id}/{kind}", status_code=status.HTTP_204_NO_CONTENT)
async def upload_chunk(
    star_id: str,
    rec_id: str,
    kind: Literal["video", "audio"],
    request: Request,
    current_user: CurrentUser,
    db: Db,
    seq: int = Query(ge=0, le=1_000_000),
):
    """Кусок записи (сырое тело). Куски идут по порядку; повтор уже принятого — не ошибка."""
    data = await request.body()
    if len(data) > recordings.MAX_CHUNK_BYTES:
        raise HTTPException(status_code=413, detail="Слишком большой кусок записи")
    rec = await _own_recording(db, star_id, rec_id, current_user.id)
    if rec.status != "recording":
        raise HTTPException(status_code=409, detail=_stopped_text(rec, current_user.id))
    if not data:
        return Response(status_code=204)
    try:
        star_files.ensure_free_space()
    except star_files.StorageFull:
        await recordings.finish(db, rec, "storage")
        raise HTTPException(status_code=507, detail="На сервере закончилось место — запись остановлена и сохранена") from None
    try:
        result = await recordings.append_chunk(db, rec, kind, seq, data)
    except ValueError:
        await recordings.finish(db, rec, "limit")
        raise HTTPException(status_code=413, detail="Запись достигла предела размера — она остановлена и сохранена") from None
    if result not in ("ok", "dup"):
        raise HTTPException(status_code=409, detail={"expected": int(result)})
    return Response(status_code=204)


def _stopped_text(rec: RoomRecording, user_id: str) -> str:
    """Почему включивший больше не может дописывать запись."""
    if rec.stopped_by and rec.stopped_by != user_id:
        return "Запись остановил модератор — то, что успело записаться, сохранено в чате комнаты"
    return "Запись уже остановлена"


async def _stop(db: AsyncSession, star_id: str, rec: RoomRecording | None, user_id: str, leaving: bool = False) -> None:
    """Остановить: тот, кто включил, или модератор Звезды (и выше). leaving — включивший выходит из
    комнаты: тогда запись по брони продолжит другой участник, иначе до конца брони она не включится."""
    _, me = await _load_viewer(db, star_id, user_id)
    if not rec or rec.star_id != star_id:
        raise HTTPException(status_code=404, detail="Запись не найдена")
    if rec.started_by != user_id and not rules.is_staff(me.role):
        raise _forbid("Остановить чужую запись может модератор Звезды")
    was_recording = rec.status == "recording"
    if was_recording:
        rec.stopped_by = user_id
    channel_id = rec.channel_id
    await recordings.finish(db, rec, "left" if leaving else "stopped" if rec.started_by == user_id else "stopped by moderator")
    # Нажали «Остановить» на идущей записи (а не вышли из комнаты) — по брони она больше не включится.
    if was_recording and not (leaving and rec.started_by == user_id):
        await auto_record.stopped_by_person(db, channel_id)


@router.post("/{star_id}/recordings/{rec_id}/stop", status_code=status.HTTP_204_NO_CONTENT)
async def stop_recording(star_id: str, rec_id: str, current_user: CurrentUser, db: Db,
                         leaving: Annotated[bool, Query()] = False):
    rec = (
        await db.execute(select(RoomRecording).where(RoomRecording.id == rec_id).with_for_update())
    ).scalar_one_or_none()
    await _stop(db, star_id, rec, current_user.id, leaving)
    return Response(status_code=204)


async def _room_recording(db: AsyncSession, channel_id: str) -> RoomRecording:
    rec = (
        await db.execute(
            select(RoomRecording)
            .where(RoomRecording.channel_id == channel_id, RoomRecording.status == "recording")
            .with_for_update()
        )
    ).scalars().first()
    if not rec:
        raise HTTPException(status_code=404, detail="В комнате сейчас не идёт запись")
    return rec


async def _pause(db: AsyncSession, star_id: str, channel_id: str, user_id: str, paused: bool) -> None:
    """Пауза: тот, кто включил запись, или модератор Звезды (и выше) — как и остановка."""
    _, me = await _load_viewer(db, star_id, user_id)
    rec = await _room_recording(db, channel_id)
    if rec.star_id != star_id:
        raise HTTPException(status_code=404, detail="В комнате сейчас не идёт запись")
    if rec.started_by != user_id and not rules.is_staff(me.role):
        raise _forbid("Поставить чужую запись на паузу может модератор Звезды")
    await recordings.set_paused(db, rec, paused)


@router.post("/{star_id}/planets/{channel_id}/recording/pause", status_code=status.HTTP_204_NO_CONTENT)
async def pause_room_recording(star_id: str, channel_id: str, current_user: CurrentUser, db: Db):
    """Поставить запись в комнате на паузу: пока она на паузе, ни видео, ни звук не пишутся."""
    await _pause(db, star_id, channel_id, current_user.id, True)
    return Response(status_code=204)


@router.post("/{star_id}/planets/{channel_id}/recording/resume", status_code=status.HTTP_204_NO_CONTENT)
async def resume_room_recording(star_id: str, channel_id: str, current_user: CurrentUser, db: Db):
    await _pause(db, star_id, channel_id, current_user.id, False)
    return Response(status_code=204)


@router.delete("/{star_id}/recordings/{rec_id}/files", status_code=status.HTTP_204_NO_CONTENT)
async def delete_recording_files(star_id: str, rec_id: str, current_user: CurrentUser, db: Db):
    """Удалить видео, звук и расшифровки записи встречи. Сообщение «Запись встречи» и итоги остаются.
    Может тот, кто включил запись, или модератор Звезды (и выше) — как остановить или поставить на паузу."""
    _, me = await _load_viewer(db, star_id, current_user.id)
    rec = (
        await db.execute(select(RoomRecording).where(RoomRecording.id == rec_id).with_for_update())
    ).scalar_one_or_none()
    # Сообщение «Запись встречи» появляется после остановки: идущую запись удалить нельзя.
    if not rec or rec.star_id != star_id or not rec.message_id:
        raise HTTPException(status_code=404, detail="Запись не найдена")
    await _chat(db, star_id, rec.channel_id, current_user.id)
    if not await meeting_privacy.can_view_recording(db, rec, current_user.id):
        raise HTTPException(status_code=404, detail="Запись не найдена")
    if rec.started_by != current_user.id and not rules.is_staff(me.role):
        raise _forbid("Удалить чужую запись может модератор Звезды")
    if rec.status != "finished":
        return Response(status_code=204)  # файлов уже нет
    await recordings.delete_files(db, rec, current_user.id)
    return Response(status_code=204)


@router.post("/{star_id}/planets/{channel_id}/recording/stop", status_code=status.HTTP_204_NO_CONTENT)
async def stop_room_recording(star_id: str, channel_id: str, current_user: CurrentUser, db: Db):
    """Остановить запись, которая идёт в комнате (модератор — чужую: кто-то забыл про неё или пишет без спроса)."""
    rec = await _room_recording(db, channel_id)
    await _stop(db, star_id, rec, current_user.id)
    return Response(status_code=204)
