"""Подписка на микрофоны LiveKit и очередь расшифровки Cloudflare."""

import asyncio
import contextlib
import json
import logging
import os
import shutil
import sys
import time
from datetime import datetime, timedelta, timezone
from importlib.util import find_spec
from pathlib import Path
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core import ai_providers, cluster, livekit, speaker_dialogue, star_files, transcription, voice
from app.core.config import settings
from app.models.recording import RecordingTrackChunk, RecordingTracks, RoomRecording
from app.models.server_settings import ServerSettings
from app.models.user import User

log = logging.getLogger(__name__)
MAX_ACTIVE_CAPTURES = 2
MAX_RAW_BYTES = 512 * 1024 * 1024
MAX_RESULT_BYTES = 16 * 1024 * 1024
ASR_TIMEOUT = 4 * 60 * 60
_captures: dict[str, asyncio.subprocess.Process] = {}
_monitors: dict[str, asyncio.Task] = {}
_limited: set[str] = set()
_starting: set[str] = set()
_last_cleanup = float("-inf")


async def capture_requested(db: AsyncSession) -> bool:
    value = await db.scalar(select(ServerSettings.recording_tracks_enabled).where(ServerSettings.id == 1))
    # Сохраняем старое поведение инсталляций, пока владелец не менял настройку в панели.
    return settings.RECORDING_TRACKS_ENABLED if value is None else value


def capture_unavailable_reason() -> str | None:
    if not shutil.which(settings.RECORDING_TRACKS_BIN):
        return "Серверный рекордер не установлен."
    if not livekit.configured():
        return "LiveKit не настроен."
    return None


async def enabled(db: AsyncSession) -> bool:
    return capture_unavailable_reason() is None and await capture_requested(db)


def transcription_unavailable_reason() -> str | None:
    if not transcription.configured():
        return "Распознавание речи не настроено (Чёрная дыра → Настройки сервера → AI)."
    script = Path(settings.RECORDING_TRACKS_TOOLS) / "prepare.py"
    if not script.is_file() or not shutil.which("ffmpeg") or any(find_spec(module) is None for module in ("numpy", "onnxruntime")):
        return "На сервере не установлены инструменты подготовки звука."
    model = Path(settings.RECORDING_TRACKS_MODELS) / "silero_vad.onnx"
    if not model.is_file() or not os.access(model, os.R_OK):
        return "Модель Silero для выделения речи недоступна."
    return None


def can_transcribe() -> bool:
    return transcription_unavailable_reason() is None


def root() -> Path:
    return Path(settings.MEDIA_ROOT) / "recording_tracks"


def folder(recording_id: str) -> Path:
    return root() / str(UUID(recording_id))


def _env(**extra: str) -> dict[str, str]:
    return {key: os.environ[key] for key in ("PATH", "LANG", "LC_ALL") if key in os.environ} | extra


async def _close(proc: asyncio.subprocess.Process) -> None:
    if proc.stdin:
        proc.stdin.close()  # Go запечатывает OGG даже при закрытии процесса бэкенда.
    try:
        await asyncio.wait_for(proc.wait(), 8)
    except TimeoutError:
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
        await proc.wait()


def _space_exhausted(raw: Path) -> bool:
    try:
        star_files.ensure_free_space()
        return sum(file.stat().st_size for file in raw.glob("*.ogg*")) >= MAX_RAW_BYTES
    except star_files.StorageFull:
        return True
    except FileNotFoundError:
        return False


async def _monitor(recording_id: str, proc: asyncio.subprocess.Process, raw: Path) -> None:
    while proc.returncode is None:
        await asyncio.sleep(4)
        if proc.returncode is None and await asyncio.to_thread(_space_exhausted, raw):
            _limited.add(recording_id)
            if proc.stdin:
                proc.stdin.close()
            return


