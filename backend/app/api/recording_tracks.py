"""Расшифровка по отдельным микрофонам. Доступ совпадает с чатом Комнаты."""

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import recording_tracks as service
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.recording import RecordingTracks
from app.models.user import User

router = APIRouter(prefix="/stars/{star_id}/recordings/{rec_id}/speaker-transcript", tags=["transcription"])
CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]


def _read_text(rec_id: str) -> str:
    with service.transcript_path(rec_id).open("rb") as file:
        data = file.read(service.MAX_RESULT_BYTES + 1)
    if len(data) > service.MAX_RESULT_BYTES:
        raise ValueError("Transcript too large")
    return data.decode("utf-8")


async def output(rec_id: str, job: RecordingTracks | None, status_code: int = 200) -> JSONResponse:
    result = ""
    if job and job.status in ("ready", "failed"):
        try:
            result = await asyncio.to_thread(_read_text, rec_id)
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
    }, status_code=status_code, headers={"Cache-Control": "no-store"})


@router.get("")
async def get_speaker_transcript(star_id: str, rec_id: str, current_user: CurrentUser, db: Db):
    await service.readable(db, star_id, rec_id, current_user.id)
    return await output(rec_id, await db.get(RecordingTracks, rec_id))


@router.post("")
async def request_speaker_transcript(star_id: str, rec_id: str, request: Request, current_user: CurrentUser, db: Db):
    await service.readable(db, star_id, rec_id, current_user.id)
    if not service.can_transcribe():
        raise HTTPException(503, "Расшифровка по участникам через Cloudflare не настроена")
    if request.headers.get("x-transcription-consent") != "cloudflare":
        raise HTTPException(422, "Подтвердите отправку речевых фрагментов в Cloudflare")
    job = await db.scalar(select(RecordingTracks).where(RecordingTracks.recording_id == rec_id).with_for_update())
    if not job or job.capture_status != "ready":
        raise HTTPException(409, "У записи нет готовых отдельных дорожек")
    if job.status in ("idle", "failed"):
        job.status, job.error, job.requested_by = "queued", None, current_user.id
        await db.commit()
    return await output(rec_id, job, 200 if job.status == "ready" else 202)
