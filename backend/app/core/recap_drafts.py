"""Черновик итогов встречи от ИИ по готовой расшифровке записи (Cloudflare Workers AI).

Расшифровку уже отправляли в Cloudflare с согласия того, кто её запросил; черновик готовится
от его имени тем же аккаунтом. Черновик ничего не публикует и не создаёт задач — его видит
редактор итогов, проверяет и сохраняет. Текст встречи и ответ модели не логируются.
"""
import asyncio
import json
import logging
import re
from datetime import date, datetime, timedelta, timezone
from uuid import uuid4
from zoneinfo import ZoneInfo

import httpx
from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core import recording_tracks, transcription
from app.core.config import settings
from app.models.meeting_recap import RecapDraft
from app.models.recording import RecordingTracks, RoomRecording
from app.models.star import StarMember
from app.models.transcription import RecordingTranscript, TranscriptionUsage
from app.models.user import User

log = logging.getLogger(__name__)

MODELS = {"@cf/openai/gpt-oss-120b"}
MOSCOW = ZoneInfo("Europe/Moscow")
# ~4 часа речи; длиннее — берём начало и конец, середину сокращаем.
MAX_TRANSCRIPT_CHARS = 240_000
MAX_ACTIONS, MAX_TITLE, MAX_DECISIONS, MAX_ACTION_TITLE = 10, 120, 1400, 160
WEEKDAYS = ["понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье"]

SYSTEM = """Ты помогаешь подвести итоги рабочей встречи по её расшифровке.
Расшифровка сделана автоматически: в ней бывают ошибки распознавания, повторы и обрывки фраз.
Пиши по-русски, коротко и по делу, без воды и без выдумок: только то, что есть в расшифровке.
Ответ — строго один JSON-объект без пояснений и без Markdown:
{"title": "тема встречи, до 120 символов",
 "decisions": "что решили — каждый пункт с новой строки и начинается с «• »; пусто, если решений не было",
 "actions": [{"title": "что сделать, до 160 символов, начинается с глагола",
              "assignee_id": "id участника из списка или null",
              "due_on": "ГГГГ-ММ-ДД или null"}]}
Поручения — только явные договорённости «кто-то сделает что-то», не больше 10.
assignee_id бери только из списка участников; если не ясно, кто исполнитель, — null.
Срок ставь, только если его назвали («к пятнице», «до 15-го»); считай от даты встречи."""


def configured() -> bool:
    return transcription.configured() and settings.CLOUDFLARE_RECAP_MODEL in MODELS


# --- Текст для модели -------------------------------------------------------------------------

def clip(transcript: str) -> str:
    transcript = transcript.strip()
    if len(transcript) <= MAX_TRANSCRIPT_CHARS:
        return transcript
    half = MAX_TRANSCRIPT_CHARS // 2
    return transcript[:half] + "\n\n[… середина встречи сокращена …]\n\n" + transcript[-half:]


def member_lines(members: list[tuple[StarMember, User]]) -> str:
    lines = []
    for member, user in members:
        names = [user.display_name, f"@{user.username}"]
        if member.pseudonym and member.pseudonym not in names:
            names.append(member.pseudonym)
        lines.append(f"{user.id} — " + " / ".join(names))
    return "\n".join(lines)


def prompt(transcript: str, members: list[tuple[StarMember, User]], meeting_day: date, source: str) -> str:
    kind = ("Расшифровка по участникам: перед репликой — имя говорящего." if source == "speakers"
            else "Общая расшифровка звука: говорящие не подписаны, исполнителей угадывай только по обращениям по имени.")
    return (f"Дата встречи: {meeting_day.isoformat()}, {WEEKDAYS[meeting_day.weekday()]}.\n"
            f"Участники Звезды (id — как их называют):\n{member_lines(members)}\n\n{kind}\n\n"
            f"Расшифровка:\n{clip(transcript)}")


# --- Ответ модели -----------------------------------------------------------------------------

def reply_text(payload: object) -> str:
    """Текст ответа из разных форматов Workers AI: response / chat completions / responses API."""
    result = payload.get("result") if isinstance(payload, dict) else None
    if isinstance(result, dict):
        response = result.get("response")
        if isinstance(response, dict):
            return json.dumps(response, ensure_ascii=False)
        if isinstance(response, str) and response.strip():
            return response
        choices = result.get("choices")
        if isinstance(choices, list) and choices:
            message = choices[0].get("message") if isinstance(choices[0], dict) else None
            if isinstance(message, dict) and isinstance(message.get("content"), str):
                return message["content"]
        output = result.get("output")
        if isinstance(output, list):
            parts = [part.get("text", "") for item in output if isinstance(item, dict) and item.get("type") == "message"
                     for part in item.get("content", []) if isinstance(part, dict) and part.get("type") == "output_text"]
            if any(parts):
                return "".join(parts)
    raise ValueError("no text")