async def start_capture(db: AsyncSession, rec: RoomRecording) -> None:
    job = RecordingTracks(recording_id=rec.id)
    db.add(job)
    if len(_captures) + len(_starting) >= MAX_ACTIVE_CAPTURES:
        job.capture_status = "failed"
        job.capture_error = "Все места для записи отдельных дорожек заняты."
        return
    _starting.add(rec.id)
    proc: asyncio.subprocess.Process | None = None
    try:
        star_files.ensure_free_space()
        base = folder(rec.id)
        root().mkdir(mode=0o700, parents=True, exist_ok=True)
        base.mkdir(mode=0o700, exist_ok=True)
        raw = base / "raw"
        token = livekit.track_recorder_token(voice.room_name(rec.channel_id), rec.id)
        proc = await asyncio.create_subprocess_exec(
            settings.RECORDING_TRACKS_BIN, "-managed", "-url", settings.LIVEKIT_URL,
            "-duration", "4h", "-dir", str(raw), "-started-at", rec.started_at.isoformat(),
            env=_env(QUAZAR_TRACK_TOKEN=token),
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
        )
        for _ in range(60):
            if proc.returncode is not None:
                break
            if (raw / "ready").is_file():
                _captures[rec.id] = proc
                _monitors[rec.id] = asyncio.create_task(_monitor(rec.id, proc, raw))
                return
            await asyncio.sleep(0.1)
        await _close(proc)
        job.capture_status = "failed"
        job.capture_error = "Рекордер отдельных дорожек не подключился к Комнате."
    except (OSError, star_files.StorageFull):
        if proc is not None:
            await _close(proc)
        job.capture_status = "failed"
        job.capture_error = "Серверная запись дорожек недоступна."
        log.warning("Could not start track capture %s", rec.id)
    except asyncio.CancelledError:
        if proc is not None:
            await _close(proc)
        raise
    finally:
        _starting.discard(rec.id)


def _read_json(path: Path) -> dict:
    with path.open("rb") as file:
        data = file.read(MAX_RESULT_BYTES + 1)
    if len(data) > MAX_RESULT_BYTES:
        raise ValueError("JSON too large")
    result = json.loads(data)
    if not isinstance(result, dict):
        raise ValueError("Invalid JSON")
    return result


class _Remote:
    """Рекордер закрыли в другой копии backend: известен только код выхода."""

    def __init__(self, returncode: int | None):
        self.returncode = returncode


async def _disconnect(recording_id: str) -> asyncio.subprocess.Process | _Remote | None:
    if recording_id not in _captures and cluster.enabled():
        return await _disconnect_remote(recording_id)
    proc = _captures.pop(recording_id, None)
    if monitor := _monitors.pop(recording_id, None):
        monitor.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await monitor
    if proc is not None:
        await _close(proc)
    return proc


async def _disconnect_remote(recording_id: str) -> _Remote | None:
    """Рекордер мог запустить другая копия backend (запись начали через неё): просим её закрыть
    процесс и ждём ответа — файлы дорожек лежат в общем каталоге медиа."""
    redis = cluster.client()
    done = cluster.key("tracks-closed", recording_id)
    await redis.delete(done)
    await cluster.publish("track_capture", action="close", id=recording_id)
    for _ in range(100):
        value = await redis.get(done)
        if value is not None:
            return None if value == "none" else _Remote(int(value) if value.lstrip("-").isdigit() else None)
        await asyncio.sleep(0.1)
    log.warning("No backend copy closed track capture %s", recording_id)
    return None


@cluster.on("track_capture")
async def _on_track_capture(data: dict) -> None:
    recording_id = str(data.get("id"))
    if recording_id not in _captures:
        return
    if data.get("action") in ("pause", "resume"):
        await set_paused(recording_id, data["action"] == "pause")
        return
    proc = await _disconnect(recording_id)
    limited = recording_id in _limited
    _limited.discard(recording_id)
    code = proc.returncode if proc is not None else None
    await cluster.client().set(cluster.key("tracks-closed", recording_id),
                               "limited" if limited else ("none" if proc is None else str(code)), ex=120)


