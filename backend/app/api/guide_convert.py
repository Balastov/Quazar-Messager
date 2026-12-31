"""Перевод Рабочей Звезды в «Путеводную»: учитель решает, кому какая Комната, назад — только из дампа.

Каналы остаются с теми же id, поэтому переписка, файлы, доски и брони на месте. Спутник становится Комнатой.
Комната, в которой никого из учеников нет, — архив: её видит только учитель (так у «Путеводной» всегда).
Участники, кроме владельца, из Звезды уходят; ученикам заводим запись с их аккаунтом — по ссылке Звезды их
узнаем без Очереди.
"""

import secrets
from typing import Annotated

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.guests import release_passes
from app.api.guide import MAX_PEOPLE, NAME_MAX, CurrentUser, Db, _clean, _new_person, _new_room
from app.api.stars import StarDetailOut, _broadcast, _detail, _load_membership, _member_ids
from app.core import doors, guide, premium, shares, star_audit, voice
from app.core import stars as rules
from app.core.floors import LOBBY_KIND
from app.models.guide import StarPersonDevice
from app.models.recording import RoomRecording
from app.models.star import (
    ScheduledStarMessage, Star, StarBooking, StarBookingSeries, StarBot, StarChannel, StarChannelShare, StarGuestLink,
    StarInvite, StarLfg, StarMember, StarMessage, StarRoomPass, StarShareInvite, StarWebhook, StarWorkflow,
)
from app.models.star_task import StarTask
from app.models.user import User
from app.ws.hub import manager

router = APIRouter(prefix="/stars/{star_id}/to-guide", tags=["guide"])


class MemberOut(BaseModel):
    user_id: str
    name: str
    username: str | None
    role: str


class ChannelOut(BaseModel):
    id: str
    name: str
    kind: str
    messages: int
    # Кто из участников здесь писал; others — писали и те, кого среди участников нет (гости, бывшие).
    authors: list[str]
    others: bool


class PlanOut(BaseModel):
    teacher_id: str
    teacher_name: str
    # У владельца Звезды есть «Бизнес».
    business: bool
    members: list[MemberOut]
    channels: list[ChannelOut]
    # Зал ожидания: переписки в нём нет, вместо него — Очередь.
    lobbies: int
    # Чего в «Путеводной» не будет.
    tasks: int
    recordings: int
    bots: int
    guest_links: int


class PupilIn(BaseModel):
    user_id: str = Field(max_length=36)
    name: str = Field(max_length=NAME_MAX)
    # Пусто — новая пустая Комната.
    channel_id: str | None = Field(default=None, max_length=36)
    # Прежнюю переписку этой Комнаты показать целиком; нет — только то, что будет после перевода.
    history: bool = False

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return _clean(v)


class ConvertIn(BaseModel):
    # Остальные участники просто уходят из Звезды.
    pupils: list[PupilIn] = Field(max_length=300)


async def _work_star(db: AsyncSession, star_id: str, user: User) -> tuple[Star, StarMember]:
    star, me = await _load_membership(db, star_id, user.id)
    # Именно владелец: суперпользователь в чужой Звезде тоже «owner», но решать, кому какая Комната, учителю.
    if star.owner_id != user.id:
        raise HTTPException(status_code=403, detail="Перевести Звезду может только её владелец")
    if star.kind != "work":
        raise HTTPException(status_code=400, detail="В «Путеводную» переводят только Рабочую Звезду")
    return star, me


async def _count(db: AsyncSession, model, *where) -> int:
    return (await db.execute(select(func.count()).select_from(model).where(*where))).scalar_one()


async def _own_channels(db: AsyncSession, star_id: str) -> list[StarChannel]:
    return list((await db.execute(select(StarChannel).where(StarChannel.star_id == star_id).order_by(
        StarChannel.kind.desc(), StarChannel.position, StarChannel.created_at))).scalars())


