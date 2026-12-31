"""Страница ученика: всё, что человек из «Путеводной» может получить по ссылке Звезды — одной на всех.

Он не участник Звезды, и это единственный его вход: здесь есть только его Комнаты, а в них — то, что
разрешают его окна доступа (app/core/guide.py). Имён других учеников, их Комнат и того, кто сейчас у
учителя, отсюда не узнать: Комнату называем «Ваша Комната», а «учитель занят» — без подробностей.

Кто пришёл, узнаём по ключу устройства (он живёт в браузере, в базе — только его sha256) или по аккаунту
Quazar. Незнакомый представляется и ждёт, пока учитель отметит, кто это. Ключ есть и в HttpOnly-cookie:
Safari стирает записанное страницей после недели без визитов, а уроки бывают раз в неделю.
"""

import secrets
import time
import uuid
from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import guest_chat as chat
from app.api.device_pairing import client_ip
from app.api.guests import (
    Db, GuestCameraIn, GuestHandIn, GuestJoinOut, GuestQuietIn, GuestScreenIn,
)
from app.api.room_activities import locked_row, remove_board_item, save_board_item
from app.api.star_files import StarFileLinkOut, store_upload
from app.api.voice import screen_busy_detail
from app.core import guide, livekit, notify, pseudonyms, voice
from app.core import device_sessions
from app.core import stars as rules
from app.core.config import settings
from app.core.deps import get_optional_user
from app.models.guide import StarPerson, StarPersonDevice, StarQueueEntry, StarRoomAccess
from app.models.room_activity import RoomActivity
from app.models.star import Star, StarBooking, StarChannel, StarFile, StarMessage
from app.models.user import User
from app.schemas.room_activity import BoardItemBody
from app.schemas.star import StarFileOut

router = APIRouter(prefix="/person", tags=["guide"])

Visitor = Annotated[User | None, Depends(get_optional_user)]

OPEN_RATE = 20  # новых устройств в минуту на Звезду
IP_RATE = 6  # и с одного адреса
MAX_UNKNOWN = 20  # незнакомых в Очереди одной Звезды
COOKIE_AGE = 400 * 24 * 3600  # дольше браузеры не хранят
_opened: dict[str, deque[float]] = defaultdict(deque)


class InfoOut(BaseModel):
    star_name: str
    teacher_name: str
    # По нему браузер находит свои ключи: ссылку могут заменить, а Звезда та же.
    star_id: str
    # Узнали по аккаунту или cookie: «Вы Соня?»
    known_as: str | None


class OpenIn(BaseModel):
    name: str = Field(default="", max_length=40)
    # «Это не я»: на общем планшете не верим ни аккаунту, ни cookie.
    other: bool = False


class Key(BaseModel):
    identity: str = Field(max_length=120)
    secret: str = Field(max_length=128)


class RoomIn(Key):
    channel_id: str = Field(max_length=36)


class ChatIn(RoomIn):
    before: datetime | None = None


class SendIn(chat.GuestSend):
    channel_id: str = Field(max_length=36)


class BoardIn(RoomIn):
    item: BoardItemBody


class BoardDeleteIn(RoomIn):
    revision: int = Field(ge=1)


class RoomOut(BaseModel):
    channel_id: str
    # С кем эта Комната, кроме учителя и меня; пусто — только мы вдвоём.
    others: list[str]
    # Когда следующая встреча.
    starts_at: datetime | None
    ends_at: datetime | None


class StateOut(BaseModel):
    star_name: str
    teacher_name: str
    # Учитель знает это устройство; нет — видно только ожидание.
    approved: bool
    name: str
    rooms: list[RoomOut]
    status: Literal["idle", "waiting", "admitted", "inside", "refused"]
    # Комната, куда ждут, куда впустили или где человек сейчас.
    channel_id: str | None
    # Учитель сейчас на встрече (не с нами).
    busy: bool


async def _by_code(db: AsyncSession, code: str, *, lock: bool = False) -> Star:
    query = select(Star).where(Star.visit_code == code, Star.kind == guide.KIND)
    star = (await db.execute(query.with_for_update() if lock else query)).scalar_one_or_none()
    if not star:
        raise HTTPException(status_code=404, detail="Ссылка больше не действует — попросите у учителя новую")
    return star


