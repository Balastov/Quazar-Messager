"""Чтение прежних общих расшифровок встреч (одним текстом, без имён).

Новые не делаются: встречи расшифровываются только по участникам (api/recording_tracks.py).
Готовые тексты остаются доступны, пока хранится запись."""
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import meeting_privacy, star_files
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.recording import RoomRecording
from app.models.transcription import RecordingTranscript
from app.models.user import User

router = APIRouter(prefix="/stars", tags=["transcription"])
CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]


async def readable_recording(db: AsyncSession, star_id: str, recording_id: str, user_id: str) -> RoomRecording:
    from app.api.star_files import _readable_file
    rec = await db.get(RoomRecording, recording_id)
    if not rec or rec.star_id != star_id or not await meeting_privacy.can_view_recording(db, rec, user_id):
        raise HTTPException(404, "Запись не найдена")
    # Точно те же ограничения комнат/этажей/гостей, что при скачивании звука.
    await _readable_file(db, star_id, rec.audio_file_id, user_id)
    if rec.status != "finished" or not rec.message_id:
        raise HTTPException(409, "Расшифровка есть только у сохранённой записи встречи")
    if not star_files.file_path(rec.audio_file_id).is_file():
        raise HTTPException(404, "Звук записи уже удалён")
    return rec


@router.get("/{star_id}/recordings/{rec_id}/transcription")
async def get_transcript(star_id: str, rec_id: str, current_user: CurrentUser, db: Db):
    await readable_recording(db, star_id, rec_id, current_user.id)
    job = await db.get(RecordingTranscript, rec_id)
    # Недоделанные задания никто не продолжит: всё, что не «ready», — «failed» с сохранённой частью текста.
    # enabled и can_redo — для ещё не обновлённых приложений: по ним они прячут кнопки запуска.
    status = "idle" if not job else "ready" if job.status == "ready" else "failed"
    return JSONResponse({
        "status": status, "text": job.text if job else "",
        "enabled": False, "can_redo": False, "error": None, "processed_seconds": 0, "total_seconds": 0,
    }, headers={"Cache-Control": "no-store"})
