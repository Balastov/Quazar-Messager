"""Чат Комнаты для гостя по ссылке, у которого нет аккаунта.

Гость видит только переписку от своего входа до выхода: что было раньше — ни сообщений, ни цитат из
них, ни файлов. Вышел — чат закрыт, вошёл снова — это уже новый гость с пустой лентой. Окно считает
сервер по посещениям (RoomVisit), гость доказывает, что он — это он, ключом из ответа на вход.

Из ленты отдаём текст, файлы и сообщения ботов. Ветки, опросы, записи и итоги встреч — участникам.
Сообщение гостя — обычное, без отправителя: bot_kind="guest", bot_name — «Имя (гость)», ref_id —
его посещение (по нему узнаём свои).
"""

import hashlib
import hmac
import re
import time
from collections import defaultdict, deque
from collections.abc import Callable
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import Select, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.guests import Db, _active_link, _check_guest, _now
from app.api.star_files import StarFileLinkOut, file_url, store_upload
from app.api.stars import _broadcast, _messages_out, bot_targets
from app.core import bots, markup, meeting_privacy, notify, pseudonyms, room_chat
from app.core import stars as rules
from app.core.config import settings
from app.models.room_visit import RoomVisit
from app.models.star import Star, StarChannel, StarFile, StarMessage
from app.models.user import User
from app.schemas.star import StarFileOut

router = APIRouter(prefix="/guest", tags=["guests"])

KIND = "guest"
_STICKER = re.compile(r"^STK1:[a-z0-9_]{2,32}/[A-Za-z0-9_-]{1,64}$")  # web/src/stickers/format.ts
SHOWN = ("text", "file", "bot")
PAGE = 200
RATE = 20  # сообщений и файлов в минуту от одного гостя
# Ссылка на файл — ровно на открытие: гость вышел — новых не получит.
FILE_LINK_SEC = 300
_sent: dict[str, deque[float]] = defaultdict(deque)


class GuestKey(BaseModel):
    identity: str = Field(max_length=120)
    secret: str = Field(max_length=128)


class GuestSend(GuestKey):
    text: str = Field(default="", max_length=rules.MAX_MESSAGE_LENGTH)
    file_id: str | None = Field(default=None, max_length=36)
    # Ключ файла из ответа на загрузку: файл загрузил именно этот гость.
    file_key: str = Field(default="", max_length=128)


class GuestQuote(BaseModel):
    author: str
    text: str


class GuestMessageOut(BaseModel):
    id: str
    author: str
    mine: bool
    bot: bool
    text: str
    file: StarFileOut | None
    reply_to: GuestQuote | None
    created_at: datetime
    edited_at: datetime | None


class GuestFileOut(BaseModel):
    file: StarFileOut
    key: str


def _rate(identity: str) -> None:
    now = time.monotonic()
    # Гости разовые: кто давно молчит, того забываем.
    for key in [k for k, times in _sent.items() if not times or now - times[-1] > 60]:
        del _sent[key]
    recent = _sent[identity]
    while recent and now - recent[0] > 60:
        recent.popleft()
    if len(recent) >= RATE:
        raise HTTPException(status_code=429, detail="Слишком много сообщений — подождите минуту")
    recent.append(now)


def _file_key(identity: str, file_id: str) -> str:
    key = hashlib.sha256(f"quazar-guest-file:{settings.JWT_SECRET}".encode()).digest()
    return hmac.new(key, f"{identity}:{file_id}".encode(), hashlib.sha256).hexdigest()


async def _enter(db: AsyncSession, code: str, identity: str, secret: str) -> tuple[Star, StarChannel, list[RoomVisit]]:
    """Гость сейчас в Комнате: она сама и его посещения (после обрыва связи их может быть несколько)."""
    link, star, channel = await _active_link(db, code)
    _check_guest(link, identity, secret)
    visits = list((await db.scalars(
        select(RoomVisit).where(RoomVisit.channel_id == channel.id, RoomVisit.identity == identity)
        .order_by(RoomVisit.joined_at)
    )).all())
    if not room_chat.has_chat(channel) or not visits or all(v.left_at for v in visits):
        raise HTTPException(status_code=409, detail="Чат виден, пока вы в Комнате")
    return star, channel, visits


