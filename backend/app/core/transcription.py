"""Расшифровка звука выбранным провайдером (app/core/ai_providers.py): временные файлы удаляются,
ошибки провайдера не раскрывают секреты."""
import math
import subprocess
import tempfile
from datetime import datetime, timezone
from dataclasses import dataclass
from pathlib import Path

import httpx
from fastapi import HTTPException
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import ai_providers
from app.core.config import settings
from app.models.transcription import TranscriptionUsage
from app.models.user import User

MAX_BYTES = 5 * 1024 * 1024
MAX_SECONDS = 600


def configured() -> bool:
    return ai_providers.speech() is not None


def prepare_audio(data: bytes) -> tuple[bytes, int]:
    """Декодируем сами: длительности из заголовка клиента доверять нельзя."""
    if not data or len(data) > MAX_BYTES:
        raise HTTPException(413, "Голосовое должно быть не больше 5 МБ")
    if data.startswith(b"\x1a\x45\xdf\xa3"):
        demuxer = "matroska"
    elif data.startswith(b"OggS"):
        demuxer = "ogg"
    elif data[4:8] == b"ftyp":
        demuxer = "mov"
    else:
        raise HTTPException(422, "Поддерживаются голосовые WebM, Ogg и MP4")
    with tempfile.TemporaryDirectory(prefix="quazar-asr-") as folder:
        source, target = Path(folder) / "input", Path(folder) / "audio.flac"
        source.write_bytes(data)
        try:
            subprocess.run(
                ["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe", "-f", demuxer,
                 "-i", str(source), "-map", "0:a:0", "-t", str(MAX_SECONDS + 1),
                 "-ac", "1", "-ar", "16000", "-c:a", "flac", str(target)],
                check=True, capture_output=True, timeout=20,
            )
            probe = subprocess.run(
                ["ffprobe", "-v", "error", "-show_entries", "format=duration",
                 "-of", "default=noprint_wrappers=1:nokey=1", str(target)],
                check=True, capture_output=True, timeout=5,
            )
            duration = float(probe.stdout)
            if not math.isfinite(duration) or duration <= 0 or duration > MAX_SECONDS:
                raise ValueError("duration")
            return target.read_bytes(), max(1, math.ceil(duration))
        except (OSError, ValueError, subprocess.SubprocessError):
            raise HTTPException(422, "Не удалось прочитать звук. Максимум — 10 минут") from None


async def reserve_usage(db: AsyncSession, user_id: str, seconds: int, user_minutes: int | None = None,
                        limit_message: str = "Дневной лимит расшифровки исчерпан") -> None:
    """Оба лимита резервируются атомарно и переживают перезапуск/несколько workers.

    user_minutes — личный дневной лимит; по умолчанию TRANSCRIPTION_USER_MINUTES_PER_DAY (встречи).
    Для голосовых его задаёт Quazar Premium (app.core.premium: transcription_minutes) — и считается
    отдельно от встреч, чтобы расшифровка встречи не съедала минуты голосовых."""
    # Роль берём из БД: привилегию нельзя передать через клиент или сохранить в задании очереди.
    user = await db.get(User, user_id)
    unlimited = bool(user and user.is_superuser)
    day = datetime.now(timezone.utc).date()
    for bucket, minutes, max_requests in (
        ("total", settings.TRANSCRIPTION_TOTAL_MINUTES_PER_DAY, 1000),
        (f"user:{user_id}", settings.TRANSCRIPTION_USER_MINUTES_PER_DAY, 100) if user_minutes is None
        else (f"voice:{user_id}", user_minutes, 100),
    ):
        if not unlimited and (minutes <= 0 or seconds > minutes * 60):
            await db.rollback()
            raise HTTPException(429, limit_message if bucket != "total" else "Дневной лимит расшифровки исчерпан")
        stmt = insert(TranscriptionUsage).values(day=day, bucket=bucket, seconds=seconds, requests=1)
        stmt = stmt.on_conflict_do_update(
            index_elements=[TranscriptionUsage.day, TranscriptionUsage.bucket],
            set_={"seconds": TranscriptionUsage.seconds + seconds,
                  "requests": TranscriptionUsage.requests + 1},
            where=None if unlimited else (
                (TranscriptionUsage.seconds + seconds <= minutes * 60)
                & (TranscriptionUsage.requests < max_requests)
            ),
        ).returning(TranscriptionUsage.seconds)
        if (await db.execute(stmt)).scalar_one_or_none() is None:
            await db.rollback()
            raise HTTPException(429, limit_message if bucket != "total" else "Дневной лимит расшифровки исчерпан")
    # Даже неудачный вызов учитываем: провайдер мог уже обработать аудио до обрыва связи.
    await db.commit()


