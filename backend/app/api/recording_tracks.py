"""Расшифровка по отдельным микрофонам. Доступ совпадает с чатом Комнаты."""

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import recording_tracks as service, recordings
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.meeting_recap import RecapDraft
from app.models.recording import RecordingTrackChunk, RecordingTracks
from app.models.user import User

router = APIRouter(prefix="/stars/{star_id}/recordings/{rec_id}/speaker-transcript", tags=["transcription"])
CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]


async def output(rec_id: str, job: RecordingTracks | None, status_code: int = 200, *,
                 can_redo: bool = False) -> JSONResponse:
    result = ""
    if job and job.status in ("ready", "failed"):
        try:
            result = await asyncio.to_thread(service.read_transcript, rec_id)
        except (OSError, ValueError):
            if job.status == "ready":
                raise HTTPException(404, "Текст расшифровки недоступен") from None
    status = "unavailable"
    if job:
        status = "capturing" if job.capture_status == "capturing" else (
            job.status if job.capture_status == "ready" else "capture_failed"
        )
    return JSONResponse({
        "status": status, "text": result, "capture_warning": job.capture_error if job else None,
        "error": job.error if job else None, "can_start": service.can_transcribe(),
        "can_redo": can_redo and service.can_transcribe(),
    }, status_code=status_code, headers={"Cache-Control": "no-store"})


@router.get("")
async def get_speaker_transcript(star_id: str, rec_id: str, current_user: CurrentUser, db: Db):
    rec = await service.readable(db, star_id, rec_id, current_user.id)
    return await output(rec_id, await db.get(RecordingTracks, rec_id),
                        can_redo=await recordings.can_manage(db, rec, current_user.id))


@router.post("")
async def request_speaker_transcript(star_id: str, rec_id: str, request: Request, current_user: CurrentUser, db: Db):
    await service.readable(db, star_id, rec_id, current_user.id)
    if not service.can_transcribe():
        raise HTTPException(503, "Расшифровка по участникам недоступна на сервере")
    if request.headers.get("x-transcription-consent") != "cloudflare":
        raise HTTPException(422, "Подтвердите отправку речевых фрагментов в Cloudflare")
    job = await db.scalar(select(RecordingTracks).where(RecordingTracks.recording_id == rec_id).with_for_update())
    if not job or job.capture_status != "ready":
        raise HTTPException(409, "У записи нет готовых отдельных дорожек")
    if job.status in ("idle", "failed"):
        job.status, job.error, job.requested_by = "queued", None, current_user.id
        await db.commit()
    return await output(rec_id, job, 200 if job.status == "ready" else 202)


@router.post("/redo")
async def redo_speaker_transcript(star_id: str, rec_id: str, request: Request, current_user: CurrentUser, db: Db):
    """Расшифровать по участникам заново: речь режется по дорожкам ещё раз (по текущим правилам
    склейки), прежние фрагменты, их результаты и файлы диалога заменяются новыми."""
    rec = await service.readable(db, star_id, rec_id, current_user.id)
    if not await recordings.can_manage(db, rec, current_user.id):
        raise HTTPException(403, "Расшифровать заново может включивший запись или модератор")
    if not service.can_transcribe():
        raise HTTPException(503, "Расшифровка по участникам недоступна на сервере")
    if request.headers.get("x-transcription-consent") != "cloudflare":
        raise HTTPException(422, "Подтвердите отправку речевых фрагментов в Cloudflare")
    job = await db.scalar(select(RecordingTracks).where(RecordingTracks.recording_id == rec_id).with_for_update())
    if not job or job.capture_status != "ready":
        raise HTTPException(409, "У записи нет готовых отдельных дорожек")
    if job.status not in ("ready", "failed"):
        raise HTTPException(409, "Расшифровка уже идёт")
    # Строка задания заблокирована, а очередь берёт только queued/running — файлы никто не читает.
    await asyncio.to_thread(service.remove_results, rec_id)
    await db.execute(delete(RecordingTrackChunk).where(RecordingTrackChunk.recording_id == rec_id))
    # Черновик итогов по прежнему диалогу устарел: по новому он подготовится сам.
    await db.execute(delete(RecapDraft).where(RecapDraft.recording_id == rec_id,
                                              RecapDraft.status.in_(("ready", "failed"))))
    job.status, job.error, job.requested_by = "queued", None, current_user.id
    await db.commit()
    return await output(rec_id, job, 202, can_redo=True)
