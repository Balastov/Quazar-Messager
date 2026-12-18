"""Сравнение сервисов расшифровки на реальной записи встречи.

Запускается внутри контейнера backend на проде, скрипт читается из stdin, ничего не меняет
в базе и не трогает файлы записи (временные файлы — в /tmp контейнера):

    docker compose -f docker-compose.prod.yml --env-file .env.prod exec -T backend \
        python - --room "Тайная комната" --minutes 15 < asr_compare.py > ~/asr-compare.json

Всегда пробует то, что работает на ключах Cloudflare из настроек сервера:
  * cloudflare-whisper — то же, что сейчас (Whisper large-v3-turbo, части по 5 минут);
  * cloudflare-nova3   — Deepgram Nova-3 через тот же аккаунт Cloudflare, с разделением говорящих.
Остальные — только если передан ключ (exec -e ИМЯ=значение):
  YANDEX_API_KEY (и YANDEX_FOLDER_ID, если ключ не сервисного аккаунта), ASSEMBLYAI_API_KEY,
  GROQ_API_KEY, OPENAI_API_KEY.
Результат — один JSON в stdout, ход работы — в stderr.
"""
import argparse
import asyncio
import base64
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx
from sqlalchemy import select

from app.core import ai_providers, star_files, transcription
from app.core.database import AsyncSessionLocal
from app.models.recording import RoomRecording
from app.models.star import StarChannel

CHUNK = 300
# Цены за минуту звука (USD), декабрь 2026, для оценки стоимости часа.
PRICE_PER_MIN = {
    "cloudflare-whisper": 0.0005,
    "cloudflare-nova3": 0.0052,
    "yandex-speechkit": 0.61 / 80,   # ~0,61 ₽/мин обычный режим (отложенный ~0,15 ₽), курс ~80
    "assemblyai": 0.0025,
    "groq-whisper": 0.04 / 60,
    "openai-gpt-4o-mini-transcribe": 0.003,
}


def log(*args) -> None:
    print(*args, file=sys.stderr, flush=True)


def ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", *args], check=True, capture_output=True, timeout=600)


def speakers_text(words: list[dict], key_speaker="speaker", key_text="punctuated_word") -> str:
    lines, cur, buf = [], None, []
    for w in words:
        sp = w.get(key_speaker)
        if sp != cur and buf:
            lines.append(f"[{fmt(start)}] Говорящий {cur}: " + " ".join(buf))
            buf = []
        if not buf:
            start = w.get("start", 0)
        cur = sp
        buf.append(w.get(key_text) or w.get("word") or w.get("text") or "")
    if buf:
        lines.append(f"[{fmt(start)}] Говорящий {cur}: " + " ".join(buf))
    return "\n\n".join(lines)


def fmt(seconds) -> str:
    s = int(float(seconds or 0))
    return f"{s // 3600:02}:{s % 3600 // 60:02}:{s % 60:02}"


# --- Провайдеры ---------------------------------------------------------------------------------

async def cloudflare_whisper(flac: Path, seconds: int, tmp: Path) -> dict:
    provider = ai_providers.speech()
    if provider is None:
        raise RuntimeError("Распознавание Cloudflare не настроено на сервере")
    parts = []
    for start in range(0, seconds, CHUNK):
        part = tmp / f"w{start}.flac"
        ffmpeg("-ss", str(start), "-i", str(flac), "-t", str(CHUNK), "-c:a", "flac", str(part))
        recognized = await transcription.transcribe_timed(part.read_bytes())
        segs = recognized.segments or []
        if segs:
            parts += [f"[{fmt(start + s.start)}] {s.text.strip()}" for s in segs]
        else:
            parts.append(f"[{fmt(start)}] {recognized.text}")
        log(f"  whisper: {min(start + CHUNK, seconds)}/{seconds} с")
    return {"text": "\n".join(parts), "speakers": None}


async def cloudflare_nova3(opus: Path, seconds: int, tmp: Path) -> dict:
    keys = ai_providers.cloudflare_keys()
    if keys is None:
        raise RuntimeError("Нет ключей Cloudflare")
    url = f"https://api.cloudflare.com/client/v4/accounts/{keys.account_id}/ai/run/@cf/deepgram/nova-3"
    params = {"language": "ru", "diarize": "true", "punctuate": "true", "smart_format": "true",
              "utterances": "true"}
    async with httpx.AsyncClient(timeout=600) as client:
        r = await client.post(url, params=params, content=opus.read_bytes(),
                              headers={"Authorization": f"Bearer {keys.api_token}", "Content-Type": "audio/ogg"})
    if r.status_code >= 400:
        raise RuntimeError(f"HTTP {r.status_code}: {r.text[:500]}")
    result = r.json().get("result") or {}
    res = result.get("results") or {}
    alt = ((res.get("channels") or [{}])[0].get("alternatives") or [{}])[0]
    words = alt.get("words") or []
    speakers = len({w.get("speaker") for w in words if w.get("speaker") is not None}) or None
    text = speakers_text(words) if words else alt.get("transcript", "")
    return {"text": text, "speakers": speakers}