async def _teacher_name(db: AsyncSession, star: Star) -> str:
    owner = await db.get(User, star.owner_id)
    return (await pseudonyms.name_in_star(db, star.id, owner) or owner.display_name) if owner else "Учитель"


@dataclass
class Me:
    star: Star
    # Пусто — учитель ещё не решил, кто это.
    person: StarPerson | None
    device: StarPersonDevice

    @property
    def identity(self) -> str:
        return guide.identity(self.device.id)

    @property
    def name(self) -> str:
        return self.person.name if self.person else self.device.guest_name


async def _me(db: AsyncSession, identity: str, secret: str, *, approved: bool = True) -> Me:
    device = await db.get(StarPersonDevice, guide.device_of(identity) or "")
    if not device or not guide.same_key(device, secret):
        # Не 401: по нему сайт выходит из аккаунта, а ссылку мог открыть и вошедший.
        raise HTTPException(status_code=410, detail="Откройте свою ссылку ещё раз")
    if approved and not device.person_id:
        raise HTTPException(status_code=403, detail="Подождите: учитель ещё не впустил вас")
    person = await db.get(StarPerson, device.person_id) if device.person_id else None
    return Me(await db.get(Star, device.star_id), person, device)


async def _room(db: AsyncSession, me: Me, channel_id: str) -> tuple[StarChannel, list[StarRoomAccess]]:
    """Комната, которая этому человеку сейчас открыта, и его окна в ней. Чужая — как будто её нет."""
    rows = await guide.access(db, me.person.id, channel_id)
    channel = await db.get(StarChannel, channel_id) if rows else None
    if not channel:
        raise HTTPException(status_code=404, detail="Этой Комнаты у вас нет")
    return channel, rows


def _inside(me: Me, channel_id: str) -> bool:
    return any(p.user_id == me.identity for p in voice.participants(channel_id))


def _must_be_inside(me: Me, channel_id: str) -> None:
    if not _inside(me, channel_id):
        raise HTTPException(status_code=409, detail="Сначала войдите в Комнату")


# --- Знакомство и ожидание -----------------------------------------------------------------


def _cookie(star_id: str) -> str:
    return f"quazar_visit_{star_id}"


def _remember(response: Response, star_id: str, key: Key) -> None:
    response.set_cookie(_cookie(star_id), f"{key.identity}.{key.secret}", max_age=COOKIE_AGE, path="/",
                        secure=True, httponly=True, samesite="lax")


async def _recognise(db: AsyncSession, star: Star, request: Request, user: User | None) -> tuple[StarPerson | None, Key | None]:
    """Кто это, если в самой странице ключа нет: cookie (тогда и прежний ключ) или аккаунт."""
    identity, _, secret = request.cookies.get(_cookie(star.id), "").partition(".")
    device = await db.get(StarPersonDevice, guide.device_of(identity) or "")
    if device and device.star_id == star.id and device.person_id and guide.same_key(device, secret):
        return await db.get(StarPerson, device.person_id), Key(identity=identity, secret=secret)
    person_id = await guide.person_of_account(db, star.id, user.id) if user else None
    return (await db.get(StarPerson, person_id) if person_id else None), None


def _limit(key: str, limit: int) -> None:
    at = time.monotonic()
    for old in [k for k, times in _opened.items() if not times or at - times[-1] > 60]:
        del _opened[old]
    recent = _opened[key]
    while recent and at - recent[0] > 60:
        recent.popleft()
    if len(recent) >= limit:
        raise HTTPException(status_code=429, detail="Слишком много попыток — подождите минуту")
    recent.append(at)


@router.get("/{code}", response_model=InfoOut)
async def info(code: str, request: Request, user: Visitor, db: Db):
    """Просто открыть ссылку ничего не меняет: так её смотрят и мессенджеры ради картинки."""
    star = await _by_code(db, code)
    person, _ = await _recognise(db, star, request, user)
    return InfoOut(star_name=star.name, teacher_name=await _teacher_name(db, star), star_id=star.id,
                   known_as=person.name if person else None)


