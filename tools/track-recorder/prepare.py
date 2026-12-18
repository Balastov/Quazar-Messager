"""Подготовить речевые фрагменты из манифеста серверного рекордера."""

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, Iterable, Iterator

SAMPLE_RATE = 16_000
RTP_RATE = 48_000
WINDOW = 512
SAMPLE_BYTES = 2
MAX_RECORDING_SEC = 4 * 60 * 60
MAX_CHUNK = 25 * SAMPLE_RATE
# Соседние фразы одного участника склеиваем, если пауза между ними не длиннее этой: Whisper
# на кусках в 1–2 секунды хуже ставит знаки и чаще выдумывает, а каждый кусок — отдельный запрос.
MAX_JOIN_GAP = 2 * SAMPLE_RATE


@dataclass(frozen=True)
class TrackFragment:
    source: Path
    name: str
    user_id: str
    display_name: str
    participant_id: str
    track_id: str
    offset_us: int
    duration_samples: int
    clock: str


def load_manifest(path: Path) -> tuple[dict, list[TrackFragment]]:
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict) or type(manifest.get("version")) is not int or manifest["version"] != 1:
        raise ValueError("Нужен манифест записи версии 1")
    root = path.resolve().parent
    tracks = manifest.get("tracks")
    errors = manifest.get("errors", [])
    if not isinstance(tracks, list) or not isinstance(errors, list) or not all(isinstance(item, str) for item in errors):
        raise ValueError("Некорректный список треков или ошибок записи")
    fragments: list[TrackFragment] = []
    seen: set[Path] = set()
    for track in tracks:
        if not isinstance(track, dict) or not isinstance(track.get("segments"), list):
            raise ValueError("Некорректный трек")
        ids = ("user_id", "display_name", "participant_id", "track_id")
        if not all(isinstance(track.get(key), str) and (track[key] or key == "display_name") for key in ids):
            raise ValueError("В треке не хватает идентификатора участника или дорожки")
        for segment in track["segments"]:
            if not isinstance(segment, dict):
                raise ValueError("Некорректный фрагмент дорожки")
            name, offset, duration, clock = (segment.get(key) for key in ("file", "offset_us", "duration_samples", "clock"))
            if not isinstance(name, str) or Path(name).name != name or Path(name).suffix.lower() != ".ogg":
                raise ValueError("Файл дорожки должен быть OGG в папке записи")
            source = (root / name).resolve()
            if source.parent != root or not source.is_file() or source in seen:
                raise ValueError(f"Файл дорожки недоступен или указан повторно: {name}")
            seen.add(source)
            if (type(offset) is not int or offset < 0 or type(duration) is not int
                    or not 0 < duration <= MAX_RECORDING_SEC * RTP_RATE
                    or clock not in ("packet_arrival", "rtcp_sender_report")):
                raise ValueError(f"Некорректная шкала времени дорожки: {name}")
            fragments.append(TrackFragment(
                source, name, track["user_id"], track["display_name"], track["participant_id"],
                track["track_id"], offset, duration, clock,
            ))
    return manifest, fragments


def speech_intervals(probabilities: Iterable[float], total: int, threshold: float) -> Iterator[tuple[int, int]]:
    """Границы в отсчётах исходного PCM. Состояние относится к одному OGG."""
    min_silence = 300 * SAMPLE_RATE // 1000
    min_speech = 160 * SAMPLE_RATE // 1000
    pad = 120 * SAMPLE_RATE // 1000
    stop_threshold = max(0.01, threshold - 0.15)
    start: int | None = None
    quiet: int | None = None
    for frame, probability in enumerate(probabilities):
        position = frame * WINDOW
        if start is None:
            if probability >= threshold:
                start = position
            continue
        if probability >= stop_threshold:
            quiet = None
        elif quiet is None:
            quiet = position
        if quiet is not None and position - quiet >= min_silence:
            if quiet - start >= min_speech:
                yield max(0, start - pad), min(total, quiet + pad)
            start = quiet = None
    if start is not None:
        end = quiet if quiet is not None else total
        if end - start >= min_speech:
            yield max(0, start - pad), min(total, end + pad)


def joined(intervals: Iterable[tuple[int, int]]) -> Iterator[tuple[int, int]]:
    """Склеить близкие фразы в куски до MAX_CHUNK; длинную речь потом режет chunks()."""
    current: tuple[int, int] | None = None
    for start, end in intervals:
        if current and start - current[1] <= MAX_JOIN_GAP and end - current[0] <= MAX_CHUNK:
            current = (current[0], end)
            continue
        if current:
            yield current
        current = (start, end)
    if current:
        yield current


def chunks(intervals: Iterable[tuple[int, int]]) -> Iterator[tuple[int, int]]:
    for start, end in intervals:
        while end - start > MAX_CHUNK:
            cut = start + MAX_CHUNK
            yield start, cut
            start = cut
        if start < end:
            yield start, end