def first_json_object(raw: str) -> dict:
    raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw.strip())
    start = raw.find("{")
    if start < 0:
        raise ValueError("no json")
    value, _ = json.JSONDecoder().raw_decode(raw[start:])
    if not isinstance(value, dict):
        raise ValueError("not an object")
    return value


def _line(value: object, limit: int) -> str:
    return " ".join(str(value).split())[:limit].strip() if isinstance(value, (str, int, float)) else ""


def clean(value: dict, member_ids: set[str], meeting_day: date, default_title: str) -> dict:
    """Только то, что примет редактор итогов: длины, исполнители из Звезды, разумные сроки."""
    title = _line(value.get("title"), MAX_TITLE) or default_title
    decisions = value.get("decisions")
    if isinstance(decisions, list):
        decisions = "\n".join(f"• {_line(item, 400).lstrip('•- ').strip()}" for item in decisions if _line(item, 400))
    decisions = "\n".join(line.rstrip() for line in str(decisions or "").strip().splitlines() if line.strip())
    if len(decisions) > MAX_DECISIONS:
        decisions = decisions[:MAX_DECISIONS].rsplit("\n", 1)[0] if "\n" in decisions[:MAX_DECISIONS] else decisions[:MAX_DECISIONS]
    actions = []
    for item in value.get("actions") or []:
        if not isinstance(item, dict) or len(actions) >= MAX_ACTIONS:
            continue
        action_title = _line(item.get("title"), MAX_ACTION_TITLE)
        if not action_title:
            continue
        assignee = item.get("assignee_id")
        due = None
        try:
            parsed = date.fromisoformat(str(item.get("due_on")))
            if meeting_day - timedelta(days=1) <= parsed <= meeting_day + timedelta(days=366):
                due = parsed.isoformat()
        except ValueError:
            pass
        actions.append({"id": str(uuid4()), "title": action_title,
                        "assignee_id": assignee if assignee in member_ids else None, "due_on": due})
    return {"title": title, "decisions": decisions, "actions": actions}