@router.post("/{code}/device", response_model=Key, status_code=status.HTTP_201_CREATED)
async def open_link(code: str, body: OpenIn, request: Request, response: Response, user: Visitor, db: Db):
    """Запомнить это устройство. Узнали человека — дальше без вопросов, нет — о нём решит учитель."""
    star = await _by_code(db, code, lock=True)
    person, key = (None, None) if body.other else await _recognise(db, star, request, user)
    if key:
        _remember(response, star.id, key)
        return key
    name = " ".join(body.name.split())
    if not person:
        if not name:
            raise HTTPException(status_code=422, detail="Представьтесь, чтобы учитель понял, кто пришёл")
        _limit(f"ip:{client_ip(request)}", IP_RATE)
        _limit(star.id, OPEN_RATE)
        strangers = [w for w in await guide.queue(db, star.id) if not w.person]
        if len(strangers) >= MAX_UNKNOWN:
            raise HTTPException(status_code=429, detail="Сейчас в Очереди слишком много новых людей — попробуйте позже")
    secret = secrets.token_urlsafe(32)
    # «Это не я» с чужого аккаунта: аккаунт остаётся за прежним человеком.
    taken = user and body.other and await guide.person_of_account(db, star.id, user.id)
    device = StarPersonDevice(
        star_id=star.id, person_id=person.id if person else None, key_hash=guide.key_hash(secret),
        guest_name=name or person.name, label=device_sessions.device_name(request.headers.get("user-agent", "")[:1024])[:80],
        user_id=user.id if user and not taken else None,
    )
    db.add(device)
    await db.commit()
    await guide.changed(db, star.id)
    key = Key(identity=guide.identity(device.id), secret=secret)
    _remember(response, star.id, key)
    return key


async def _state(db: AsyncSession, me: Me) -> StateOut:
    star, device = me.star, me.device
    rooms: list[RoomOut] = []
    if me.person:
        at = guide.now()
        for channel in await guide.own_rooms(db, me.person.id):
            booking = (await db.execute(select(StarBooking).where(
                StarBooking.channel_id == channel.id, StarBooking.ends_at > at,
            ).order_by(StarBooking.starts_at).limit(1))).scalar_one_or_none()
            rooms.append(RoomOut(
                channel_id=channel.id,
                others=[p.name for p in await guide.own_people(db, channel.id) if p.id != me.person.id],
                starts_at=booking.starts_at if booking else None, ends_at=booking.ends_at if booking else None,
            ))
    inside = next(iter(voice.channels_with_user(star.id, me.identity)), None)
    entry = (await db.execute(
        select(StarQueueEntry).where(StarQueueEntry.device_id == device.id))).scalar_one_or_none()
    # Впустили в другую Комнату, пока человек в прежней («Новая Комната»), — это новое приглашение.
    if me.person and device.meeting_channel_id and device.meeting_channel_id != inside:
        state, channel_id = "admitted", device.meeting_channel_id
    elif inside:
        state, channel_id = "inside", inside
    elif entry:
        state, channel_id = "waiting", entry.channel_id
    elif device.refused_until and device.refused_until > guide.now():
        state, channel_id = "refused", None
    else:
        state, channel_id = "idle", None
    room = guide.teacher_room(star.id)
    return StateOut(
        star_name=star.name, teacher_name=await _teacher_name(db, star),
        approved=me.person is not None, name=me.name, rooms=rooms, status=state,
        # Чужому устройству не называем и Комнату.
        channel_id=channel_id if me.person else None,
        busy=room is not None and room != channel_id if me.person else room is not None,
    )


@router.post("/{code}/state", response_model=StateOut)
async def state(code: str, body: Key, db: Db):
    """Страница спрашивает раз в несколько секунд; заодно видно, что её не закрыли."""
    me = await _me(db, body.identity, body.secret, approved=False)
    entry = (await db.execute(
        select(StarQueueEntry).where(StarQueueEntry.device_id == me.device.id))).scalar_one_or_none()
    if entry:
        back = entry.seen_at < guide.now() - guide.SEEN_FOR
        entry.seen_at = guide.now()
        await db.commit()
        if back:
            await guide.changed(db, me.star.id)
    return await _state(db, me)