@router.get("", response_model=PlanOut)
async def plan(star_id: str, current_user: CurrentUser, db: Db):
    """Что переедет и чего не станет — до того, как учитель решит."""
    star, _ = await _work_star(db, star_id, current_user)
    owner = await db.get(User, star.owner_id)
    members = (await db.execute(
        select(StarMember, User).join(User, User.id == StarMember.user_id)
        .where(StarMember.star_id == star_id, StarMember.user_id != star.owner_id).order_by(StarMember.joined_at)
    )).all()
    ids = {u.id for _, u in members} | {star.owner_id}
    wrote: dict[str, dict[str | None, int]] = {}
    for channel_id, sender_id, n in (await db.execute(
        select(StarMessage.channel_id, StarMessage.sender_id, func.count())
        .where(StarMessage.star_id == star_id, StarMessage.kind != "system")
        .group_by(StarMessage.channel_id, StarMessage.sender_id)
    )).all():
        wrote.setdefault(channel_id, {})[sender_id] = n
    channels = await _own_channels(db, star_id)
    return PlanOut(
        teacher_id=owner.id, teacher_name=owner.display_name, business=premium.can_create_guide_star(owner),
        members=[MemberOut(user_id=u.id, name=(m.pseudonym or u.display_name)[:NAME_MAX], username=u.username, role=m.role)
                 for m, u in members],
        channels=[ChannelOut(
            id=c.id, name=c.name, kind=c.kind, messages=sum(wrote.get(c.id, {}).values()),
            authors=[uid for uid in wrote.get(c.id, {}) if uid in ids and uid != star.owner_id],
            others=any(uid not in ids for uid in wrote.get(c.id, {})),
        ) for c in channels if c.room_kind != LOBBY_KIND],
        lobbies=sum(c.room_kind == LOBBY_KIND for c in channels),
        tasks=await _count(db, StarTask, StarTask.star_id == star_id),
        recordings=await _count(db, RoomRecording, RoomRecording.star_id == star_id),
        bots=sum([await _count(db, model, model.star_id == star_id) for model in (StarBot, StarWebhook, StarWorkflow)]),
        guest_links=await _count(db, StarGuestLink, StarGuestLink.star_id == star_id, StarGuestLink.revoked.is_(False),
                                 StarGuestLink.expires_at > guide.now()),
    )


def _plain_room(channel: StarChannel, position: int) -> None:
    """Обычная Комната «Путеводной»: без карты, дверей, этажей и прочего из Рабочей Звезды."""
    channel.kind, channel.position = "planet", position
    channel.capacity = channel.capacity or rules.DEFAULT_PLANET_CAPACITY
    channel.access, channel.slow_mode_sec = "open", 0
    channel.hide_people = channel.listen_only = channel.announcement = channel.temporary = False
    for field in ("room_kind", "cabinet_owner_id", "door_sign_kind", "door_sign_text", "door_sign_until", "floor_id",
                  "gathering_members", "gathering_admins", "map_x", "map_y", "map_w", "map_h"):
        setattr(channel, field, None)


async def _move_bookings(db: AsyncSession, star: Star, rooms: dict[str, str]) -> None:
    """Будущая бронь ровно с одним учеником уходит в его Комнату. Дальше все ведёт учитель."""
    for model, ahead in ((StarBooking, StarBooking.ends_at > guide.now()), (StarBookingSeries, StarBookingSeries.finished.is_(False))):
        for row in (await db.execute(select(model).where(model.star_id == star.id, ahead))).scalars():
            whose = {rooms[uid] for uid in {row.created_by, *row.attendees} if uid in rooms}
            if len(whose) == 1:
                row.channel_id = whose.pop()
            row.created_by, row.attendees, row.record = star.owner_id, [], False