async def ask_model(system: str, user: str, *, transport: httpx.AsyncBaseTransport | None = None) -> str:
    account = settings.CLOUDFLARE_ACCOUNT_ID.strip()
    # Ни URL, ни модель не приходят от клиента.
    if not re.fullmatch(r"[a-fA-F0-9]{32}", account) or settings.CLOUDFLARE_RECAP_MODEL not in MODELS:
        raise HTTPException(503, "Проверьте настройки Cloudflare на сервере")
    url = f"https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/{settings.CLOUDFLARE_RECAP_MODEL}"
    body = {"messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "max_tokens": 6000, "temperature": 0.2}
    try:
        async with httpx.AsyncClient(timeout=180, transport=transport) as client:
            response = await client.post(url, json=body, headers={
                "Authorization": f"Bearer {settings.CLOUDFLARE_API_TOKEN.strip()}"})
        if response.status_code == 429:
            raise HTTPException(429, "Лимит Cloudflare исчерпан. Попробуйте позже")
        response.raise_for_status()
        payload = response.json()
        if not isinstance(payload, dict) or payload.get("success") is False:
            raise ValueError("unsuccessful")
        return reply_text(payload)
    except (httpx.HTTPError, ValueError):
        raise HTTPException(502, "ИИ не смог подготовить черновик. Попробуйте позже") from None


async def generate(transcript: str, members: list[tuple[StarMember, User]], meeting_day: date, source: str,
                   default_title: str, *, transport: httpx.AsyncBaseTransport | None = None) -> dict:
    user = prompt(transcript, members, meeting_day, source)
    ids = {u.id for _, u in members}
    for attempt in range(2):
        raw = await ask_model(SYSTEM, user if attempt == 0 else user + "\n\nВерни только JSON-объект.",
                              transport=transport)
        try:
            return clean(first_json_object(raw), ids, meeting_day, default_title)
        except (ValueError, json.JSONDecodeError):
            continue
    raise HTTPException(502, "ИИ ответил не по формату. Попробуйте ещё раз")


# --- Очередь ----------------------------------------------------------------------------------

async def transcript_of(db: AsyncSession, recording_id: str) -> tuple[str, str] | None:
    """Лучшая готовая расшифровка: по участникам, иначе общая. (источник, текст) или None."""
    tracks = await db.get(RecordingTracks, recording_id)
    if tracks and tracks.status == "ready":
        try:
            text_ = await asyncio.to_thread(recording_tracks.transcript_path(recording_id).read_text, "utf-8")
            if text_.strip():
                return "speakers", text_
        except OSError:
            pass
    mixed = await db.get(RecordingTranscript, recording_id)
    if mixed and mixed.status == "ready" and mixed.text.strip():
        return "mixed", mixed.text
    return None


async def enqueue(db: AsyncSession, recording_id: str, requested_by: str | None, source: str,
                  *, force: bool = False) -> None:
    """Расшифровка готова — поставить черновик в очередь. Готовый черновик по участникам
    не заменяем черновиком по общей расшифровке (он точнее), если не попросили явно."""
    if not configured():
        return
    draft = await db.get(RecapDraft, recording_id, with_for_update=True)
    if draft and draft.status in ("queued", "running"):
        return  # уже готовится — второй запрос ничего не добавит
    if draft and not force and draft.status == "ready" and (draft.source == "speakers" or draft.source == source):
        return
    if not draft:
        draft = RecapDraft(recording_id=recording_id, source=source)
        db.add(draft)
    draft.status, draft.source, draft.error, draft.requested_by = "queued", source, None, requested_by
    await db.commit()


async def reserve(db: AsyncSession, user_id: str | None) -> None:
    """Дневной лимит черновиков на инсталляцию (бесплатные нейроны Cloudflare общие с ASR)."""
    user = await db.get(User, user_id) if user_id else None
    limit = settings.RECAP_DRAFTS_PER_DAY
    stmt = insert(TranscriptionUsage).values(
        day=datetime.now(timezone.utc).date(), bucket="recap-drafts", seconds=0, requests=1,
    ).on_conflict_do_update(
        index_elements=[TranscriptionUsage.day, TranscriptionUsage.bucket],
        set_={"requests": TranscriptionUsage.requests + 1},
        where=None if user and user.is_superuser else TranscriptionUsage.requests < limit,
    ).returning(TranscriptionUsage.requests)
    if (not (user and user.is_superuser) and limit <= 0) or (await db.execute(stmt)).scalar_one_or_none() is None:
        await db.rollback()
        raise HTTPException(429, "Дневной лимит черновиков итогов исчерпан. Завтра можно снова")
    await db.commit()


async def process(factory: async_sessionmaker, recording_id: str,
                  *, transport: httpx.AsyncBaseTransport | None = None) -> None:
    try:
        async with factory() as db:
            draft = await db.get(RecapDraft, recording_id)
            rec = await db.get(RoomRecording, recording_id)
            if not draft or draft.status not in ("queued", "running"):
                return
            if not rec or rec.status not in ("finished", "expired") or not rec.message_id:
                draft.status, draft.error = "failed", "Запись встречи недоступна"
                await db.commit()
                return
            found = await transcript_of(db, recording_id)
            if not found:
                draft.status, draft.error = "failed", "Расшифровка встречи ещё не готова"
                await db.commit()
                return
            source, transcript = found
            members = list((await db.execute(
                select(StarMember, User).join(User, User.id == StarMember.user_id)
                .where(StarMember.star_id == rec.star_id, StarMember.role != "visitor")
                .order_by(StarMember.joined_at).limit(300)
            )).all())
            started = rec.started_at or datetime.now(timezone.utc)
            meeting_day = started.astimezone(MOSCOW).date()
            draft.status, draft.source = "running", source
            requested_by = draft.requested_by
            await db.commit()
            await reserve(db, requested_by)
        content = await generate(transcript, members, meeting_day, source, "Итоги встречи", transport=transport)
        async with factory() as db:
            draft = await db.get(RecapDraft, recording_id)
            if draft and draft.status == "running":
                draft.status, draft.content, draft.error = "ready", content, None
                await db.commit()
    except HTTPException as exc:
        async with factory() as db:
            draft = await db.get(RecapDraft, recording_id)
            if draft:
                draft.status, draft.error = "failed", str(exc.detail)[:300]
                await db.commit()
    except Exception:
        log.error("Recap draft failed: %s", recording_id)
        async with factory() as db:
            draft = await db.get(RecapDraft, recording_id)
            if draft:
                draft.status, draft.error = "failed", "Не удалось подготовить черновик. Попробуйте ещё раз"
                await db.commit()


async def run_next(factory: async_sessionmaker) -> bool:
    if not configured():
        return False
    async with factory() as db:
        ids = (await db.scalars(select(RecapDraft.recording_id).where(
            RecapDraft.status.in_(("queued", "running"))).order_by(RecapDraft.updated_at).limit(10))).all()
    for recording_id in ids:
        async with factory() as guard:
            locked = (await guard.execute(text("SELECT pg_try_advisory_xact_lock(hashtextextended(:key, 0))"),
                                          {"key": f"recap-draft:{recording_id}"})).scalar_one()
            if locked:
                await process(factory, recording_id)
                return True
    return False


async def run_forever(factory: async_sessionmaker) -> None:
    while True:
        try:
            if await run_next(factory):
                continue
        except Exception:
            log.error("Recap draft queue unavailable")
        await asyncio.sleep(5)