class KnockIn(Key):
    channel_id: str | None = Field(default=None, max_length=36)


@router.post("/{code}/knock", response_model=StateOut)
async def knock(code: str, body: KnockIn, response: Response, db: Db):
    """«Войти»: сразу, если учитель в Комнате и там только свои, иначе — в Очередь."""
    me = await _me(db, body.identity, body.secret, approved=False)
    await guide.lock(db, me.star.id)
    await db.refresh(me.device)
    device = me.device
    if device.refused_until and device.refused_until > guide.now():
        raise HTTPException(status_code=403, detail="Учитель пока не может вас принять — попробуйте через минуту")
    me.person = await db.get(StarPerson, device.person_id) if device.person_id else None
    channel_id = await guide.room_for(db, me.star.id, me.person.id, body.channel_id) if me.person else None
    if me.person and not channel_id:
        raise HTTPException(status_code=404, detail="Комнаты больше нет — напишите учителю")
    _remember(response, me.star.id, body)
    if channel_id and (_inside(me, channel_id) or device.meeting_channel_id == channel_id):
        await db.commit()
        return await _state(db, me)
    entry = (await db.execute(
        select(StarQueueEntry).where(StarQueueEntry.device_id == device.id))).scalar_one_or_none()
    if me.person and await guide.enters_at_once(db, me.person.id, channel_id):
        device.meeting_channel_id = channel_id
        if entry:
            await db.delete(entry)
        await db.commit()
        await guide.changed(db, me.star.id)
        return await _state(db, me)
    fresh = entry is None
    if fresh:
        db.add(StarQueueEntry(star_id=me.star.id, channel_id=channel_id, device_id=device.id))
    else:
        entry.channel_id, entry.seen_at = channel_id, guide.now()
    device.meeting_channel_id = None
    await db.commit()
    await guide.changed(db, me.star.id)
    if fresh:
        notify.push_later([me.star.owner_id], {
            "type": "star_message", "title": f"{me.name} ждёт в Очереди", "body": me.star.name,
            "star_id": me.star.id, "channel_id": channel_id, "queue": True,
            # О незнакомых — одна сменяющаяся карточка: ссылка открыта всем.
            "tag": f"quazar-queue-{device.id if me.person else me.star.id}",
        })
    return await _state(db, me)


@router.post("/{code}/leave", status_code=status.HTTP_204_NO_CONTENT)
async def leave(code: str, body: Key, db: Db):
    """Ушёл сам: закрыл страницу, передумал ждать или вышел из Комнаты."""
    me = await _me(db, body.identity, body.secret, approved=False)
    await guide.turn_out(db, me.star.id, [me.device.id])
    await guide.changed(db, me.star.id)


# --- Голос ---------------------------------------------------------------------------------


@router.post("/{code}/join", response_model=GuestJoinOut)
async def join(code: str, body: Key, db: Db):
    """Токен в Комнату, куда впустили. Впускают «Войти» (/knock) или учитель, сам этот запрос — никого."""
    me = await _me(db, body.identity, body.secret)
    channel_id = me.device.meeting_channel_id
    channel = await db.get(StarChannel, channel_id) if channel_id else None
    if not channel or not await guide.access(db, me.person.id, channel.id):
        raise HTTPException(status_code=409, detail="Учитель ещё не впустил вас")
    if not livekit.configured():
        raise HTTPException(status_code=503, detail="Голосовая связь пока не настроена на сервере")
    room = voice.room_name(channel.id)
    capacity = channel.capacity or rules.DEFAULT_PLANET_CAPACITY
    try:
        await livekit.room_service.create_room(room, max_participants=rules.PLANET_MAX_CAPACITY)
        present = await livekit.room_service.list_participants(room)
    except livekit.LiveKitError as exc:
        raise HTTPException(status_code=503, detail="Голосовой сервер сейчас недоступен") from exc
    if sum(p.get("identity") != me.identity for p in present) >= capacity:
        raise HTTPException(status_code=409, detail=f"Комната заполнена: {len(present)} из {capacity}")
    token = livekit.participant_token(
        room=room, identity=me.identity, name=me.person.name,
        metadata={"star_id": me.star.id, "channel_id": channel.id, "guest": True},
        sources=() if channel.listen_only else (livekit.SOURCE_MICROPHONE,),
    )
    return GuestJoinOut(
        url=settings.LIVEKIT_PUBLIC_URL, token=token, room=room, identity=me.identity,
        room_name="Ваша Комната", star_name=me.star.name, secret=body.secret,
    )