# Образец «как писать» перед звуком (Whisper initial_prompt): без него Whisper на русском
# часто отдаёт сплошной поток без точек и запятых. Только слова-связки, без тем и имён, —
# иначе они могли бы просочиться в расшифровку и итоги встречи.
PUNCTUATION_PROMPT = "Так, ну что ж, начнём. Да, понятно, хорошо. А как именно, расскажете?"

# Абзацы расшифровки встречи: новый — после паузы, но не дробим короткие реплики;
# длинный монолог режем на конце предложения, совсем длинный — где придётся.
PARAGRAPH_PAUSE = 1.5
PARAGRAPH_LONG_PAUSE = 5.0
PARAGRAPH_MIN_SECONDS = 8.0
PARAGRAPH_SOFT_SECONDS = 45.0
PARAGRAPH_MAX_SECONDS = 90.0
SENTENCE_END = (".", "!", "?", "…")


@dataclass(frozen=True)
class SpeechSegment:
    start: float
    end: float
    text: str


@dataclass(frozen=True)
class SpeechText:
    text: str
    # None — провайдер не вернул пригодных таймкодов, остаётся только сплошной текст.
    segments: list[SpeechSegment] | None


async def _recognize(data: bytes, *, timed: bool, transport: httpx.AsyncBaseTransport | None) -> dict:
    provider = ai_providers.speech()
    if provider is None:
        raise HTTPException(503, "Распознавание речи не настроено на сервере")
    return await provider.recognize(data, timed=timed, prompt=PUNCTUATION_PROMPT, transport=transport)


def _without_prompt(text: str) -> str:
    """На тишине Whisper иногда «дочитывает» подсказку — её в тексте быть не должно."""
    return " ".join(text.replace(PUNCTUATION_PROMPT, " ").split())


def _segments(result: dict) -> list[SpeechSegment]:
    segments = result.get("segments")
    if not isinstance(segments, list) or not segments:
        raise ValueError("missing segments")
    parsed = []
    for item in segments:
        start, end, text = item["start"], item["end"], item["text"]
        if (type(start) not in (int, float) or type(end) not in (int, float)
                or not math.isfinite(start) or not math.isfinite(end)
                or start < 0 or end < start or not isinstance(text, str)):
            raise ValueError("invalid timestamps")
        text = _without_prompt(text)
        if text and end > start:
            parsed.append(SpeechSegment(start, end, text))
    if _without_prompt(result["text"]) and not parsed:
        raise ValueError("missing timed speech")
    return parsed


async def transcribe(data: bytes, *, transport: httpx.AsyncBaseTransport | None = None) -> str:
    return _without_prompt((await _recognize(data, timed=False, transport=transport))["text"])


async def transcribe_timed(data: bytes, *, transport: httpx.AsyncBaseTransport | None = None) -> SpeechText:
    """Как transcribe (с VAD), но ещё и фразы с таймкодами, если провайдер их вернул."""
    result = await _recognize(data, timed=False, transport=transport)
    try:
        segments = _segments(result)
    except (KeyError, TypeError, ValueError, OverflowError):
        segments = None
    return SpeechText(_without_prompt(result["text"]), segments)


async def transcribe_segments(
    data: bytes, *, transport: httpx.AsyncBaseTransport | None = None,
) -> list[SpeechSegment]:
    result = await _recognize(data, timed=True, transport=transport)
    if not _without_prompt(result["text"]) and not result.get("segments"):
        return []
    try:
        return _segments(result)
    except (KeyError, TypeError, ValueError, OverflowError):
        raise HTTPException(502, "Cloudflare вернул расшифровку без корректных таймкодов") from None


def paragraphs(segments: list[SpeechSegment]) -> list[tuple[float, str]]:
    """Фразы → абзацы (начало абзаца в секундах, текст) по паузам между фразами."""
    result: list[tuple[float, list[str]]] = []
    first = last = 0.0
    for segment in segments:
        if result:
            gap, length = segment.start - last, last - first
            ended = result[-1][1][-1].endswith(SENTENCE_END)
            if (gap >= PARAGRAPH_LONG_PAUSE
                    or (gap >= PARAGRAPH_PAUSE and length >= PARAGRAPH_MIN_SECONDS)
                    or (ended and length >= PARAGRAPH_SOFT_SECONDS)
                    or length >= PARAGRAPH_MAX_SECONDS):
                result.append((segment.start, []))
                first = segment.start
        else:
            result.append((segment.start, []))
            first = segment.start
        result[-1][1].append(segment.text)
        last = max(last, segment.end)
    return [(start, " ".join(texts)) for start, texts in result]