class Silero:
    """CPU inference with the recurrent state reset for each source fragment."""

    def __init__(self, path: Path):
        import numpy as np
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.intra_op_num_threads = options.inter_op_num_threads = 1
        try:
            self.session = ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])
        except Exception as error:
            raise ValueError(f"Не удалось открыть модель Silero: {error}") from error
        self.np = np

    def probabilities(self, pcm: BinaryIO) -> Iterator[float]:
        np = self.np
        state = np.zeros((2, 1, 128), dtype=np.float32)
        samples = np.zeros((1, 64 + WINDOW), dtype=np.float32)
        rate = np.array(SAMPLE_RATE, dtype=np.int64)
        while frame := pcm.read(WINDOW * SAMPLE_BYTES):
            values = np.frombuffer(frame, dtype="<i2")
            samples[0, 64:] = 0
            samples[0, 64:64 + len(values)] = values / 32768
            probability, state = self.session.run(["output", "stateN"], {"input": samples, "state": state, "sr": rate})
            yield float(probability.item())
            samples[0, :64] = samples[0, -64:]


def decode(fragment: TrackFragment, pcm: BinaryIO, ffmpeg: str) -> int:
    # Opus frames have an integral number of samples at 16 kHz. A one-sample
    # allowance accounts for rounding at a resampler boundary.
    expected = (fragment.duration_samples * SAMPLE_RATE + RTP_RATE // 2) // RTP_RATE
    completed = subprocess.run(
        [
            ffmpeg, "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe",
            "-f", "ogg", "-i", str(fragment.source), "-t", str(expected / SAMPLE_RATE + 1),
            "-map", "0:a:0", "-ac", "1", "-ar", str(SAMPLE_RATE),
            "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1",
        ],
        stdout=pcm, stderr=subprocess.PIPE, timeout=300,
    )
    if completed.returncode:
        raise ValueError(f"FFmpeg не смог прочитать {fragment.name}: {completed.stderr.decode(errors='replace').strip()}")
    size = pcm.seek(0, 2)
    total = size // SAMPLE_BYTES
    if size % SAMPLE_BYTES or total <= 0 or abs(total - expected) > 1:
        raise ValueError(f"{fragment.name}: длительность аудио не совпала с манифестом")
    pcm.seek(0)
    return total


def write_chunk(path: Path, pcm: BinaryIO, start: int, end: int) -> None:
    pcm.seek(start * SAMPLE_BYTES)
    with path.open("xb") as file, wave.open(file, "wb") as target:
        target.setparams((1, SAMPLE_BYTES, SAMPLE_RATE, 0, "NONE", "not compressed"))
        target.writeframes(pcm.read((end - start) * SAMPLE_BYTES))


def prepare(manifest_path: Path, output: Path, vad: Silero, ffmpeg: str, threshold: float) -> dict:
    manifest, fragments = load_manifest(manifest_path)
    output.mkdir(mode=0o700)
    try:
        results = []
        for fragment in fragments:
            with tempfile.TemporaryFile(dir=output) as pcm:
                total = decode(fragment, pcm, ffmpeg)
                intervals = speech_intervals(vad.probabilities(pcm), total, threshold)
                speech_chunks = list(chunks(joined(intervals)))
                for start, end in speech_chunks:
                    name = f"speech-{len(results) + 1:05d}.wav"
                    write_chunk(output / name, pcm, start, end)
                    results.append({
                        "file": name,
                        "user_id": fragment.user_id,
                        "display_name": fragment.display_name,
                        "participant_id": fragment.participant_id,
                        "track_id": fragment.track_id,
                        "source_file": fragment.name,
                        "source_clock": fragment.clock,
                        "source_start_sample": start,
                        "source_end_sample": end,
                        "start_us": fragment.offset_us + start * 1_000_000 // SAMPLE_RATE,
                        "end_us": fragment.offset_us + end * 1_000_000 // SAMPLE_RATE,
                    })
        results.sort(key=lambda result: (result["start_us"], result["end_us"], result["file"]))
        index = {
            "version": 1,
            "room": manifest.get("room"),
            "started_at": manifest.get("started_at"),
            "sample_rate": SAMPLE_RATE,
            "vad_threshold": threshold,
            "source_errors": manifest.get("errors", []),
            "source_fragments": len(fragments),
            "chunks": results,
        }
        pending = output / "speech.json.part"
        pending.write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        pending.rename(output / "speech.json")
        return index
    except BaseException:
        shutil.rmtree(output)
        raise


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path, help="manifest.json, созданный рекордером")
    parser.add_argument("--model", type=Path, required=True, help="локальный silero_vad.onnx")
    parser.add_argument("--out", type=Path, required=True, help="новая папка для WAV и speech.json")
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--threshold", type=float, default=0.5)
    options = parser.parse_args()
    if not 0.0 < options.threshold < 1.0:
        parser.error("--threshold должен быть между 0 и 1")
    if not options.model.is_file():
        parser.error("--model должен указывать на локальный файл модели")
    try:
        index = prepare(options.manifest, options.out, Silero(options.model), options.ffmpeg, options.threshold)
    except (OSError, ValueError, ImportError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"Не удалось подготовить запись: {error}", file=sys.stderr)
        return 1
    print(f"{options.out / 'speech.json'}: речевых фрагментов — {len(index['chunks'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