async def _my_meeting(db: AsyncSession, identity: str, secret: str) -> tuple[Me, str]:
    me = await _me(db, identity, secret)
    channel_id = next(iter(voice.channels_with_user(me.star.id, me.identity)), None)
    if not channel_id:
        raise HTTPException(status_code=409, detail="Сначала войдите в Комнату")
    return me, channel_id


@router.post("/{code}/camera", status_code=status.HTTP_204_NO_CONTENT)
async def camera(code: str, body: GuestCameraIn, db: Db):
    me, channel_id = await _my_meeting(db, body.identity, body.secret)
    if not body.on:
        await voice.stop_camera(me.star.id, channel_id, me.identity)
        return
    try:
        await voice.start_camera(me.star.id, channel_id, me.identity)
    except voice.CameraBusy:
        raise HTTPException(
            status_code=409, detail=f"Камер уже {voice.MAX_CAMERAS} — подождите, пока кто-то выключит свою") from None
    except voice.CameraBlocked:
        raise HTTPException(status_code=403, detail="Камеру здесь сейчас включить нельзя") from None
    except livekit.LiveKitError as exc:
        raise HTTPException(status_code=503, detail="Голосовой сервер сейчас недоступен") from exc


@router.post("/{code}/screen", status_code=status.HTTP_204_NO_CONTENT)
async def screen(code: str, body: GuestScreenIn, db: Db):
    me, channel_id = await _my_meeting(db, body.identity, body.secret)
    if not body.on:
        await voice.stop_screen(me.star.id, channel_id, me.identity)
        return
    try:
        await voice.start_screen(me.star.id, channel_id, me.identity, voice.screen_limit(me.star.kind))
    except voice.ScreenBusy as busy:
        detail = await screen_busy_detail(db, me.star.id, channel_id, busy.user_ids)
        raise HTTPException(status_code=409, detail=detail) from None
    except livekit.LiveKitError as exc:
        raise HTTPException(status_code=503, detail="Голосовой сервер сейчас недоступен") from exc


@router.put("/{code}/quiet", status_code=status.HTTP_204_NO_CONTENT)
async def quiet(code: str, body: GuestQuietIn, db: Db):
    me, channel_id = await _my_meeting(db, body.identity, body.secret)
    await voice.set_quiet(me.star.id, channel_id, me.identity, body.mic_off, body.sound_off)


@router.put("/{code}/hand", status_code=status.HTTP_204_NO_CONTENT)
async def hand(code: str, body: GuestHandIn, db: Db):
    me, channel_id = await _my_meeting(db, body.identity, body.secret)
    await voice.set_hand(me.star.id, channel_id, me.identity, body.up)


# --- Чат и файлы ---------------------------------------------------------------------------


class ChatOut(BaseModel):
    messages: list[chat.GuestMessageOut]
    # Раньше этого есть ещё.
    more: bool


async def _render(db: AsyncSession, me: Me, channel_id: str, windows, rows):
    return await chat.render(
        db, me.star, guide.visible(channel_id, windows, chat.SHOWN), rows, lambda m: m.person_id == me.person.id)


@router.post("/{code}/chat", response_model=ChatOut)
async def messages(code: str, body: ChatIn, db: Db):
    me = await _me(db, body.identity, body.secret)
    _, windows = await _room(db, me, body.channel_id)
    query = guide.visible(body.channel_id, windows, chat.SHOWN)
    if body.before:
        query = query.where(StarMessage.created_at < body.before)
    rows = (await db.execute(query.order_by(StarMessage.created_at.desc()).limit(chat.PAGE + 1))).all()
    page = [(m, u) for m, u in reversed(rows[: chat.PAGE])]
    return ChatOut(messages=await _render(db, me, body.channel_id, windows, page), more=len(rows) > chat.PAGE)