async def yandex(opus: Path, seconds: int, tmp: Path) -> dict:
    key = os.environ["YANDEX_API_KEY"]
    headers = {"Authorization": f"Api-Key {key}"}
    if os.environ.get("YANDEX_FOLDER_ID"):
        headers["x-folder-id"] = os.environ["YANDEX_FOLDER_ID"]
    body = {
        "content": base64.b64encode(opus.read_bytes()).decode(),
        "recognitionModel": {
            "model": "general",
            # Разметка говорящих у Яндекса — только в FULL_DATA и только для моно, не больше двух.
            "audioProcessingType": "FULL_DATA",
            "audioFormat": {"containerAudio": {"containerAudioType": "OGG_OPUS"}},
            "textNormalization": {"textNormalization": "TEXT_NORMALIZATION_ENABLED",
                                  "profanityFilter": False, "literatureText": True},
            "languageRestriction": {"restrictionType": "WHITELIST", "languageCode": ["ru-RU"]},
        },
        "speakerLabeling": {"speakerLabeling": "SPEAKER_LABELING_ENABLED"},
    }
    async with httpx.AsyncClient(timeout=120) as client:
        r = await client.post("https://stt.api.cloud.yandex.net/stt/v3/recognizeFileAsync", json=body, headers=headers)
        if r.status_code >= 400:
            raise RuntimeError(f"HTTP {r.status_code}: {r.text[:500]}")
        op = r.json()["id"]
        for _ in range(360):
            await asyncio.sleep(5)
            s = (await client.get(f"https://operation.api.cloud.yandex.net/operations/{op}", headers=headers)).json()
            if s.get("done"):
                if s.get("error"):
                    raise RuntimeError(json.dumps(s["error"], ensure_ascii=False))
                break
        else:
            raise RuntimeError("Яндекс не успел за 30 минут")
        r = await client.get("https://stt.api.cloud.yandex.net/stt/v3/getRecognition",
                             params={"operationId": op}, headers=headers)
        if r.status_code >= 400:
            raise RuntimeError(f"HTTP {r.status_code}: {r.text[:500]}")
    lines, speakers = [], set()
    for raw in r.text.splitlines():
        try:
            item = json.loads(raw).get("result", {})
        except ValueError:
            continue
        final = item.get("finalRefinement", {}).get("normalizedText") or {}
        alts = final.get("alternatives") or []
        if not alts or not alts[0].get("text"):
            continue
        tag = item.get("channelTag") or "0"
        sp = item.get("speakerTag") or item.get("speakerLabel") or tag
        speakers.add(sp)
        start_ms = int(alts[0].get("startTimeMs") or 0)
        lines.append(f"[{fmt(start_ms / 1000)}] Говорящий {sp}: {alts[0]['text']}")
    return {"text": "\n\n".join(lines), "speakers": len(speakers) or None}


async def assemblyai(opus: Path, seconds: int, tmp: Path) -> dict:
    headers = {"authorization": os.environ["ASSEMBLYAI_API_KEY"]}
    async with httpx.AsyncClient(timeout=600) as client:
        up = await client.post("https://api.assemblyai.com/v2/upload", content=opus.read_bytes(), headers=headers)
        up.raise_for_status()
        r = await client.post("https://api.assemblyai.com/v2/transcript", headers=headers, json={
            "audio_url": up.json()["upload_url"], "language_code": "ru", "speaker_labels": True,
            "speech_model": "universal"})
        if r.status_code >= 400:
            raise RuntimeError(f"HTTP {r.status_code}: {r.text[:500]}")
        tid = r.json()["id"]
        while True:
            await asyncio.sleep(5)
            s = (await client.get(f"https://api.assemblyai.com/v2/transcript/{tid}", headers=headers)).json()
            if s["status"] == "completed":
                break
            if s["status"] == "error":
                raise RuntimeError(s.get("error"))
    utt = s.get("utterances") or []
    text = "\n\n".join(f"[{fmt(u['start'] / 1000)}] Говорящий {u['speaker']}: {u['text']}" for u in utt) or s["text"]
    return {"text": text, "speakers": len({u["speaker"] for u in utt}) or None}


