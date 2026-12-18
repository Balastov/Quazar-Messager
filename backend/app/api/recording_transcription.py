"""Запрос и чтение общей расшифровки сохранённой встречи."""
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import recording_transcription as service, recordings, transcription
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.meeting_recap import RecapDraft
from app.models.transcription import RecordingTranscript
from app.models.user import User

router = APIRouter(prefix="/stars", tags=["transcription"])
CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]


def output(job: RecordingTranscript | None, status_code: int = 200, *, can_redo: bool = False) -> JSONResponse:
    return JSONResponse({
        "can_redo": can_redo,
        "enabled": transcription.configured(),
        "status": job.status if job else "idle",
        "text": job.text if job else "",
        "processed_seconds": job.processed_seconds if job else 0,
        "total_seconds": job.total_seconds if job else 0,
        "error": job.error if job else None,
    }, status_code=status_code, headers={"Cache-Control": "no-store"})


@router.get("/{star_id}/recordings/{rec_id}/transcription")
async def get_transcript(star_id: str, rec_id: str, current_user: CurrentUser, db: Db):
    rec = await service.readable_recording(db, star_id, rec_id, current_user.id)
    return output(await db.get(RecordingTranscript, rec_id), can_redo=await recordings.can_manage(db, rec, current_user.id))


@router.post("/{star_id}/recordings/{rec_id}/transcription")
async def request_transcript(star_id: str, rec_id: str, request: Request, current_user: CurrentUser, db: Db):
    await service.readable_recording(db, star_id, rec_id, current_user.id)
    if not transcription.configured():
        raise HTTPException(503, "Расшифровка пока не настроена")
    if request.headers.get("x-transcription-consent") != "cloudflare":
        raise HTTPException(422, "Подтвердите отправку звука встречи в Cloudflare")
    await db.execute(insert(RecordingTranscript).values(
        recording_id=rec_id, requested_by=current_user.id, status="queued", text="",
        processed_seconds=0, total_seconds=0,
    ).on_conflict_do_nothing(index_elements=[RecordingTranscript.recording_id]))
    job = (await db.execute(select(RecordingTranscript).where(
        RecordingTranscript.recording_id == rec_id,
    ).with_for_update())).scalar_one()
    if job.status == "failed":
        job.status, job.error, job.requested_by = "queued", None, current_user.id
    await db.commit()
    return output(job, 200 if job.status == "ready" else 202)


@router.post("/{star_id}/recordings/{rec_id}/transcription/redo")
async def redo_transcript(star_id: str, rec_id: str, request: Request, current_user: CurrentUser, db: Db):
    """Расшифровать заново: прежний текст заменяется новым, звук отправляется ещё раз."""
    rec = await service.readable_recording(db, star_id, rec_id, current_user.id)
    if not await recordings.can_manage(db, rec, current_user.id):
        raise HTTPException(403, "Расшифровать заново может включивший запись или модератор")
    if not transcription.configured():
        raise HTTPException(503, "Расшифровка пока не настроена")
    if request.headers.get("x-transcription-consent") != "cloudflare":
        raise HTTPException(422, "Подтвердите отправку звука встречи в Cloudflare")
    job = (await db.execute(select(RecordingTranscript).where(
        RecordingTranscript.recording_id == rec_id,
    ).with_for_update())).scalar_one_or_none()
    if not job:
        raise HTTPException(409, "Запись ещё не расшифровывали")
    if job.status not in ("ready", "failed"):
        raise HTTPException(409, "Расшифровка уже идёт")
    job.status, job.error, job.requested_by = "queued", None, current_user.id
    job.text, job.processed_seconds, job.total_seconds = "", 0, 0
    # Черновик итогов по прежнему тексту устарел: по новому он подготовится сам.
    # Черновик по участникам точнее — его не трогаем.
    await db.execute(delete(RecapDraft).where(RecapDraft.recording_id == rec_id, RecapDraft.source == "mixed",
                                              RecapDraft.status.in_(("ready", "failed"))))
    await db.commit()
    return output(job, 202, can_redo=True)