def _in_window(visits: list[RoomVisit]):
    return or_(*[
        (StarMessage.created_at >= v.joined_at) & (StarMessage.created_at <= v.left_at) if v.left_at
        else StarMessage.created_at >= v.joined_at
        for v in visits
    ])


def _visible(channel: StarChannel, visits: list[RoomVisit]):
    return (
        select(StarMessage, User).outerjoin(User, User.id == StarMessage.sender_id)
        .where(StarMessage.channel_id == channel.id, StarMessage.thread_id.is_(None),
               StarMessage.kind.in_(SHOWN), _in_window(visits))
    )


async def _out(
    db: AsyncSession, star: Star, channel: StarChannel, visits: list[RoomVisit], rows: list[tuple[StarMessage, User | None]]
) -> list[GuestMessageOut]:
    mine = {v.id for v in visits}
    return await render(db, star, _visible(channel, visits), rows, lambda m: m.ref_id in mine)


async def render(
    db: AsyncSession, star: Star, visible: Select, rows: list[tuple[StarMessage, User | None]],
    mine: Callable[[StarMessage], bool],
) -> list[GuestMessageOut]:
    """Лента для того, кто не участник Звезды. visible — запрос всех сообщений, которые ему видны."""
    names: dict[str, str] = {}

    async def author(message: StarMessage, user: User | None) -> str:
        if user is None:
            return message.bot_name or "Бывший участник"
        if user.id not in names:
            names[user.id] = await pseudonyms.name_in_star(db, star.id, user) or user.display_name
        return names[user.id]

    # Цитата — только если и само сообщение было при госте.
    quoted_ids = {m.reply_to_id for m, _ in rows if m.reply_to_id}
    quotes: dict[str, GuestQuote] = {}
    if quoted_ids:
        for m, u in (await db.execute(visible.where(StarMessage.id.in_(quoted_ids)))).all():
            quotes[m.id] = GuestQuote(author=await author(m, u), text=_text(m)[:300])
    files = {}
    ids = [m.id for m, _ in rows if m.kind == "file"]
    if ids:
        hidden = await meeting_privacy.hidden_file_ids(db, star.id, None)
        for f in await db.scalars(select(StarFile).where(StarFile.message_id.in_(ids))):
            if f.id not in hidden:
                files[f.message_id] = StarFileOut.of(f)
    return [
        GuestMessageOut(
            id=m.id, author=await author(m, u), mine=m.bot_kind == KIND and mine(m), bot=m.kind == "bot",
            text=_text(m), file=files.get(m.id), reply_to=quotes.get(m.reply_to_id) if m.reply_to_id else None,
            created_at=m.created_at, edited_at=m.edited_at,
        )
        for m, u in rows
    ]


def _text(message: StarMessage) -> str:
    return "Стикер" if _STICKER.match(message.text) else message.text


@router.post("/{code}/chat", response_model=list[GuestMessageOut])
async def guest_messages(code: str, body: GuestKey, db: Db):
    """Переписка с момента входа гостя (POST: ключу гостя не место в адресе и журналах)."""
    star, channel, visits = await _enter(db, code, body.identity, body.secret)
    rows = (await db.execute(_visible(channel, visits).order_by(StarMessage.created_at.desc()).limit(PAGE))).all()
    return await _out(db, star, channel, visits, [(m, u) for m, u in reversed(rows)])


@router.post("/{code}/chat/files", response_model=GuestFileOut, status_code=201)
async def guest_upload(
    code: str, request: Request, db: Db,
    identity: Annotated[str, Header(alias="X-Guest-Identity", max_length=120)],
    secret: Annotated[str, Header(alias="X-Guest-Secret", max_length=128)],
    name: str = Query(..., min_length=1, max_length=1024),
):
    """Тело — сам файл. Место — из общего места Звезды, один файл — не больше, чем без Premium."""
    star, channel, _ = await _enter(db, code, identity, secret)
    _rate(identity)
    file = await store_upload(db, star, channel, request, name, None)
    return GuestFileOut(file=StarFileOut.of(file), key=_file_key(identity, file.id))