@router.post("/{code}/chat/messages", response_model=chat.GuestMessageOut, status_code=status.HTTP_201_CREATED)
async def send(code: str, body: SendIn, db: Db):
    """Писать можно и между встречами."""
    me = await _me(db, body.identity, body.secret)
    channel, windows = await _room(db, me, body.channel_id)
    message = await chat.post(
        db, me.star, channel, body, author=me.person.name[:48], person_id=me.person.id,
        own=StarMessage.person_id == me.person.id,
    )
    return (await _render(db, me, channel.id, windows, [(message, None)]))[0]


@router.post("/{code}/chat/files", response_model=chat.GuestFileOut, status_code=status.HTTP_201_CREATED)
async def upload(
    code: str, request: Request, db: Db,
    identity: Annotated[str, Header(alias="X-Guest-Identity", max_length=120)],
    secret: Annotated[str, Header(alias="X-Guest-Secret", max_length=128)],
    channel_id: Annotated[str, Query(max_length=36)],
    name: Annotated[str, Query(min_length=1, max_length=1024)],
):
    me = await _me(db, identity, secret)
    channel, _ = await _room(db, me, channel_id)
    chat._rate(me.identity)
    file = await store_upload(db, me.star, channel, request, name, None)
    return chat.GuestFileOut(file=StarFileOut.of(file), key=chat._file_key(me.identity, file.id))


@router.post("/{code}/chat/files/{file_id}/link", response_model=StarFileLinkOut)
async def file_link(code: str, file_id: str, body: RoomIn, db: Db):
    me = await _me(db, body.identity, body.secret)
    _, windows = await _room(db, me, body.channel_id)
    return await chat.link_to(db, me.star, guide.visible(body.channel_id, windows, chat.SHOWN), file_id)


@router.post("/{code}/files", response_model=list[chat.GuestMessageOut])
async def files(code: str, body: RoomIn, db: Db):
    """Файлы Комнаты, которые этому человеку видны, — новые сверху."""
    me = await _me(db, body.identity, body.secret)
    _, windows = await _room(db, me, body.channel_id)
    rows = (await db.execute(guide.visible(body.channel_id, windows, ("file",))
                             .order_by(StarMessage.created_at.desc()).limit(chat.PAGE))).all()
    return [m for m in await _render(db, me, body.channel_id, windows, [(m, u) for m, u in rows]) if m.file]


# --- Доска ---------------------------------------------------------------------------------


class BoardOut(BaseModel):
    items: list[dict]
    # Рисовать можно, пока человек в Комнате.
    editable: bool


def _born(item: dict) -> datetime | None:
    return datetime.fromisoformat(item["created_at"]) if item.get("created_at") else None


@router.post("/{code}/board", response_model=BoardOut)
async def board(code: str, body: RoomIn, db: Db):
    me = await _me(db, body.identity, body.secret)
    _, windows = await _room(db, me, body.channel_id)
    row = await db.get(RoomActivity, body.channel_id)
    items = [i for i in (row.board if row else {}).values() if guide.in_windows(windows, _born(i))]
    return BoardOut(items=items, editable=_inside(me, body.channel_id))


async def _board_row(db: AsyncSession, me: Me, channel_id: str, item_id: str) -> RoomActivity:
    _, windows = await _room(db, me, channel_id)
    _must_be_inside(me, channel_id)
    row = await locked_row(db, me.star.id, channel_id)
    old = row.board.get(item_id)
    if old and not guide.in_windows(windows, _born(old)):
        raise HTTPException(status_code=404, detail="Этого на доске нет")
    return row


@router.put("/{code}/board/{item_id}")
async def put_item(code: str, item_id: uuid.UUID, body: BoardIn, db: Db):
    me = await _me(db, body.identity, body.secret)
    row = await _board_row(db, me, body.channel_id, str(item_id))
    return await save_board_item(db, row, str(item_id), body.item, me.identity)


@router.post("/{code}/board/{item_id}/delete")
async def delete_item(code: str, item_id: uuid.UUID, body: BoardDeleteIn, db: Db):
    me = await _me(db, body.identity, body.secret)
    row = await _board_row(db, me, body.channel_id, str(item_id))
    return await remove_board_item(db, row, str(item_id), body.revision)