async def set_paused(recording_id: str, paused: bool) -> None:
    """Пауза записи: рекордер перестаёт сохранять звук дорожек, после «resume» — снова пишет
    (tools/track-recorder: строки «pause»/«resume» в stdin). Рекордера нет — ничего не делаем."""
    if recording_id not in _captures:
        await cluster.publish("track_capture", action="pause" if paused else "resume", id=recording_id)
        return
    proc = _captures.get(recording_id)
    if proc is None or proc.stdin is None or proc.stdin.is_closing():
        return
    try:
        proc.stdin.write(b"pause\n" if paused else b"resume\n")
        await asyncio.wait_for(proc.stdin.drain(), 2)
    except (OSError, TimeoutError, ConnectionError):
        log.warning("Could not %s track capture %s", "pause" if paused else "resume", recording_id)


async def abort_capture(recording_id: str) -> None:
    await _disconnect(recording_id)
    _limited.discard(recording_id)
    await remove_files(recording_id)


async def stop_capture(db: AsyncSession, recording_id: str) -> None:
    proc = await _disconnect(recording_id)
    limited = recording_id in _limited
    _limited.discard(recording_id)
    if isinstance(proc, _Remote) and proc.returncode is None and await _remote_limited(recording_id):
        limited = True
    job = await db.get(RecordingTracks, recording_id)
    if not job or job.capture_status != "capturing":
        return
    try:
        manifest = await asyncio.to_thread(_read_json, folder(recording_id) / "raw" / "manifest.json")
        has_audio = any(track["segments"] for track in manifest["tracks"])
    except (OSError, ValueError, KeyError, TypeError):
        has_audio = False
        manifest = {}
    job.capture_status = "ready" if has_audio else "failed"
    if limited:
        job.capture_error = "Запись дорожек остановлена по лимиту места. Расшифровка может быть неполной."
    elif has_audio and (manifest.get("errors") or (proc is not None and proc.returncode)):
        job.capture_error = "Часть дорожек не сохранилась."
    elif not has_audio:
        job.capture_error = "Отдельные дорожки встречи не сохранились."


async def _remote_limited(recording_id: str) -> bool:
    value = await cluster.client().get(cluster.key("tracks-closed", recording_id))
    return value == "limited"


async def close_captures() -> None:
    monitors = list(_monitors.values())
    processes = list(_captures.values())
    for task in monitors:
        task.cancel()
    await asyncio.gather(*monitors, return_exceptions=True)
    await asyncio.gather(*(_close(proc) for proc in processes))
    _monitors.clear()
    _captures.clear()
    _limited.clear()


def remove_results(recording_id: str) -> None:
    """Для повторной расшифровки: подготовленная речь и диалог удаляются, исходные дорожки остаются."""
    for name in ("speech", "dialogue"):
        shutil.rmtree(folder(recording_id) / name, ignore_errors=True)


async def remove_files(recording_id: str) -> None:
    await asyncio.to_thread(shutil.rmtree, folder(recording_id), ignore_errors=True)


async def readable(db: AsyncSession, star_id: str, recording_id: str, user_id: str) -> RoomRecording:
    from app.api.stars import _chat

    rec = await db.get(RoomRecording, recording_id)
    if not rec or rec.star_id != star_id or rec.status != "finished" or not rec.message_id:
        raise HTTPException(404, "Запись не найдена")
    await _chat(db, star_id, rec.channel_id, user_id)
    from app.core import meeting_privacy
    if not await meeting_privacy.can_view_recording(db, rec, user_id):
        raise HTTPException(404, "Запись не найдена")
    return rec


def transcript_path(recording_id: str) -> Path:
    return folder(recording_id) / "dialogue" / "transcript.txt"


def read_transcript(recording_id: str) -> str:
    with transcript_path(recording_id).open("rb") as file:
        data = file.read(MAX_RESULT_BYTES + 1)
    if len(data) > MAX_RESULT_BYTES:
        raise ValueError("Transcript too large")
    return data.decode("utf-8")


