"""«Кабинет» учителя в «Путеводной»: ученики и их Комнаты, ссылка Звезды, Очередь, «Следующий».

Правила доступа и Очереди — app/core/guide.py, страница самого ученика — app/api/guide_person.py.
"""

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.stars import _broadcast, _channel, _channel_event, _load_membership
from app.core import guide, voice
from app.core import stars as rules
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.guide import StarPerson, StarPersonDevice, StarQueueEntry, StarRoomAccess
from app.models.star import Star, StarBooking, StarChannel
from app.models.user import User

router = APIRouter(prefix="/stars/{star_id}/guide", tags=["guide"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]

MAX_ROOMS = 300
MAX_PEOPLE = 12  # в одной Комнате
NAME_MAX = 40
ROOM_NAME_MAX = 48


def _clean(name: str) -> str:
    name = " ".join(name.split())
    if not name:
        raise ValueError("Напишите имя")
    return name


class DeviceOut(BaseModel):
    id: str
    # Как представились и с чего: «Соня», «Chrome · Android».
    guest_name: str
    label: str
    # Узнаём и по аккаунту Quazar, а не только этот браузер.
    account: bool
    since: datetime


class PersonOut(BaseModel):
    id: str
    name: str
    # Пусто — ещё не приходил.
    devices: list[DeviceOut]
    # Видит всю историю Комнаты; нет — только со своего прихода.
    history: bool


class NextMeetingOut(BaseModel):
    id: str
    title: str
    starts_at: datetime
    ends_at: datetime


class RoomOut(BaseModel):
    channel_id: str
    people: list[PersonOut]
    next_meeting: NextMeetingOut | None


class QueueOut(BaseModel):
    id: str
    name: str
    # Пусто — незнакомое устройство: учитель решает, кто это и куда его.
    channel_id: str | None
    # Свой в этой Комнате и на знакомом устройстве; нет — решает учитель.
    known: bool
    reason: Literal["schedule", "returning", "again", "early"]
    since: datetime
    starts_at: datetime | None


class GuideOut(BaseModel):
    # Ссылка на всех учеников: /visit/<код>.
    code: str
    rooms: list[RoomOut]
    queue: list[QueueOut]
    # Кого позовёт «Следующий».
    next_id: str | None


class NewRoom(BaseModel):
    names: list[Annotated[str, Field(max_length=NAME_MAX)]] = Field(min_length=1, max_length=MAX_PEOPLE)

    @field_validator("names")
    @classmethod
    def _names(cls, v: list[str]) -> list[str]:
        return [_clean(name) for name in v]


class NewPerson(BaseModel):
    name: str = Field(default="", max_length=NAME_MAX)
    # Уже есть в Звезде — открыть и эту Комнату.
    person_id: str | None = Field(default=None, max_length=36)
    history: bool = False


class PersonEdit(BaseModel):
    name: str = Field(max_length=NAME_MAX)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return _clean(v)


class RoomBody(BaseModel):
    channel_id: str = Field(max_length=36)


class Decision(BaseModel):
    # same — это person_id, запомнить устройство; pupil — новый ученик со своей Комнатой; no — не впускать.
    # В Комнату channel_id: one — на эту встречу; now — с этой минуты и дальше; all — и всю историю;
    # new — отдельная Комната на всех, кто в ней, и на него.
    choice: Literal["same", "pupil", "one", "now", "all", "new", "no"]
    person_id: str | None = Field(default=None, max_length=36)
    channel_id: str | None = Field(default=None, max_length=36)


async def _teacher(db: AsyncSession, star_id: str, user: User, *, change: bool = False) -> Star:
    star, me = await _load_membership(db, star_id, user.id)
    if star.kind != guide.KIND:
        raise HTTPException(status_code=404, detail="«Кабинет» есть только в «Путеводной»")
    if me.role != "owner":
        raise HTTPException(status_code=403, detail="«Кабинет» ведёт учитель этой Звезды")
    if change:
        await guide.lock(db, star_id)
    return star


async def _person(db: AsyncSession, star_id: str, person_id: str) -> StarPerson:
    person = await db.get(StarPerson, person_id)
    if not person or person.star_id != star_id:
        raise HTTPException(status_code=404, detail="Этого человека уже нет в Звезде")
    return person


def _new_person(db: AsyncSession, star_id: str, name: str) -> StarPerson:
    person = StarPerson(star_id=star_id, name=name)
    db.add(person)
    return person


async def _new_room(db: AsyncSession, star_id: str, names: list[str]) -> StarChannel:
    count, top = (await db.execute(select(func.count(), func.max(StarChannel.position)).where(
        StarChannel.star_id == star_id, StarChannel.kind == "planet"))).one()
    if count >= MAX_ROOMS:
        raise HTTPException(status_code=409, detail=f"Комнат уже {MAX_ROOMS} — удалите ненужные")
    name = ", ".join(names)
    channel = StarChannel(
        star_id=star_id, kind="planet", name=name if len(name) <= ROOM_NAME_MAX else name[: ROOM_NAME_MAX - 1] + "…",
        position=0 if top is None else top + 1, capacity=rules.DEFAULT_PLANET_CAPACITY,
    )
    db.add(channel)
    await db.flush()
    return channel


async def _out(db: AsyncSession, star_id: str) -> GuideOut:
    at = guide.now()
    channels = list((await db.execute(select(StarChannel).where(
        StarChannel.star_id == star_id, StarChannel.kind == "planet",
    ).order_by(StarChannel.position, StarChannel.created_at))).scalars())
    people: dict[str, list[PersonOut]] = {c.id: [] for c in channels}
    devices: dict[str, list[DeviceOut]] = {}
    for d in (await db.execute(select(StarPersonDevice).where(
        StarPersonDevice.star_id == star_id, StarPersonDevice.person_id.is_not(None),
    ).order_by(StarPersonDevice.created_at))).scalars():
        devices.setdefault(d.person_id, []).append(DeviceOut(
            id=d.id, guest_name=d.guest_name, label=d.label, account=d.user_id is not None, since=d.created_at))
    rows = await db.execute(
        select(StarRoomAccess, StarPerson).join(StarPerson, StarPerson.id == StarRoomAccess.person_id)
        .where(guide.PERMANENT, StarRoomAccess.star_id == star_id)
        .order_by(StarRoomAccess.created_at, StarRoomAccess.id)
    )
    for row, person in rows.all():
        if row.channel_id in people:
            people[row.channel_id].append(PersonOut(
                id=person.id, name=person.name, devices=devices.get(person.id, []), history=row.since is None))
    nearest: dict[str, NextMeetingOut] = {}
    for b in (await db.execute(select(StarBooking).where(
        StarBooking.star_id == star_id, StarBooking.ends_at > at,
    ).order_by(StarBooking.starts_at.desc()))).scalars():
        nearest[b.channel_id] = NextMeetingOut(id=b.id, title=b.title, starts_at=b.starts_at, ends_at=b.ends_at)
    waiting = await guide.queue(db, star_id)
    following = guide.pick_next(waiting, guide.teacher_room(star_id))
    code = (await db.execute(select(Star.visit_code).where(Star.id == star_id))).scalar_one()
    return GuideOut(
        code=code, rooms=[RoomOut(channel_id=c.id, people=people[c.id], next_meeting=nearest.get(c.id)) for c in channels],
        queue=[QueueOut(
            id=w.entry.id, name=w.name, channel_id=w.room.id if w.room else None, known=w.known,
            reason=w.reason, since=w.entry.created_at,
            starts_at=w.booking.starts_at if w.booking else None,
        ) for w in waiting],
        next_id=following.entry.id if following else None,
    )


@router.get("", response_model=GuideOut)
async def get_guide(star_id: str, current_user: CurrentUser, db: Db):
    await _teacher(db, star_id, current_user)
    return await _out(db, star_id)


async def _done(db: AsyncSession, star_id: str) -> GuideOut:
    await db.commit()
    await guide.changed(db, star_id)
    return await _out(db, star_id)


@router.post("/rooms", response_model=RoomOut, status_code=status.HTTP_201_CREATED)
async def add_room(star_id: str, body: NewRoom, current_user: CurrentUser, db: Db):
    """«Добавить ученика»: Комната на одного или на семью."""
    await _teacher(db, star_id, current_user, change=True)
    channel = await _new_room(db, star_id, body.names)
    for name in body.names:
        person = _new_person(db, star_id, name)
        await db.flush()
        await guide.grant(db, star_id, channel.id, person.id, history=True)
    await db.commit()
    await _broadcast(db, star_id, _channel_event(channel))
    out = await _done(db, star_id)
    return next(r for r in out.rooms if r.channel_id == channel.id)


@router.post("/rooms/{channel_id}/people", response_model=GuideOut, status_code=status.HTTP_201_CREATED)
async def add_person(star_id: str, channel_id: str, body: NewPerson, current_user: CurrentUser, db: Db):
    await _teacher(db, star_id, current_user, change=True)
    await _channel(db, star_id, channel_id)
    if len(await guide.own_people(db, channel_id)) >= MAX_PEOPLE:
        raise HTTPException(status_code=409, detail=f"В одной Комнате не больше {MAX_PEOPLE} человек")
    if body.person_id:
        person = await _person(db, star_id, body.person_id)
    else:
        try:
            person = _new_person(db, star_id, _clean(body.name))
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None
        await db.flush()
    await guide.grant(db, star_id, channel_id, person.id, history=body.history)
    return await _done(db, star_id)


@router.patch("/people/{person_id}", response_model=GuideOut)
async def rename_person(star_id: str, person_id: str, body: PersonEdit, current_user: CurrentUser, db: Db):
    await _teacher(db, star_id, current_user)
    (await _person(db, star_id, person_id)).name = body.name
    return await _done(db, star_id)


@router.post("/link", response_model=GuideOut)
async def replace_link(star_id: str, current_user: CurrentUser, db: Db):
    """Новая ссылка Звезды. Знакомых узнаём и по ней, незнакомые из Очереди уходят вместе со старой."""
    star = await _teacher(db, star_id, current_user, change=True)
    star.visit_code = guide.new_code()
    await db.execute(delete(StarPersonDevice).where(
        StarPersonDevice.star_id == star_id, StarPersonDevice.person_id.is_(None)))
    return await _done(db, star_id)


@router.delete("/devices/{device_id}", response_model=GuideOut)
async def unlink_device(star_id: str, device_id: str, current_user: CurrentUser, db: Db):
    """«Отвязать»: устройство больше не узнаём. Узнавали аккаунт — забываем его на всех устройствах."""
    await _teacher(db, star_id, current_user, change=True)
    device = await db.get(StarPersonDevice, device_id)
    if device and device.star_id == star_id:
        same = StarPersonDevice.id == device_id
        if device.user_id:
            same = same | (StarPersonDevice.user_id == device.user_id)
        ids = list((await db.execute(
            select(StarPersonDevice.id).where(StarPersonDevice.star_id == star_id, same))).scalars())
        await db.execute(delete(StarPersonDevice).where(StarPersonDevice.id.in_(ids)))
        await guide.turn_out(db, star_id, ids)
    return await _done(db, star_id)


@router.delete("/rooms/{channel_id}/people/{person_id}", response_model=GuideOut)
async def remove_person(star_id: str, channel_id: str, person_id: str, current_user: CurrentUser, db: Db):
    """Закрыть человеку эту Комнату. Других у него нет — его устройства забываем."""
    await _teacher(db, star_id, current_user, change=True)
    await _person(db, star_id, person_id)
    rows = (await db.execute(select(StarRoomAccess).where(
        StarRoomAccess.person_id == person_id, StarRoomAccess.channel_id == channel_id))).scalars()
    for row in rows:
        await db.delete(row)
    devices = list((await db.execute(
        select(StarPersonDevice.id).where(StarPersonDevice.person_id == person_id))).scalars())
    await db.flush()
    await guide.turn_out(db, star_id, devices, channel_id)
    await guide.forget_strays(db, star_id)
    return await _out(db, star_id)


# --- Встречи и Очередь ---------------------------------------------------------------------


@router.post("/enter", response_model=GuideOut)
async def enter(star_id: str, body: RoomBody, current_user: CurrentUser, db: Db):
    """Учитель идёт в Комнату: прежняя встреча кончается, ждущие эту Комнату свои входят."""
    await _teacher(db, star_id, current_user, change=True)
    await _channel(db, star_id, body.channel_id)
    await guide.enter_room(db, star_id, body.channel_id)
    return await _done(db, star_id)


@router.post("/end", response_model=GuideOut)
async def end(star_id: str, body: RoomBody, current_user: CurrentUser, db: Db):
    """«Закончить встречу»: все, кроме учителя, выходят, разовый доступ закрывается."""
    await _teacher(db, star_id, current_user, change=True)
    await _channel(db, star_id, body.channel_id)
    await guide.end_meeting(db, star_id, body.channel_id)
    return await _done(db, star_id)


class DecidedOut(GuideOut):
    # «Новая Комната на всех»: учителю — туда же.
    channel_id: str | None = None


@router.post("/queue/{entry_id}/decide", response_model=DecidedOut)
async def decide(star_id: str, entry_id: str, body: Decision, current_user: CurrentUser, db: Db):
    await _teacher(db, star_id, current_user, change=True)
    entry = await db.get(StarQueueEntry, entry_id)
    if not entry or entry.star_id != star_id:
        raise HTTPException(status_code=409, detail="Этот человек уже не ждёт")
    device = await db.get(StarPersonDevice, entry.device_id)
    if body.choice == "no":
        device.refused_until = guide.now() + guide.REFUSED_FOR
        await db.delete(entry)
        return DecidedOut(**(await _done(db, star_id)).model_dump())
    person = await _person(db, star_id, device.person_id) if device.person_id else None
    if body.choice == "same":
        if person:
            raise HTTPException(status_code=409, detail=f"Это устройство уже за {person.name}: сначала отвяжите его")
        person = await _person(db, star_id, body.person_id or "")
        channel_id = await guide.room_for(db, star_id, person.id)
    elif body.choice == "pupil":
        channel = await _new_room(db, star_id, [person.name if person else device.guest_name])
        channel_id = channel.id
    else:
        channel_id = (await _channel(db, star_id, body.channel_id or entry.channel_id or "")).id
    if not channel_id:
        raise HTTPException(status_code=409, detail="У этого человека больше нет Комнаты")
    here = guide.teacher_inside(channel_id)
    if body.choice == "one" and not here:
        raise HTTPException(status_code=409, detail="На одну встречу впускают, когда вы в этой Комнате")
    if not person:
        person = _new_person(db, star_id, device.guest_name)
        await db.flush()
    device.person_id = person.id
    entry.channel_id = channel_id
    if body.choice == "new":
        channel_id = await _together(db, star_id, channel_id, person, here)
    elif body.choice != "same":
        await guide.grant(db, star_id, channel_id, person.id, history=body.choice in ("all", "pupil"), once=body.choice == "one")
    if body.choice != "new" and here:
        await guide.admit(db, entry, device)
    if body.choice == "pupil":
        await db.commit()
        await _broadcast(db, star_id, _channel_event(channel))
    out = await _done(db, star_id)
    return DecidedOut(**out.model_dump(), channel_id=channel_id if body.choice == "new" and here else None)


async def _together(db: AsyncSession, star_id: str, channel_id: str, person: StarPerson, here: bool) -> str:
    """Отдельная Комната на своих этой Комнаты и нового человека: личное одного другому не видно."""
    people = [p for p in await guide.own_people(db, channel_id) if p.id != person.id] + [person]
    room = await _new_room(db, star_id, [p.name for p in people])
    for p in people:
        await guide.grant(db, star_id, room.id, p.id, history=True)
    # Новый человек ждёт уже новую Комнату; кто сейчас внутри — тоже: учитель войдёт, и их впустит.
    inside = [d for d in (guide.device_of(p.user_id) for p in voice.participants(channel_id)) if d] if here else []
    at = guide.now()
    for device in (await db.execute(select(StarPersonDevice).where(
        StarPersonDevice.id.in_(inside) | (StarPersonDevice.person_id == person.id)))).scalars():
        entry = (await db.execute(
            select(StarQueueEntry).where(StarQueueEntry.device_id == device.id))).scalar_one_or_none()
        if entry:
            entry.channel_id, entry.seen_at = room.id, at
        elif device.id in inside:
            db.add(StarQueueEntry(star_id=star_id, channel_id=room.id, device_id=device.id, seen_at=at))
    await db.commit()
    await _broadcast(db, star_id, _channel_event(room))
    return room.id