@router.post("/{code}/chat/files/{file_id}/link", response_model=StarFileLinkOut)
async def guest_file_link(code: str, file_id: str, body: GuestKey, db: Db):
    """Короткая ссылка на файл из видимой гостю части чата."""
    star, channel, visits = await _enter(db, code, body.identity, body.secret)
    return await link_to(db, star, _visible(channel, visits), file_id)


async def link_to(db: AsyncSession, star: Star, visible: Select, file_id: str) -> StarFileLinkOut:
    file = await db.get(StarFile, file_id)
    seen = file and file.message_id and file.id not in await meeting_privacy.hidden_file_ids(db, star.id, None) and (
        await db.execute(visible.where(StarMessage.id == file.message_id))
    ).first()
    if not seen:
        raise HTTPException(status_code=404, detail="Файл не найден")
    return file_url(star.id, file.id, FILE_LINK_SEC)


@router.post("/{code}/chat/messages", response_model=GuestMessageOut, status_code=201)
async def guest_send(code: str, body: GuestSend, db: Db):
    star, channel, visits = await _enter(db, code, body.identity, body.secret)
    visit = next(v for v in reversed(visits) if v.left_at is None)
    message = await post(
        db, star, channel, body, author=(visit.guest_name or "Гость")[:48], ref_id=visit.id,
        own=StarMessage.ref_id.in_([v.id for v in visits]),
    )
    return (await _out(db, star, channel, visits, [(message, None)]))[0]


async def post(
    db: AsyncSession, star: Star, channel: StarChannel, body: GuestSend, *, author: str, own,
    ref_id: str | None = None, person_id: str | None = None,
) -> StarMessage:
    """Сообщение от того, кто не участник Звезды: в базу, всем в ленту и в уведомления. own — «это его сообщения»."""
    text = body.text.strip()
    if not text and not body.file_id:
        raise HTTPException(status_code=422, detail="Сообщение не может быть пустым")
    if rules.find_banned_word(text, star.banned_words):
        raise HTTPException(status_code=422, detail="В сообщении есть запрещённое в этой Звезде слово")
    if channel.slow_mode_sec:
        last = (await db.execute(select(func.max(StarMessage.created_at)).where(
            StarMessage.channel_id == channel.id, StarMessage.bot_kind == KIND,
            own,
        ))).scalar_one_or_none()
        wait = channel.slow_mode_sec - (_now() - last).total_seconds() if last else 0
        if wait > 0:
            raise HTTPException(status_code=429, detail=f"Медленный режим: следующее сообщение через {int(wait) + 1} с")
    _rate(body.identity)
    file = None
    if body.file_id:
        if hmac.compare_digest(body.file_key.encode(), _file_key(body.identity, body.file_id).encode()):
            file = (await db.execute(select(StarFile).where(
                StarFile.id == body.file_id, StarFile.channel_id == channel.id, StarFile.message_id.is_(None),
            ).with_for_update())).scalar_one_or_none()
        if not file:
            raise HTTPException(status_code=422, detail="Файл не найден — загрузите его снова")
    message = StarMessage(
        star_id=star.id, channel_id=channel.id, sender_id=None, text=text, kind="file" if file else "text",
        bot_name=author, bot_kind=KIND, ref_id=ref_id, person_id=person_id,
    )
    db.add(message)
    await db.flush()
    if file:
        file.message_id = message.id
    await db.commit()
    event = (await _messages_out(db, [(message, None)]))[0].model_dump(mode="json")
    await _broadcast(db, star.id, {"type": "star_message", "message": event})
    bots.dispatch_later(await bot_targets(db, channel), event)
    notify.push_later(await notify.star_push_targets(db, star, channel, message), {
        "type": "star_message", "title": f"{author} · #{channel.name} · {star.name}",
        "body": (markup.plain_text(text) or (f"📎 {file.name}" if file else ""))[:200],
        "star_id": star.id, "channel_id": channel.id, "message_id": message.id,
        "tag": f"quazar-star-message-{message.id}",
    })
    return message