async def _tool(*args: str) -> None:
    proc = await asyncio.create_subprocess_exec(
        sys.executable, *args, env=_env(OMP_NUM_THREADS="2"),
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        if await asyncio.wait_for(proc.wait(), ASR_TIMEOUT):
            raise RuntimeError("Track transcription tool failed")
    finally:
        if proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                proc.kill()
            await proc.wait()


async def _authorized(db: AsyncSession, recording_id: str) -> RecordingTracks:
    job = await db.get(RecordingTracks, recording_id)
    rec = await db.get(RoomRecording, recording_id)
    actor = await db.get(User, job.requested_by) if job and job.requested_by else None
    if not rec or not job or not actor or actor.blocked_at:
        raise HTTPException(403, "Доступ к записи прекращён.")
    await readable(db, rec.star_id, rec.id, actor.id)
    return job


async def _prepare_speech(work: Path, speech: Path) -> None:
    if (speech / "speech.json").is_file():
        return
    star_files.ensure_free_space()
    manifest = await asyncio.to_thread(_read_json, work / "raw" / "manifest.json")
    sizes = [item["duration_samples"] for track in manifest["tracks"] for item in track["segments"]]
    # WAV 16 кГц плюс один временный PCM; не расходуем резерв под сообщения.
    required = (sum(sizes) + max(sizes, default=0)) * 2 // 3
    available = await asyncio.to_thread(shutil.disk_usage, work)
    if available.free < required + settings.MEDIA_MIN_FREE_MB * 1024 * 1024:
        raise star_files.StorageFull("Not enough space for speaker audio")
    if speech.exists():
        await asyncio.to_thread(shutil.rmtree, speech)
    await _tool(str(Path(settings.RECORDING_TRACKS_TOOLS) / "prepare.py"), str(work / "raw" / "manifest.json"),
                "--model", str(Path(settings.RECORDING_TRACKS_MODELS) / "silero_vad.onnx"),
                "--out", str(speech))


# Куски речи уходят в распознавание пачками до 5 минут звука, по несколько запросов сразу.
BATCH_SECONDS = 300
PARALLEL_REQUESTS = 3


def _batches(chunks: list[speaker_dialogue.SpeechChunk]) -> list[list[speaker_dialogue.SpeechChunk]]:
    limit = BATCH_SECONDS * speaker_dialogue.SAMPLE_RATE
    batches: list[list[speaker_dialogue.SpeechChunk]] = []
    frames = 0
    for chunk in chunks:
        if not batches or frames + chunk.frames > limit:
            batches.append([])
            frames = 0
        batches[-1].append(chunk)
        frames += chunk.frames
    return batches


async def _recognize_chunk(factory: async_sessionmaker, recording_id: str,
                           chunk: speaker_dialogue.SpeechChunk, gate: asyncio.Semaphore) -> None:
    async with gate:
        audio = await asyncio.to_thread(speaker_dialogue.read_audio, chunk)
        recognized = await transcription.transcribe_segments(audio)
        segments = speaker_dialogue.absolute_segments(chunk, recognized)
        async with factory() as db:
            await _authorized(db, recording_id)
            db.add(RecordingTrackChunk(recording_id=recording_id, file=chunk.name, segments=segments))
            await db.commit()


async def _process(factory: async_sessionmaker, recording_id: str) -> None:
    work = folder(recording_id)
    speech = work / "speech"
    index, chunks = None, []
    error = None
    try:
        async with factory() as db:
            job = await _authorized(db, recording_id)
            job.status = "running"
            await db.commit()
        await _prepare_speech(work, speech)
        index, chunks = await asyncio.to_thread(speaker_dialogue.load_index, speech / "speech.json")
        async with factory() as db:
            previous = set(await db.scalars(select(RecordingTrackChunk.file).where(
                RecordingTrackChunk.recording_id == recording_id,
            )))
        pending = [chunk for chunk in chunks if chunk.name not in previous]
        for batch in _batches(pending):
            async with factory() as db:
                job = await _authorized(db, recording_id)
                # Лимит учитывает пачку как один запрос (как часть общей записи в 5 минут),
                # иначе часовая встреча упиралась бы в дневной лимит запросов на пользователя.
                # Округление вверх до секунды, как в существующей очереди встреч.
                rate = speaker_dialogue.SAMPLE_RATE
                frames = sum(chunk.frames for chunk in batch)
                await transcription.reserve_usage(db, job.requested_by, (frames + rate - 1) // rate)
            gate = asyncio.Semaphore(PARALLEL_REQUESTS)
            results = await asyncio.gather(*(_recognize_chunk(factory, recording_id, chunk, gate) for chunk in batch),
                                           return_exceptions=True)
            # Удачные куски уже сохранены; при повторе пойдут только оставшиеся.
            if failure := next((result for result in results if isinstance(result, BaseException)), None):
                raise failure
    except HTTPException as cause:
        error = str(cause.detail)[:300]
    except (OSError, RuntimeError, TimeoutError, ValueError, KeyError, TypeError, star_files.StorageFull):
        log.warning("Could not process tracks of recording %s", recording_id)
        error = "Не удалось расшифровать дорожки. Попробуйте ещё раз."
    async with factory() as db:
        job = await db.get(RecordingTracks, recording_id)
        rec = await db.get(RoomRecording, recording_id)
        if not job or not rec or rec.status != "finished" or not rec.message_id:
            return
        if index is not None:
            completed = list(await db.scalars(select(RecordingTrackChunk.segments).where(
                RecordingTrackChunk.recording_id == recording_id,
            )))
            try:
                await asyncio.to_thread(speaker_dialogue.export, work / "dialogue", completed, index,
                                        ai_providers.speech_choice().model, len(chunks))
            except OSError:
                error = error or "Не удалось сохранить текст. Попробуйте ещё раз."
        job.status = "failed" if error else "ready"
        job.error = error
        await db.commit()
        if not error:
            # Расшифровка по участникам точнее общей — по ней AI готовит черновик итогов.
            from app.core import recap_drafts
            await recap_drafts.enqueue(db, recording_id, job.requested_by, "speakers")


async def run_next(factory: async_sessionmaker) -> bool:
    async with factory() as guard:
        # Одна облачная расшифровка по участникам на инсталляцию.
        # После перезапуска готовые фрагменты берутся из БД.
        if not await guard.scalar(text("SELECT pg_try_advisory_xact_lock(76429327)")):
            return False
        rec_id = await guard.scalar(select(RecordingTracks.recording_id)
                                   .join(RoomRecording, RoomRecording.id == RecordingTracks.recording_id)
                                   .where(RecordingTracks.status.in_(("queued", "running")),
                                          RecordingTracks.capture_status == "ready",
                                          RoomRecording.status == "finished", RoomRecording.message_id.is_not(None))
                                   .order_by(RoomRecording.started_at).limit(1))
        if not rec_id:
            return False
        await _process(factory, rec_id)
        return True


async def cleanup_orphans(db: AsyncSession) -> None:
    global _last_cleanup
    now = time.monotonic()
    if now - _last_cleanup < 3600:
        return
    _last_cleanup = now
    abandoned = select(RoomRecording.id).where(
        RoomRecording.status != "recording", RoomRecording.message_id.is_(None),
        RoomRecording.ended_at < datetime.now(timezone.utc) - timedelta(minutes=15),
    )
    await db.execute(delete(RecordingTracks).where(RecordingTracks.recording_id.in_(abandoned)))
    await db.commit()
    if not root().is_dir():
        return
    ids = []
    for path in root().iterdir():
        try:
            if path.name == str(UUID(path.name)):
                ids.append(path.name)
        except ValueError:
            continue
    for start in range(0, len(ids), 200):
        batch = ids[start:start + 200]
        live = set(await db.scalars(select(RoomRecording.id).where(
            RoomRecording.id.in_(batch),
            (RoomRecording.status == "recording") |
            ((RoomRecording.status == "finished") & RoomRecording.message_id.is_not(None)),
        )))
        for rec_id in set(batch) - live:
            # При завершении записи ремультиплексирование может ещё готовить сообщение комнаты.
            try:
                if time.time() - folder(rec_id).stat().st_mtime > 900:
                    await remove_files(rec_id)
            except FileNotFoundError:
                continue


async def run_forever(factory: async_sessionmaker) -> None:
    while True:
        try:
            async with factory() as db:
                await cleanup_orphans(db)
            if can_transcribe() and await run_next(factory):
                continue
        except Exception:
            log.error("Track transcription queue unavailable")
        await asyncio.sleep(3)