@router.post("", response_model=StarDetailOut)
async def convert(star_id: str, body: ConvertIn, current_user: CurrentUser, db: Db):
    star, _ = await _work_star(db, star_id, current_user)
    await guide.lock(db, star_id)
    await db.refresh(star)
    if star.kind != "work":
        raise HTTPException(status_code=409, detail="Эту Звезду уже перевели")
    owner = await db.get(User, star.owner_id)
    if not premium.can_create_guide_star(owner):
        raise HTTPException(status_code=403, detail=f"Для «Путеводной» нужна подписка «Бизнес» у владельца: {owner.display_name}")
    if guide.meeting_rooms(star_id):
        raise HTTPException(status_code=409, detail="В Комнатах Звезды сейчас есть люди — дождитесь конца встречи")

    leaving = set(await _member_ids(db, star_id)) - {star.owner_id}
    channels = await _own_channels(db, star_id)
    kept = {c.id: c for c in channels if c.room_kind != LOBBY_KIND}
    if len({p.user_id for p in body.pupils}) != len(body.pupils) or not {p.user_id for p in body.pupils} <= leaving:
        raise HTTPException(status_code=409, detail="Состав участников изменился — откройте окно заново")
    if not {p.channel_id for p in body.pupils if p.channel_id} <= kept.keys():
        raise HTTPException(status_code=409, detail="Список Комнат изменился — откройте окно заново")
    for channel_id in kept:
        if sum(p.channel_id == channel_id for p in body.pupils) > MAX_PEOPLE:
            raise HTTPException(status_code=409, detail=f"В одной Комнате не больше {MAX_PEOPLE} человек")

    shared_out = {c.id: await shares.guest_star_ids(db, c.id) for c in channels}
    star.kind, star.visit_code, star.work_hours_enabled = guide.KIND, guide.new_code(), False
    for position, channel in enumerate(kept.values()):
        _plain_room(channel, position)
    lobbies = [c.id for c in channels if c.id not in kept]
    await db.execute(delete(StarChannel).where(StarChannel.id.in_(lobbies)))
    await db.flush()

    rooms: dict[str, str] = {}
    for pupil in body.pupils:
        room_id = pupil.channel_id or (await _new_room(db, star_id, [pupil.name])).id
        person = _new_person(db, star_id, pupil.name)
        await db.flush()
        await guide.grant(db, star_id, room_id, person.id, history=pupil.history or not pupil.channel_id)
        # Ключа от этой записи нет ни у кого: по ней узнаём только аккаунт.
        db.add(StarPersonDevice(
            star_id=star_id, person_id=person.id, user_id=pupil.user_id, guest_name=pupil.name,
            label="Участник Рабочей Звезды", key_hash=guide.key_hash(secrets.token_urlsafe(32))))
        if pupil.channel_id:
            await db.execute(update(StarMessage).where(
                StarMessage.channel_id == room_id, StarMessage.sender_id == pupil.user_id).values(person_id=person.id))
        rooms[pupil.user_id] = room_id
    await _move_bookings(db, star, rooms)

    # Всё, через что в Звезду могли бы попасть или писать мимо правил «Путеводной».
    passes = list((await db.execute(select(StarRoomPass).where(StarRoomPass.star_id == star_id))).scalars())
    await db.execute(update(StarGuestLink).where(StarGuestLink.star_id == star_id).values(revoked=True))
    await db.execute(update(StarLfg).where(StarLfg.star_id == star_id, StarLfg.status == "open").values(status="cancelled"))
    await db.execute(delete(StarChannelShare).where(or_(
        StarChannelShare.star_id == star_id, StarChannelShare.channel_id.in_(kept))))
    await db.execute(delete(StarShareInvite).where(StarShareInvite.channel_id.in_(kept)))
    for model in (StarInvite, StarBot, StarWebhook, StarWorkflow):
        await db.execute(delete(model).where(model.star_id == star_id))
    await db.execute(delete(ScheduledStarMessage).where(
        ScheduledStarMessage.star_id == star_id, ScheduledStarMessage.sender_id != star.owner_id))
    await db.execute(delete(StarMember).where(StarMember.star_id == star_id, StarMember.user_id != star.owner_id))
    await db.commit()

    await star_audit.record(db, star_id, current_user.id, "to_guide", pupils=len(body.pupils), left=len(leaving))
    for user_id in leaving:
        await manager.send_to_user(user_id, {"type": "star_removed", "star_id": star_id, "reason": "to_guide"})
        await doors.forget_user(star_id, user_id)
    await release_passes(db, passes)
    for channel_id, guests in shared_out.items():
        for guest_id in guests:
            await _broadcast(db, guest_id, {"type": "star_channel_deleted", "channel_id": channel_id})
    await _broadcast(db, star_id, {"type": "star_converted"})
    star, me = await _load_membership(db, star_id, current_user.id)
    return await _detail(db, star, me)
