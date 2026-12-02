"""Шкала встречи и экспорт сегментов облачного распознавания."""

import io
import json
import math
import tempfile
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

from app.core.transcription import SpeechSegment

SAMPLE_RATE = 16_000
SAMPLE_BYTES = 2
MAX_CHUNK = SAMPLE_RATE * 25
MAX_WAV_BYTES = MAX_CHUNK * SAMPLE_BYTES + 64 * 1024


@dataclass(frozen=True)
class SpeechChunk:
    path: Path
    name: str
    user_id: str
    display_name: str
    participant_id: str
    track_id: str
    source_file: str
    start_us: int
    end_us: int
    frames: int


def load_index(path: Path) -> tuple[dict, list[SpeechChunk]]:
    index = json.loads(path.read_text(encoding="utf-8"))
    if (not isinstance(index, dict) or type(index.get("version")) is not int or index["version"] != 1
            or index.get("sample_rate") != SAMPLE_RATE or not isinstance(index.get("chunks"), list)):
        raise ValueError("Нужен speech.json версии 1 с частотой 16 кГц")
    errors = index.get("source_errors", [])
    if not isinstance(errors, list) or not all(isinstance(item, str) for item in errors):
        raise ValueError("Некорректный список ошибок записи")
    root = path.resolve().parent
    chunks = []
    seen = set()
    for entry in index["chunks"]:
        if not isinstance(entry, dict):
            raise ValueError("Некорректный речевой фрагмент")
        name, user, display, participant, track, source = (entry.get(key) for key in
            ("file", "user_id", "display_name", "participant_id", "track_id", "source_file"))
        if not all(isinstance(value, str) for value in (name, user, display, participant, track, source)):
            raise ValueError("В речевом фрагменте не хватает имени или идентификаторов")
        if not all((user.strip(), participant, track, source)):
            raise ValueError(f"{name}: пустой идентификатор участника или дорожки")
        candidate = (root / name).resolve()
        if len(name) > 64 or Path(name).name != name or Path(name).suffix.lower() != ".wav" or candidate.parent != root or candidate in seen:
            raise ValueError(f"{name}: нужен уникальный WAV в папке подготовки")
        seen.add(candidate)
        start, end, lower, upper = (entry.get(key) for key in
            ("start_us", "end_us", "source_start_sample", "source_end_sample"))
        if not all(type(value) is int for value in (start, end, lower, upper)):
            raise ValueError(f"{name}: некорректные таймкоды")
        frames = upper - lower
        if start < 0 or end <= start or lower < 0 or not 0 < frames <= MAX_CHUNK:
            raise ValueError(f"{name}: некорректная длительность")
        if abs(end - start - frames * 1_000_000 // SAMPLE_RATE) > 1:
            raise ValueError(f"{name}: длительность не совпадает с таймкодами")
        chunks.append(SpeechChunk(candidate, name, user, display, participant, track, source, start, end, frames))
    return index, chunks


def read_audio(chunk: SpeechChunk) -> bytes:
    with chunk.path.open("rb") as file:
        data = file.read(MAX_WAV_BYTES + 1)
    if len(data) > MAX_WAV_BYTES:
        raise ValueError(f"{chunk.name}: WAV превышает допустимый размер")
    try:
        with wave.open(io.BytesIO(data), "rb") as audio:
            if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth(), audio.getnframes()) != (
                SAMPLE_RATE, 1, SAMPLE_BYTES, chunk.frames,
            ) or len(audio.readframes(chunk.frames)) != chunk.frames * SAMPLE_BYTES:
                raise ValueError(f"{chunk.name}: WAV не совпадает с форматом или длительностью в манифесте")
    except (wave.Error, EOFError) as error:
        raise ValueError(f"{chunk.name}: не удалось прочитать WAV") from error
    return data


def absolute_segments(chunk: SpeechChunk, recognized: Iterable[SpeechSegment]) -> list[dict]:
    results = []
    duration = (chunk.end_us - chunk.start_us) / 1_000_000
    for part in recognized:
        if not math.isfinite(part.start) or not math.isfinite(part.end) or part.start < 0 or part.end <= part.start:
            raise ValueError(f"{chunk.name}: модель вернула некорректный таймкод")
        text = " ".join(part.text.split())
        start = chunk.start_us + round(min(part.start, duration) * 1_000_000)
        end = chunk.start_us + round(min(part.end, duration) * 1_000_000)
        if text and start < end:
            results.append({
                "user_id": chunk.user_id,
                "display_name": chunk.display_name,
                "participant_id": chunk.participant_id,
                "track_id": chunk.track_id,
                "source_file": chunk.source_file,
                "speech_file": chunk.name,
                "start_us": start,
                "end_us": end,
                "text": text,
            })
    return results


def _write_output(path: Path, text: str) -> None:
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as file:
        pending = Path(file.name)
        try:
            file.write(text)
            file.close()
            pending.replace(path)
        finally:
            pending.unlink(missing_ok=True)


def _timestamp(start_us: int) -> str:
    minutes, seconds = divmod(start_us // 1_000_000, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02}:{minutes:02}:{seconds:02}"


def export(output: Path, completed: list[list[dict]], index: dict, model: str, total: int) -> None:
    output.mkdir(mode=0o700, exist_ok=True)
    segments = [part for chunk in completed for part in chunk]
    segments.sort(key=lambda part: (part["start_us"], part["end_us"], part["user_id"], part["speech_file"]))
    result = {
        "version": 1,
        "room": index.get("room"),
        "started_at": index.get("started_at"),
        "source_errors": index.get("source_errors", []),
        "recognition": {"engine": "cloudflare", "model": model, "language": "ru"},
        "complete": len(completed) == total,
        "processed_chunks": len(completed),
        "total_chunks": total,
        "segments": segments,
    }
    lines = []
    if not result["complete"]:
        lines.append(f"[Частичная расшифровка: {len(completed)} из {total} фрагментов]")
    if result["source_errors"]:
        lines.append("[Исходная запись содержит ошибки. Подробности в transcript.json.]")
    for part in segments:
        speaker = " ".join(part["display_name"].split()) or " ".join(part["user_id"].split())
        lines.append(f"{speaker} [{_timestamp(part['start_us'])}]: {part['text']}")
    if not segments and result["complete"]:
        lines.append("Речь не распознана.")
    _write_output(output / "transcript.txt", "\n".join(lines) + "\n")
    _write_output(output / "transcript.json", json.dumps(result, ensure_ascii=False, indent=2) + "\n")