async def openai_like(base: str, key: str, model: str, opus: Path, seconds: int, tmp: Path) -> dict:
    out = []
    async with httpx.AsyncClient(timeout=300) as client:
        for start in range(0, seconds, CHUNK):
            part = tmp / f"o{start}.ogg"
            ffmpeg("-ss", str(start), "-i", str(opus), "-t", str(CHUNK), "-c", "copy", str(part))
            r = await client.post(f"{base}/audio/transcriptions", headers={"Authorization": f"Bearer {key}"},
                                  data={"model": model, "language": "ru", "response_format": "json"},
                                  files={"file": ("part.ogg", part.read_bytes(), "audio/ogg")})
            if r.status_code >= 400:
                raise RuntimeError(f"HTTP {r.status_code}: {r.text[:500]}")
            out.append(f"[{fmt(start)}] {r.json().get('text', '')}")
    return {"text": "\n\n".join(out), "speakers": None}


async def groq(opus, seconds, tmp):
    return await openai_like("https://api.groq.com/openai/v1", os.environ["GROQ_API_KEY"],
                             "whisper-large-v3-turbo", opus, seconds, tmp)


async def openai(opus, seconds, tmp):
    return await openai_like("https://api.openai.com/v1", os.environ["OPENAI_API_KEY"],
                             "gpt-4o-mini-transcribe", opus, seconds, tmp)


# --- Запуск -------------------------------------------------------------------------------------

async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--room", default="Тайная комната")
    ap.add_argument("--recording", help="id записи, если в комнате их несколько (по умолчанию — последняя)")
    ap.add_argument("--start", type=int, default=0, help="с какой секунды брать фрагмент")
    ap.add_argument("--minutes", type=int, default=15, help="длина фрагмента, 0 — вся запись")
    args = ap.parse_args()

    async with AsyncSessionLocal() as db:
        await ai_providers.load(db)
        q = (select(RoomRecording, StarChannel.name).join(StarChannel, StarChannel.id == RoomRecording.channel_id)
             .where(RoomRecording.status == "finished"))
        q = q.where(RoomRecording.id == args.recording) if args.recording else \
            q.where(StarChannel.name.ilike(f"%{args.room}%"))
        rows = (await db.execute(q.order_by(RoomRecording.started_at.desc()))).all()
    if not rows:
        log(f"Нет сохранённых записей в комнате «{args.room}»")
        sys.exit(1)
    for rec, name in rows[:10]:
        log(f"  запись {rec.id} «{name}» {rec.started_at:%d.%m.%Y %H:%M} {rec.title or ''}")
    rec, room = rows[0]
    source = star_files.file_path(rec.audio_file_id)
    log(f"Беру {rec.id} от {rec.started_at:%d.%m.%Y %H:%M}")

    with tempfile.TemporaryDirectory() as d:
        tmp = Path(d)
        cut = ["-ss", str(args.start)] + (["-t", str(args.minutes * 60)] if args.minutes else [])
        flac, opus = tmp / "a.flac", tmp / "a.ogg"
        ffmpeg(*cut, "-i", str(source), "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "flac", str(flac))
        ffmpeg("-i", str(flac), "-c:a", "libopus", "-b:a", "32k", str(opus))
        seconds = int(float(subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(flac)],
            capture_output=True, text=True, check=True).stdout))
        log(f"Фрагмент: {seconds} с с {args.start}-й секунды")

        runs = {"cloudflare-whisper": lambda: cloudflare_whisper(flac, seconds, tmp),
                "cloudflare-nova3": lambda: cloudflare_nova3(opus, seconds, tmp)}
        optional = {"yandex-speechkit": ("YANDEX_API_KEY", yandex), "assemblyai": ("ASSEMBLYAI_API_KEY", assemblyai),
                    "groq-whisper": ("GROQ_API_KEY", groq),
                    "openai-gpt-4o-mini-transcribe": ("OPENAI_API_KEY", openai)}
        for name, (env, fn) in optional.items():
            if os.environ.get(env):
                runs[name] = (lambda fn=fn: fn(opus, seconds, tmp))

        results = {}
        for name, run in runs.items():
            log(f"→ {name}")
            t0 = time.monotonic()
            try:
                out = await run()
                results[name] = {"ok": True, "seconds_taken": round(time.monotonic() - t0, 1), **out}
            except Exception as e:  # noqa: BLE001 — сравнение не должно падать из-за одного сервиса
                results[name] = {"ok": False, "seconds_taken": round(time.monotonic() - t0, 1),
                                 "error": f"{type(e).__name__}: {e}"[:800]}
            results[name]["usd_per_hour"] = round(PRICE_PER_MIN.get(name, 0) * 60, 3)
            log(f"  {'ок' if results[name]['ok'] else 'ошибка'} за {results[name]['seconds_taken']} с")

    print(json.dumps({"recording": rec.id, "room": room, "started_at": rec.started_at.isoformat(),
                      "fragment_start": args.start, "fragment_seconds": seconds, "results": results},
                     ensure_ascii=False, indent=1))


if __name__ == "__main__":
    asyncio.run(main())
