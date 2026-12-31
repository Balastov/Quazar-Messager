"""Созвездие: Звёзды, участники и роли, приглашения, Спутники и Планеты, сообщения Спутников.

Все лимиты и права проверяются здесь, на сервере; правила — в app.core.stars.
"""

import secrets
import logging
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import delete, func, or_, select, true
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import agents, guide
from app.core import stars as rules
from app.core.avatars import MAX_AVATAR_BYTES, delete_star_avatar_files, detect_image, save_star_avatar
from app.core.backgrounds import (
    MAX_BACKGROUND_BYTES,
    BackgroundRejected,
    check_background,
    delete_background,
    save_background,
)
from app.core import doors
from app.core import blocks, bots, inbox, markup, notify, presence, revisions, shares, star_assets, star_audit, star_files, workflows
from app.core import floors as floors_svc
from app.core import voice
from app.core import premium
from app.core import pseudonyms, livekit
from app.core import room_chat, star_unread, stargazer, telescope
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.stars import Perm
from app.models.star import (
    Star,
    StarBan,
    StarBot,
    StarChannel,
    StarChannelShare,
    StarFile,
    StarInvite,
    StarMember,
    StarMemberTag,
    StarMessage,
    StarMessageAck,
    StarMessageReaction,
    StarMessageRevision,
    StarTag,
    StarThreadSubscription,
)
from app.models.inbox import InboxNotification
from app.models.user import User
from app.schemas.star import (
    CreateChannel,
    CreateInvite,
    CreateStar,
    EditStarMessage,
    InvitePreviewOut,
    ReorderChannels,
    SendStarMessage,
    SetStarReaction,
    StarBanOut,
    SharedStarOut,
    StarChannelOut,
    StarDetailOut,
    StarFileOut,
    StarFloorOut,
    StarInviteOut,
    StarLimitsOut,
    StarMemberOut,
    StarMessageOut,
    StarReactionOut,
    StarReplyOut,
    StarSummaryOut,
    StarTagOut,
    StarUserOut,
    TransferStar,
    UpdateChannel,
    UpdateMemberRole,
    UpdateMemberPseudonym,
    UpdateRolePermissions,
    UpdateStar,
)
from app.models.stargazer import StargazerExchange
from app.ws.hub import manager

router = APIRouter(prefix="/stars", tags=["stars"])
invites_router = APIRouter(prefix="/star-invites", tags=["stars"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]


# --- Вспомогательное ------------------------------------------------------


def _now() -> datetime:
    return datetime.now(timezone.utc)


def not_in_guide(star: Star) -> None:
    """В «Путеводной» один участник — учитель, а Комнаты заводит «Кабинет»: иначе правила доступа не удержать."""
    if star.kind == guide.KIND:
        raise HTTPException(status_code=400, detail="В «Путеводной» этого нет — людей и Комнаты добавляют в «Кабинете»")


def _forbid(detail: str = "Недостаточно прав") -> HTTPException:
    return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=detail)


def _user_out(user: User, pseudonym: str | None = None, star_id: str | None = None, pseudonym_version: int = 0) -> StarUserOut:
    return StarUserOut(
        id=user.id, username=user.username, display_name=pseudonym or user.display_name,
        account_display_name=user.display_name, avatar_url=user.avatar_url, is_premium=user.is_premium,
        pseudonym=pseudonym, pseudonym_star_id=star_id, pseudonym_version=pseudonym_version,
    )


async def _load_membership(db: AsyncSession, star_id: str, user_id: str) -> tuple[Star, StarMember]:
    """Звезда и участие текущего пользователя. Чужим Звёздам — 404, чтобы не раскрывать их.

    Владелец ресурса в любой Звезде действует как её владелец — и там, где он не участник
    (тогда для остальных его как бы нет: в списке участников он не появляется). Его участие
    подменяется копией с ролью owner, в базу она не попадает.
    """
    row = (
        await db.execute(
            select(Star, StarMember)
            .join(StarMember, StarMember.star_id == Star.id)
            .where(Star.id == star_id, StarMember.user_id == user_id)
        )
    ).first()
    if await _is_superuser(db, user_id):
        star = row[0] if row else await db.get(Star, star_id)
        if not star:
            raise HTTPException(status_code=404, detail="Звезда не найдена")
        real = row[1] if row else None
        return star, StarMember(
            star_id=star.id,
            user_id=user_id,
            role="owner",
            joined_at=real.joined_at if real else _now(),
            rules_accepted_at=_now(),
        )
    if not row:
        raise HTTPException(status_code=404, detail="Звезда не найдена")
    return row[0], row[1]


async def _load_viewer(db: AsyncSession, star_id: str, user_id: str) -> tuple[Star, StarMember]:
    """Как _load_membership, но пускает и посетителя по гостевой ссылке в Комнату.

    Посетитель — не участник: его «участие» с ролью visitor в базу не попадает, прав у него нет.
    Используется только там, где посетителю место: карточка Звезды и вход в его Комнату.
    """
    try:
        return await _load_membership(db, star_id, user_id)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        star = await db.get(Star, star_id)
        if not star or not (await floors_svc.room_passes(db, star_id, [user_id])).get(user_id):
            raise
        return star, StarMember(
            star_id=star.id, user_id=user_id, role=floors_svc.VISITOR, joined_at=_now(), rules_accepted_at=_now()
        )


async def _is_superuser(db: AsyncSession, user_id: str) -> bool:
    return bool((await db.execute(select(User.is_superuser).where(User.id == user_id))).scalar_one_or_none())


async def _require_perm(db: AsyncSession, star_id: str, user: User, perm: Perm) -> tuple[Star, StarMember]:
    star, me = await _load_membership(db, star_id, user.id)
    if not rules.has_perm(me.role, perm, star.role_permissions):
        raise _forbid()
    return star, me


async def _target_member(db: AsyncSession, star_id: str, user_id: str) -> StarMember:
    member = (
        await db.execute(
            select(StarMember).where(StarMember.star_id == star_id, StarMember.user_id == user_id)
        )
    ).scalar_one_or_none()
    if not member:
        raise HTTPException(status_code=404, detail="Участник не найден")
    return member


async def _member_ids(db: AsyncSession, star_id: str) -> list[str]:
    result = await db.execute(select(StarMember.user_id).where(StarMember.star_id == star_id))
    return [row[0] for row in result.all()]


async def _member_count(db: AsyncSession, star_id: str) -> int:
    return (
        await db.execute(select(func.count()).select_from(StarMember).where(StarMember.star_id == star_id))
    ).scalar_one()


def _stars(n: int) -> str:
    return f"{n} своих Звезды" if 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14 else f"{n} своих Звёзд"


def _limit_text(user: User, limit: int) -> str:
    current = premium.state(user)
    if not current.active:
        return (f"Без Quazar Premium можно создать не больше {premium.FREE_STARS} Звёзд. "
                f"С Premium — до {premium.PREMIUM_STARS} (в пробном месяце — до {premium.TRIAL_STARS}). "
                "Или удалите либо передайте одну из своих.")
    if current.kind == "trial":
        return (f"В пробном Quazar Premium можно создать до {premium.TRIAL_STARS} Звёзд, "
                f"с полным Premium — до {premium.PREMIUM_STARS}. Удалите или передайте одну из своих.")
    return f"Можно создать не больше {limit} Звёзд. Удалите или передайте одну из своих."


async def _owned_count(db: AsyncSession, user_id: str) -> int:
    return (
        await db.execute(select(func.count()).select_from(Star).where(Star.owner_id == user_id))
    ).scalar_one()


async def _lock_user(db: AsyncSession, user_id: str) -> User:
    """Блокировка строки пользователя: лимит «2 Звезды» не обойти параллельными запросами."""
    user = (
        await db.execute(select(User).where(User.id == user_id).with_for_update())
    ).scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=404, detail="Пользователь не найден")
    return user


def _event_channel_id(event: dict) -> str | None:
    """Канал, к которому относится событие (для общих Спутников — кому ещё его слать)."""
    if isinstance(event.get("channel_id"), str):
        return event["channel_id"]
    for key, field in (("message", "channel_id"), ("channel", "id")):
        nested = event.get(key)
        if isinstance(nested, dict) and isinstance(nested.get(field), str):
            return nested[field]
    return None


async def _floor_scoped(db: AsyncSession, star_id: str, event: dict, channel_id: str | None, also: tuple[str, ...]) -> bool:
    """Рабочая Звезда: этажи, их планы и комнаты видят только те, у кого есть доступ к этажу.

    True — событие уже разослано. Кто не видит комнату, вместо её правки получает удаление:
    так комната, перенесённая на закрытый этаж, пропадает у них сразу.
    """
    kind = event.get("type")
    if kind in ("star_floors", "star_layout"):
        star = await db.get(Star, star_id)
        if not star or star.kind != "work":
            return False
        seen = await floors_svc.views(db, star)
        groups: dict[str, list[str]] = defaultdict(list)
        scoped: dict[str, dict] = {}
        if kind == "star_floors":
            for uid, view in seen.items():
                floors = [f for f in event["floors"] if view.sees_floor(f["id"])]
                key = ",".join(f["id"] for f in floors)
                scoped.setdefault(key, {**event, "floors": floors})
                groups[key].append(uid)
        else:
            # План этажа: кому этаж виден по гостевой ссылке — только свои Комнаты.
            floor_id = event["floor"]["id"]
            rooms = {c.id: c for c in await floors_svc.floor_rooms(db, floor_id)}
            for uid, view in seen.items():
                if not view.sees_floor(floor_id):
                    continue
                placed = [r for r in event["rooms"] if (c := rooms.get(r["channel_id"])) is None or view.sees_room(c)]
                key = ",".join(r["channel_id"] for r in placed)
                scoped.setdefault(key, {**event, "rooms": placed})
                groups[key].append(uid)
        for key, uids in groups.items():
            await manager.broadcast_to_users(uids, await pseudonyms.in_star(db, star_id, {"star_id": star_id, **scoped[key]}))
        return True
    if channel_id:
        audience = await floors_svc.room_audience(db, channel_id)
    else:
        return False
    if audience is None:
        return False
    await manager.broadcast_to_users(
        list(audience | set(also)), await pseudonyms.in_star(db, star_id, {"star_id": star_id, **event})
    )
    if kind == "star_channel_upsert":
        outside = set(await _member_ids(db, star_id)) - audience - set(also)
        if outside:
            await manager.broadcast_to_users(
                list(outside), {"type": "star_channel_deleted", "star_id": star_id, "channel_id": channel_id}
            )
    return True


async def _room_chat_scoped(db: AsyncSession, star_id: str, event: dict, channel_id: str, also: tuple[str, ...]) -> bool:
    """Событие чата комнаты — только тем, кто может его читать. True — уже разослано."""
    channel = await db.get(StarChannel, channel_id)
    if not channel or channel.kind != "planet":
        return False
    star = await db.get(Star, channel.star_id)
    if not star:
        return True
    audience = await room_chat.audience(db, star, channel) | set(also)
    await manager.broadcast_to_users(
        list(audience), await pseudonyms.in_star(db, star_id, {"star_id": star_id, **event})
    )
    return True


async def _broadcast(db: AsyncSession, star_id: str, event: dict, *, also: tuple[str, ...] = ()) -> None:
    """Участникам Звезды. Событие общего Спутника — участникам всех подключённых Звёзд,
    каждому со star_id его Звезды; кто состоит в нескольких — получает один раз."""
    channel_id = _event_channel_id(event)
    if channel_id and event.get("type") in room_chat.CHAT_EVENTS and await _room_chat_scoped(db, star_id, event, channel_id, also):
        return
    if await _floor_scoped(db, star_id, event, channel_id, also):
        return
    star_ids = await shares.audience_star_ids(db, channel_id, star_id) if channel_id else [star_id]
    if len(star_ids) == 1:
        user_ids = set(await _member_ids(db, star_id)) | set(also)
        await manager.broadcast_to_users(list(user_ids), await pseudonyms.in_star(db, star_id, {"star_id": star_id, **event}))
        return
    known = set(star_ids)
    sent: set[str] = set()
    for i, sid in enumerate(star_ids):
        user_ids = set(await _member_ids(db, sid)) - sent
        if i == 0:
            user_ids |= set(also) - sent
        if not user_ids:
            continue
        sent |= user_ids
        await manager.broadcast_to_users(list(user_ids), await pseudonyms.in_star(db, sid,
            shares.for_star({"star_id": star_id, **event}, known, sid)))


def _staff_here(me: StarMember, channel: StarChannel) -> bool:
    """Модератор в этом канале: в общем Спутнике — только у Звезды-хозяина, гости там — участники."""
    return rules.is_staff(me.role) and me.star_id == channel.star_id


def _as_star(outs: list[StarMessageOut], star_id: str) -> list[StarMessageOut]:
    """Сообщения общего Спутника гостевой Звезде — с её star_id (клиент ходит по своим адресам)."""
    for out in outs:
        out.star_id = star_id
    return outs


async def _member_tag_ids(db: AsyncSession, star_id: str, user_id: str | None = None) -> dict[str, list[str]]:
    query = select(StarMemberTag.user_id, StarMemberTag.tag_id).where(StarMemberTag.star_id == star_id)
    if user_id:
        query = query.where(StarMemberTag.user_id == user_id)
    by_user: dict[str, list[str]] = defaultdict(list)
    for uid, tag_id in (await db.execute(query)).all():
        by_user[uid].append(tag_id)
    return by_user


def _active_timeout(member: StarMember) -> datetime | None:
    return member.timeout_until if member.timeout_until and member.timeout_until > _now() else None


async def _work_hours_on(db: AsyncSession, star_id: str) -> bool:
    return bool((await db.execute(select(Star.work_hours_enabled).where(Star.id == star_id))).scalar_one_or_none())


async def _members_out(db: AsyncSession, star_id: str) -> list[StarMemberOut]:
    rows = (
        await db.execute(
            select(StarMember, User)
            .join(User, User.id == StarMember.user_id)
            .where(StarMember.star_id == star_id)
        )
    ).all()
    tags = await _member_tag_ids(db, star_id)
    schedules = await _work_hours_on(db, star_id)
    members = [
        StarMemberOut(
            user=_user_out(user, m.pseudonym, m.star_id, m.pseudonym_version),
            role=m.role,
            joined_at=m.joined_at,
            tag_ids=tags.get(user.id, []),
            timeout_until=_active_timeout(m),
            work_schedule=user.work_schedule if schedules else None,
        )
        for m, user in rows
    ]
    members.sort(key=lambda m: (-rules.rank(m.role), m.joined_at))
    return members


async def _member_out(db: AsyncSession, member: StarMember) -> StarMemberOut:
    user = (await db.execute(select(User).where(User.id == member.user_id))).scalar_one()
    tags = await _member_tag_ids(db, member.star_id, member.user_id)
    return StarMemberOut(
        user=_user_out(user, member.pseudonym, member.star_id, member.pseudonym_version),
        role=member.role,
        joined_at=member.joined_at,
        tag_ids=tags.get(member.user_id, []),
        timeout_until=_active_timeout(member),
        work_schedule=user.work_schedule if await _work_hours_on(db, member.star_id) else None,
    )


async def broadcast_member(db: AsyncSession, member: StarMember) -> StarMemberOut:
    """Участник изменился (роль, теги, тайм-аут) — всем свежая карточка."""
    out = await _member_out(db, member)
    await _broadcast(db, member.star_id, {"type": "star_member_upsert", "member": out.model_dump(mode="json")})
    return out


async def _channels(db: AsyncSession, star_id: str) -> list[StarChannel]:
    result = await db.execute(
        select(StarChannel)
        .where(StarChannel.star_id == star_id)
        .order_by(StarChannel.kind.desc(), StarChannel.position, StarChannel.created_at)
    )
    return list(result.scalars().all())


def _summary(star: Star, my_role: str, member_count: int) -> StarSummaryOut:
    return StarSummaryOut(
        id=star.id,
        name=star.name,
        kind=star.kind,
        owner_id=star.owner_id,
        avatar_url=star.avatar_url,
        background_url=star.background_url,
        created_at=star.created_at,
        member_count=member_count,
        my_role=my_role,
    )


def _star_updated(star: Star) -> dict:
    return {
        "type": "star_updated",
        "name": star.name,
        "owner_id": star.owner_id,
        "avatar_url": star.avatar_url,
        "background_url": star.background_url,
    }


def floors_event(floors: list) -> dict:
    return {
        "type": "star_floors",
        "floors": [StarFloorOut.model_validate(f).model_dump(mode="json") for f in floors],
    }


async def _detail(db: AsyncSession, star: Star, me: StarMember) -> StarDetailOut:
    # Рабочим Звёздам — этаж и места для комнат (в т.ч. созданным до появления карты).
    floors = await floors_svc.ensure_floors(db, star)
    visitor = me.role == floors_svc.VISITOR
    # Посетитель по гостевой ссылке не видит, кто ещё в Звезде, — только тех, кто в его Комнате.
    members = [] if visitor else await _members_out(db, star.id)
    channels = await channels_out(db, star.id)
    # Закрытые для меня этажи: ни этажа, ни его комнат, ни того, кто в них сидит.
    # По гостевой ссылке — этаж только с её Комнатой.
    view = await floors_svc.view_of(db, star, me)
    by_id = {c.id: c for c in await _channels(db, star.id)}
    floors = [f for f in floors if view.sees_floor(f.id)]
    concealed = {c.id for c in channels if c.id in by_id and not view.sees_room(by_id[c.id])}
    if visitor:
        concealed |= {c.id for c in channels if c.id not in by_id}
    channels = [c for c in channels if c.id not in concealed]
    passes = (await floors_svc.room_passes(db, star.id, [me.user_id])).get(me.user_id, {}) if star.kind == "work" else {}
    tags = [] if visitor else (
        await db.execute(select(StarTag).where(StarTag.star_id == star.id).order_by(StarTag.position, StarTag.created_at))
    ).scalars().all()
    return StarDetailOut(
        **_summary(star, me.role, len(members) if not visitor else 0).model_dump(),
        stargazer_enabled=await stargazer.available(db, star, me),
        telescope_enabled=not visitor and bool(await telescope.account_for(db, star.id, star.kind, me.user_id)),
        my_permissions=rules.effective_permissions(me.role, star.role_permissions),
        role_permissions=rules.normalize_role_permissions(star.role_permissions),
        channels=channels,
        members=members,
        # «Скрывать, кто в комнате»: мне — только сколько там человек, если я не из тех, кто видит всех.
        voice={
            k: voice.presence_for(by_id[k], star.kind, me.role, me.user_id) if k in by_id else v
            for k, v in voice.star_presence(star.id).items()
            if k not in concealed
        },
        voice_since={k: v for k, v in voice.star_active_since(star.id).items() if k not in concealed},
        floors=[StarFloorOut.model_validate(f) for f in floors],
        rules_text=None if visitor else star.rules_text,
        rules_accepted=visitor or _rules_ok(star, me),
        welcome_text=None if visitor else star.welcome_text,
        welcome_channel_id=None if visitor else star.welcome_channel_id,
        soundboard=star.soundboard,
        banned_words=list(star.banned_words or []) if me.role in ("owner", "admin") else [],
        tags=[StarTagOut.model_validate(t) for t in tags],
        work_hours_enabled=star.work_hours_enabled and not visitor,
        work_hours=None if visitor else star.work_hours,
        room_passes={c: at for c, at in passes.items() if c not in concealed},
        limits=premium.star_limits(owner := await db.get(User, star.owner_id)),
        owner_premium=premium.active(owner),
    )


async def channels_out(db: AsyncSession, star_id: str) -> list[StarChannelOut]:
    """Каналы Звезды и подключённые к ней общие Спутники (после своих)."""
    own = await _channels(db, star_id)
    guests = await shares.shared_into(db, star_id)
    links = (
        await db.execute(
            select(StarChannelShare.channel_id, Star)
            .join(Star, Star.id == StarChannelShare.star_id)
            .where(StarChannelShare.channel_id.in_([c.id for c in own if c.kind == "satellite"]))
            .order_by(StarChannelShare.created_at)
        )
    ).all() if own else []
    homes = {
        s.id: s
        for s in (await db.execute(select(Star).where(Star.id.in_({c.star_id for c in guests})))).scalars()
    } if guests else {}
    shared_with: dict[str, list[SharedStarOut]] = {}
    for channel_id, other in links:
        shared_with.setdefault(channel_id, []).append(_shared_star(other))
    out = []
    for c in own:
        item = StarChannelOut.model_validate(c)
        item.shared_with = shared_with.get(c.id, [])
        out.append(item)
    for c in guests:
        item = StarChannelOut.model_validate(c)
        item.star_id = star_id
        item.position = 10_000 + item.position
        home = homes.get(c.star_id)
        item.shared_from = _shared_star(home) if home else None
        out.append(item)
    return out


def _shared_star(star: Star) -> SharedStarOut:
    return SharedStarOut(id=star.id, name=star.name, avatar_url=star.avatar_url)


def _rules_ok(star: Star, me: StarMember) -> bool:
    return not star.rules_text or rules.is_staff(me.role) or me.rules_accepted_at is not None


async def assert_room_access(db: AsyncSession, star: Star, me: StarMember, channel: StarChannel) -> None:
    """Комната на этаже, к которому у участника нет доступа."""
    if not await floors_svc.can_use_room(db, star, me, channel):
        raise _forbid("У вас нет доступа к этому этажу")


async def enforce_floor_access(db: AsyncSession, star: Star, user_ids: set[str] | None = None) -> None:
    """Потерявшие доступ к этажу (или чья гостевая ссылка кончилась) выходят из его комнат."""
    if star.kind != "work":
        return
    rooms = {c.id: c for c in await _channels(db, star.id) if c.kind == "planet"}
    seen = await floors_svc.views(db, star)
    for planet_id, room in rooms.items():
        for p in voice.participants(planet_id):
            uid = p.user_id
            if voice.is_guest(uid) or (user_ids is not None and uid not in user_ids):
                continue
            view = seen.get(uid)
            # Не участник и без живой ссылки — тоже выходит (суперпользователь действует как владелец).
            if view is None and await _is_superuser(db, uid):
                continue
            if view is None or not view.sees_room(room):
                await voice.remove_from_planet(star.id, planet_id, uid)


async def passes_changed(db: AsyncSession, star: Star, user_ids: set[str]) -> None:
    """Гостевые ссылки этих людей кончились, отозваны или их Комнату удалили.

    Кто больше не видит Комнату — выходит из неё. Участники и посетители с другими ссылками
    перечитают Звезду; посетитель без живых ссылок теряет Звезду из списка.
    """
    if not user_ids:
        return
    await enforce_floor_access(db, star, user_ids)
    seen = await floors_svc.views(db, star)
    stay = [uid for uid in user_ids if uid in seen]
    if stay:
        await manager.broadcast_to_users(stay, {"type": "star_floor_access", "star_id": star.id})
    for uid in user_ids - set(stay):
        if not await _is_superuser(db, uid):
            await manager.send_to_user(uid, {"type": "star_removed", "star_id": star.id, "reason": "guest_link"})


def assert_can_post(star: Star, me: StarMember) -> None:
    """Писать в Спутники и ставить реакции: не в тайм-ауте и с принятыми правилами."""
    until = _active_timeout(me)
    if until:
        raise _forbid(f"Вы в тайм-ауте до {until.astimezone().strftime('%d.%m %H:%M')}")
    if not _rules_ok(star, me):
        raise _forbid("Сначала примите правила Звезды")


def assert_clean_text(star: Star, me: StarMember, text: str) -> None:
    if rules.bypasses_word_filter(me.role):
        return
    if rules.find_banned_word(text, star.banned_words):
        raise HTTPException(status_code=422, detail="В сообщении есть запрещённое в этой Звезде слово")


async def _remove_member(db: AsyncSession, star_id: str, user_id: str, reason: str) -> None:
    """Удаляет участника и сообщает: ему — что он больше не в Звезде, остальным — что ушёл."""
    await db.execute(
        delete(StarMember).where(StarMember.star_id == star_id, StarMember.user_id == user_id)
    )
    await floors_svc.forget_member(db, star_id, user_id)
    # Ответы Звездочёта строились по доступу участника — вне Звезды им не место.
    await db.execute(delete(StargazerExchange).where(
        StargazerExchange.star_id == star_id, StargazerExchange.user_id == user_id))
    await db.commit()
    await _broadcast(db, star_id, {"type": "star_member_removed", "user_id": user_id, "reason": reason})
    await manager.send_to_user(user_id, {"type": "star_removed", "star_id": star_id, "reason": reason})
    await doors.forget_user(star_id, user_id)
    await voice.evict_user(star_id, user_id)


def _default_channels(star: Star) -> list[StarChannel]:
    if star.kind == guide.KIND:
        return []  # Комнаты появляются вместе с учениками (app/api/guide.py).
    if star.kind == "work":
        planets = [
            StarChannel(
                star_id=star.id,
                kind="planet",
                name="Коворкинг",
                position=0,
                room_kind="coworking",
                capacity=rules.default_capacity("coworking"),
            ),
            StarChannel(
                star_id=star.id,
                kind="planet",
                name="Переговорная",
                position=1,
                room_kind="meeting",
                capacity=rules.default_capacity("meeting"),
            ),
        ]
    else:
        planets = [
            StarChannel(
                star_id=star.id,
                kind="planet",
                name="Общая",
                position=0,
                capacity=rules.DEFAULT_PLANET_CAPACITY,
            )
        ]
    return [StarChannel(star_id=star.id, kind="satellite", name="главный", position=0), *planets]


# --- Звёзды ---------------------------------------------------------------


@router.get("/limits", response_model=StarLimitsOut)
async def get_limits(current_user: CurrentUser, db: Db):
    return StarLimitsOut(
        max_owned_stars=premium.star_limit(current_user),
        owned_stars=await _owned_count(db, current_user.id),
        can_create_work=premium.can_create_work_star(current_user),
        can_create_guide=premium.can_create_guide_star(current_user),
        # Для своих новых Звёзд — по своему Quazar Premium.
        max_star_members=premium.star_limits(current_user)["star_members"] or 0,
        gaming_max_satellites=premium.star_limits(current_user)["gaming_satellites"] or 0,
        gaming_max_planets=premium.star_limits(current_user)["gaming_planets"] or 0,
        planet_max_capacity=rules.PLANET_MAX_CAPACITY,
        room_kinds=rules.ROOM_KINDS,
    )


@router.get("", response_model=list[StarSummaryOut])
async def list_stars(current_user: CurrentUser, db: Db, with_guide: Annotated[bool, Query(alias="guide")] = False):
    """guide — приложение умеет показывать «Путеводную». Старым её не отдаём: без «Кабинета» там пустой экран."""
    counts = (
        select(StarMember.star_id, func.count().label("n"))
        .group_by(StarMember.star_id)
        .subquery()
    )
    rows = (
        await db.execute(
            select(Star, StarMember.role, counts.c.n)
            .join(StarMember, StarMember.star_id == Star.id)
            .join(counts, counts.c.star_id == Star.id)
            .where(StarMember.user_id == current_user.id, true() if with_guide else Star.kind != guide.KIND)
            .order_by(StarMember.joined_at)
        )
    ).all()
    out = [_summary(star, role, n) for star, role, n in rows]
    # Звёзды, куда меня позвали гостевой ссылкой в Комнату, — пока ссылка действует.
    visiting = await floors_svc.visiting_star_ids(db, current_user.id, exclude={star.id for star, _, _ in rows})
    if visiting:
        stars = (await db.execute(select(Star).where(Star.id.in_(visiting)))).scalars()
        out += [_summary(star, floors_svc.VISITOR, 0) for star in sorted(stars, key=lambda st: st.created_at)]
    return out


@router.post("", response_model=StarDetailOut, status_code=status.HTTP_201_CREATED)
async def create_star(body: CreateStar, current_user: CurrentUser, db: Db):
    owner = await _lock_user(db, current_user.id)
    limit = premium.star_limit(owner)
    if limit is not None and await _owned_count(db, current_user.id) >= limit:
        raise HTTPException(status_code=409, detail=_limit_text(owner, limit))
    if body.kind == "work" and not premium.can_create_work_star(owner):
        raise _forbid("Звёзды «Работа» создаются с Quazar Premium — попробуйте бесплатный пробный месяц. "
                      "Игровую Звезду можно создать и без него.")
    if body.kind == guide.KIND and not premium.can_create_guide_star(owner):
        raise _forbid("«Путеводную» можно создать только с подпиской «Бизнес». Чтобы подключить её, напишите в поддержку.")

    star = Star(
        name=body.name,
        kind=body.kind,
        owner_id=current_user.id,
        role_permissions=rules.stored_role_permissions(None),
        visit_code=guide.new_code() if body.kind == guide.KIND else None,
    )
    db.add(star)
    await db.flush()
    me = StarMember(star_id=star.id, user_id=current_user.id, role="owner")
    db.add(me)
    db.add_all(_default_channels(star))
    await db.flush()
    await floors_svc.ensure_floors(db, star)  # «1 этаж» и места для комнат
    await db.commit()
    return await _detail(db, star, me)


@router.get("/{star_id}", response_model=StarDetailOut)
async def get_star(star_id: str, current_user: CurrentUser, db: Db):
    star, me = await _load_viewer(db, star_id, current_user.id)
    return await _detail(db, star, me)


@router.patch("/{star_id}", response_model=StarDetailOut)
async def update_star(star_id: str, body: UpdateStar, current_user: CurrentUser, db: Db):
    star, me = await _load_membership(db, star_id, current_user.id)
    if me.role not in ("owner", "admin"):
        raise _forbid()
    star.name = body.name
    await db.commit()
    await _broadcast(db, star_id, _star_updated(star))
    return await _detail(db, star, me)


@router.post("/{star_id}/avatar", response_model=StarDetailOut)
async def upload_star_avatar(
    star_id: str,
    current_user: CurrentUser,
    db: Db,
    file: Annotated[UploadFile, File(...)],
):
    """Аватар Звезды (JPEG/PNG/WebP/GIF, до 3 МБ) — владелец и админы."""
    star, me = await _load_membership(db, star_id, current_user.id)
    if me.role not in ("owner", "admin"):
        raise _forbid("Аватар Звезды меняют только владелец и админы")
    data = await file.read(MAX_AVATAR_BYTES + 1)
    if len(data) > MAX_AVATAR_BYTES:
        raise HTTPException(status_code=413, detail="Картинка должна быть не больше 3 МБ")
    detected = detect_image(data)
    if not detected:
        raise HTTPException(status_code=422, detail="Подойдёт картинка JPEG, PNG, WebP или GIF")
    star.avatar_url = save_star_avatar(star.id, data, detected[1])
    await db.commit()
    await _broadcast(db, star_id, _star_updated(star))
    return await _detail(db, star, me)


@router.delete("/{star_id}/avatar", response_model=StarDetailOut)
async def remove_star_avatar(star_id: str, current_user: CurrentUser, db: Db):
    star, me = await _load_membership(db, star_id, current_user.id)
    if me.role not in ("owner", "admin"):
        raise _forbid("Аватар Звезды меняют только владелец и админы")
    delete_star_avatar_files(star.id)
    star.avatar_url = None
    await db.commit()
    await _broadcast(db, star_id, _star_updated(star))
    return await _detail(db, star, me)


@router.post("/{star_id}/background", response_model=StarDetailOut)
async def upload_star_background(
    star_id: str,
    current_user: CurrentUser,
    db: Db,
    file: Annotated[UploadFile, File(...)],
):
    """Фон Звезды для всех участников (JPEG/PNG/WebP/GIF, до 5 МБ) — владелец и админы."""
    star, me = await _load_membership(db, star_id, current_user.id)
    if me.role not in ("owner", "admin"):
        raise _forbid("Фон Звезды меняют только владелец и админы")
    data = await file.read(MAX_BACKGROUND_BYTES + 1)
    try:
        ext = check_background(data)
    except BackgroundRejected as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from None
    old = star.background_url
    star.background_url = save_background(data, ext)
    await db.commit()
    delete_background(old)
    await _broadcast(db, star_id, _star_updated(star))
    return await _detail(db, star, me)


@router.delete("/{star_id}/background", response_model=StarDetailOut)
async def remove_star_background(star_id: str, current_user: CurrentUser, db: Db):
    star, me = await _load_membership(db, star_id, current_user.id)
    if me.role not in ("owner", "admin"):
        raise _forbid("Фон Звезды меняют только владелец и админы")
    old = star.background_url
    star.background_url = None
    await db.commit()
    delete_background(old)
    await _broadcast(db, star_id, _star_updated(star))
    return await _detail(db, star, me)


@router.delete("/{star_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_star(star_id: str, current_user: CurrentUser, db: Db):
    star, me = await _load_membership(db, star_id, current_user.id)
    if me.role != "owner":
        raise _forbid("Удалить Звезду может только владелец")
    member_ids = await _member_ids(db, star_id)
    planet_ids = [c.id for c in await _channels(db, star_id) if c.kind == "planet"]
    background = star.background_url
    await db.execute(delete(Star).where(Star.id == star_id))
    await db.commit()
    delete_star_avatar_files(star_id)
    delete_background(background)
    star_assets.delete_star(star_id)
    await manager.broadcast_to_users(
        member_ids, {"type": "star_removed", "star_id": star_id, "reason": "deleted"}
    )
    for channel_id in planet_ids:
        await voice.close_planet(star_id, channel_id)


@router.post("/{star_id}/transfer", response_model=StarDetailOut)
async def transfer_star(star_id: str, body: TransferStar, current_user: CurrentUser, db: Db):
    star, me = await _load_membership(db, star_id, current_user.id)
    if me.role != "owner":
        raise _forbid("Передать Звезду может только владелец")
    if body.user_id == current_user.id:
        raise HTTPException(status_code=400, detail="Звезда уже ваша")
    target = await _target_member(db, star_id, body.user_id)

    recipient = await _lock_user(db, body.user_id)
    limit = premium.star_limit(recipient)
    if limit is not None and await _owned_count(db, body.user_id) >= limit:
        raise HTTPException(status_code=409, detail=f"У этого участника уже {_stars(limit)} — больше ему не положено, передать нельзя.")

    # Прежний владелец — админом (владелец ресурса может передать и чужую Звезду).
    previous = (
        await db.execute(select(StarMember).where(StarMember.star_id == star_id, StarMember.user_id == star.owner_id))
    ).scalar_one_or_none()
    star.owner_id = body.user_id
    target.role = "owner"
    if previous:
        previous.role = "admin"
    await db.commit()

    for member in (target, previous):
        if not member:
            continue
        await _broadcast(
            db, star_id, {"type": "star_member_upsert", "member": (await _member_out(db, member)).model_dump(mode="json")}
        )
    await _broadcast(db, star_id, _star_updated(star))
    return await _detail(db, star, me)


@router.post("/{star_id}/join", response_model=StarDetailOut)
async def join_as_superuser(star_id: str, current_user: CurrentUser, db: Db):
    """Суперпользователь вступает в любую Звезду: без приглашения, бана и лимита участников.
    Остальным Звезды, где их нет, не раскрываем — 404."""
    if not current_user.is_superuser:
        raise HTTPException(status_code=404, detail="Звезда не найдена")
    star = (await db.execute(select(Star).where(Star.id == star_id).with_for_update())).scalar_one_or_none()
    if not star:
        raise HTTPException(status_code=404, detail="Звезда не найдена")
    existing = (
        await db.execute(select(StarMember).where(StarMember.star_id == star.id, StarMember.user_id == current_user.id))
    ).scalar_one_or_none()
    if existing:
        await db.commit()
        star, me = await _load_membership(db, star.id, current_user.id)
        return await _detail(db, star, me)
    not_in_guide(star)
    return await _add_member(db, star, current_user)


async def _add_member(db: AsyncSession, star: Star, user: User) -> StarDetailOut:
    """Новый участник: запись, рассылка, приветствие и сценарии «вступил»."""
    me = StarMember(star_id=star.id, user_id=user.id, role="member")
    db.add(me)
    await db.commit()
    out = await _member_out(db, me)
    await _broadcast(db, star.id, {"type": "star_member_upsert", "member": out.model_dump(mode="json")})
    await _greet(db, star, user)
    await workflows.on_member_joined(db, star, user)
    if user.is_superuser:
        # Суперпользователь и участником действует как владелец — так и в ответе.
        star, me = await _load_membership(db, star.id, user.id)
    return await _detail(db, star, me)


@router.post("/{star_id}/leave", status_code=status.HTTP_204_NO_CONTENT)
async def leave_star(star_id: str, current_user: CurrentUser, db: Db):
    star, _ = await _load_membership(db, star_id, current_user.id)
    # Настоящая роль (у владельца ресурса в _load_membership она всегда owner).
    real = (
        await db.execute(
            select(StarMember.role).where(StarMember.star_id == star_id, StarMember.user_id == current_user.id)
        )
    ).scalar_one_or_none()
    if real is None:
        raise HTTPException(status_code=400, detail="Вы не участник этой Звезды")
    if real == "owner":
        raise HTTPException(
            status_code=400, detail="Владелец не может выйти: передайте Звезду или удалите её."
        )
    await _remove_member(db, star_id, current_user.id, "leave")


# --- Участники, роли, права -----------------------------------------------


@router.patch("/{star_id}/members/{user_id}", response_model=StarMemberOut)
async def update_member_role(
    star_id: str, user_id: str, body: UpdateMemberRole, current_user: CurrentUser, db: Db
):
    _, me = await _load_membership(db, star_id, current_user.id)
    target = await _target_member(db, star_id, user_id)
    if not rules.can_set_role(me.role, target.role, body.role):
        raise _forbid()
    previous = target.role
    target.role = body.role
    await db.commit()
    out = await broadcast_member(db, target)
    # Без права на карту — снова только свои этажи.
    star = await db.get(Star, star_id)
    await enforce_floor_access(db, star, {user_id})
    await star_audit.record(db, star_id, current_user.id, "role", user_id, before=previous, after=body.role)
    return out


@router.patch("/{star_id}/members/{user_id}/pseudonym", response_model=StarMemberOut)
async def update_member_pseudonym(
    star_id: str, user_id: str, body: UpdateMemberPseudonym, current_user: CurrentUser, db: Db
):
    await _load_membership(db, star_id, current_user.id)
    locked = (await db.execute(select(StarMember).where(
        StarMember.star_id == star_id, StarMember.user_id.in_({current_user.id, user_id})
    ).order_by(StarMember.user_id).with_for_update().execution_options(populate_existing=True))).scalars().all()
    members = {member.user_id: member for member in locked}
    actor, target = members.get(current_user.id), members.get(user_id)
    if actor is None or target is None:
        raise HTTPException(status_code=404, detail="Участник не найден")
    if not pseudonyms.can_change_pseudonym(actor.user_id, actor.role, target.user_id, target.role):
        raise _forbid("Можно менять свой псевдоним; владелец и админы могут менять псевдонимы участников без административной роли")
    previous = target.pseudonym
    # Суперпользователи придумывают псевдонимы без цензуры Quazar («Капитан Квазар»).
    if body.pseudonym != previous and not current_user.is_superuser:
        if problem := pseudonyms.pseudonym_violation(body.pseudonym):
            raise HTTPException(status_code=422, detail=problem)
    if previous != body.pseudonym:
        target.pseudonym = body.pseudonym
        target.pseudonym_version += 1
        await db.commit()
        await star_audit.record(db, star_id, current_user.id, "pseudonym", user_id, before=previous, after=body.pseudonym)
    out = await broadcast_member(db, target)
    if previous != body.pseudonym:
        for channel_id in voice.channels_with_user(star_id, user_id):
            try:
                await livekit.room_service.update_name(voice.room_name(channel_id), user_id, out.user.pseudonym or out.user.display_name)
            except livekit.LiveKitError:
                logging.getLogger(__name__).warning("Could not refresh a participant name in LiveKit")
    return out


@router.post("/{star_id}/members/{user_id}/kick", status_code=status.HTTP_204_NO_CONTENT)
async def kick_member(star_id: str, user_id: str, current_user: CurrentUser, db: Db):
    star, me = await _load_membership(db, star_id, current_user.id)
    target = await _target_member(db, star_id, user_id)
    if not rules.can_kick(me.role, target.role, star.role_permissions):
        raise _forbid()
    await _remove_member(db, star_id, user_id, "kick")
    await star_audit.record(db, star_id, current_user.id, "kick", user_id)


@router.post("/{star_id}/members/{user_id}/ban", status_code=status.HTTP_204_NO_CONTENT)
async def ban_member(star_id: str, user_id: str, current_user: CurrentUser, db: Db):
    _, me = await _load_membership(db, star_id, current_user.id)
    target = await _target_member(db, star_id, user_id)
    if not rules.can_ban(me.role, target.role):
        raise _forbid("Блокировать могут только владелец и админы")
    db.add(StarBan(star_id=star_id, user_id=user_id, banned_by=current_user.id))
    await _remove_member(db, star_id, user_id, "ban")
    await star_audit.record(db, star_id, current_user.id, "ban", user_id)


@router.get("/{star_id}/bans", response_model=list[StarBanOut])
async def list_bans(star_id: str, current_user: CurrentUser, db: Db):
    _, me = await _load_membership(db, star_id, current_user.id)
    if me.role not in ("owner", "admin"):
        raise _forbid()
    rows = (
        await db.execute(
            select(StarBan, User)
            .join(User, User.id == StarBan.user_id)
            .where(StarBan.star_id == star_id)
            .order_by(StarBan.created_at.desc())
        )
    ).all()
    return [StarBanOut(user=_user_out(u), banned_by=b.banned_by, created_at=b.created_at) for b, u in rows]


@router.delete("/{star_id}/bans/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def unban(star_id: str, user_id: str, current_user: CurrentUser, db: Db):
    _, me = await _load_membership(db, star_id, current_user.id)
    if me.role not in ("owner", "admin"):
        raise _forbid()
    await db.execute(delete(StarBan).where(StarBan.star_id == star_id, StarBan.user_id == user_id))
    await db.commit()
    await star_audit.record(db, star_id, current_user.id, "unban", user_id)


@router.put("/{star_id}/permissions", response_model=dict[str, list[str]])
async def update_permissions(
    star_id: str, body: UpdateRolePermissions, current_user: CurrentUser, db: Db
):
    star, me = await _load_membership(db, star_id, current_user.id)
    if me.role != "owner":
        raise _forbid("Права настраивает владелец")
    star.role_permissions = rules.stored_role_permissions(body.model_dump())
    await db.commit()
    normalized = rules.normalize_role_permissions(star.role_permissions)
    await _broadcast(db, star_id, {"type": "star_permissions", "role_permissions": normalized})
    await enforce_floor_access(db, star)
    await star_audit.record(db, star_id, current_user.id, "permissions")
    return normalized


# --- Приглашения ----------------------------------------------------------


def _invite_usable(invite: StarInvite) -> bool:
    if invite.expires_at is not None and invite.expires_at <= _now():
        return False
    return invite.max_uses is None or invite.uses < invite.max_uses


@router.post("/{star_id}/invites", response_model=StarInviteOut, status_code=status.HTTP_201_CREATED)
async def create_invite(star_id: str, body: CreateInvite, current_user: CurrentUser, db: Db):
    star, _ = await _require_perm(db, star_id, current_user, Perm.INVITE)
    not_in_guide(star)
    invite = StarInvite(
        code=secrets.token_urlsafe(9),
        star_id=star_id,
        created_by=current_user.id,
        expires_at=_now() + timedelta(hours=body.expires_in_hours) if body.expires_in_hours else None,
        max_uses=body.max_uses,
    )
    db.add(invite)
    await db.commit()
    return invite


@router.get("/{star_id}/invites", response_model=list[StarInviteOut])
async def list_invites(star_id: str, current_user: CurrentUser, db: Db):
    await _require_perm(db, star_id, current_user, Perm.INVITE)
    invites = (
        await db.execute(
            select(StarInvite).where(StarInvite.star_id == star_id).order_by(StarInvite.created_at.desc())
        )
    ).scalars()
    return [i for i in invites if _invite_usable(i)]


@router.delete("/{star_id}/invites/{code}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_invite(star_id: str, code: str, current_user: CurrentUser, db: Db):
    _, me = await _load_membership(db, star_id, current_user.id)
    invite = (
        await db.execute(select(StarInvite).where(StarInvite.code == code, StarInvite.star_id == star_id))
    ).scalar_one_or_none()
    if not invite:
        raise HTTPException(status_code=404, detail="Приглашение не найдено")
    if invite.created_by != current_user.id and me.role not in ("owner", "admin"):
        raise _forbid()
    await db.delete(invite)
    await db.commit()


async def _usable_invite(db: AsyncSession, code: str, *, lock: bool = False) -> StarInvite:
    query = select(StarInvite).where(StarInvite.code == code)
    if lock:
        query = query.with_for_update()
    invite = (await db.execute(query)).scalar_one_or_none()
    if not invite or not _invite_usable(invite):
        raise HTTPException(status_code=404, detail="Приглашение недействительно или истекло")
    return invite


@invites_router.get("/{code}", response_model=InvitePreviewOut)
async def preview_invite(code: str, current_user: CurrentUser, db: Db):
    invite = await _usable_invite(db, code)
    star = (await db.execute(select(Star).where(Star.id == invite.star_id))).scalar_one()
    already = (
        await db.execute(
            select(StarMember).where(StarMember.star_id == star.id, StarMember.user_id == current_user.id)
        )
    ).scalar_one_or_none()
    return InvitePreviewOut(
        code=code,
        star_id=star.id,
        star_name=star.name,
        star_kind=star.kind,
        star_avatar_url=star.avatar_url,
        member_count=await _member_count(db, star.id),
        already_member=already is not None,
    )


@invites_router.post("/{code}/join", response_model=StarDetailOut)
async def join_by_invite(code: str, current_user: CurrentUser, db: Db):
    invite = await _usable_invite(db, code, lock=True)
    star = (
        await db.execute(select(Star).where(Star.id == invite.star_id).with_for_update())
    ).scalar_one()

    existing = (
        await db.execute(
            select(StarMember).where(StarMember.star_id == star.id, StarMember.user_id == current_user.id)
        )
    ).scalar_one_or_none()
    if existing:
        await db.commit()
        return await _detail(db, star, existing)

    banned = (
        await db.execute(
            select(StarBan.id).where(StarBan.star_id == star.id, StarBan.user_id == current_user.id)
        )
    ).scalar_one_or_none()
    # Суперпользователь вступает в любую Звезду: бан и лимит участников его не останавливают.
    if banned and not current_user.is_superuser:
        raise _forbid("Вы заблокированы в этой Звезде")
    # В Звёздах владельца ресурса лимита участников нет; остальным — по Quazar Premium владельца.
    owner = await db.get(User, star.owner_id)
    max_members = premium.star_limits(owner)["star_members"]
    if (
        not current_user.is_superuser
        and max_members is not None
        and await _member_count(db, star.id) >= max_members
    ):
        more = "" if premium.active(owner) else f" С Quazar Premium владельца — до {premium.LIMITS['star_members'][1]}."
        raise HTTPException(
            status_code=409, detail=f"В Звезде уже {max_members} участников — мест нет.{more}"
        )

    invite.uses += 1
    return await _add_member(db, star, current_user)


async def _greet(db: AsyncSession, star: Star, user: User) -> None:
    """Приветствие новичка служебным сообщением в выбранном Спутнике."""
    if not star.welcome_channel_id:
        return
    channel = (
        await db.execute(
            select(StarChannel).where(
                StarChannel.id == star.welcome_channel_id,
                StarChannel.star_id == star.id,
                StarChannel.kind == "satellite",
            )
        )
    ).scalar_one_or_none()
    if not channel:
        return
    template = star.welcome_text or "Встречайте {name} — теперь в Звезде!"
    message = StarMessage(
        star_id=star.id,
        channel_id=channel.id,
        sender_id=user.id,
        kind="system",
        text=template.replace("{name}", user.display_name)[: rules.MAX_MESSAGE_LENGTH],
    )
    db.add(message)
    await db.commit()
    out = (await _messages_out(db, [(message, user)]))[0]
    await _broadcast(db, star.id, {"type": "star_message", "message": out.model_dump(mode="json")})


# --- Каналы: Спутники и Планеты ------------------------------------------


async def _channel(db: AsyncSession, star_id: str, channel_id: str) -> StarChannel:
    channel = (
        await db.execute(
            select(StarChannel).where(StarChannel.id == channel_id, StarChannel.star_id == star_id)
        )
    ).scalar_one_or_none()
    if not channel:
        raise HTTPException(status_code=404, detail="Канал не найден")
    return channel


async def _cabinet_owner(
    db: AsyncSession, star: Star, access: str, owner_id: str | None
) -> str | None:
    """Хозяин личного кабинета: только в Звёздах «Работа» и только из участников."""
    if access != "personal":
        return None
    if star.kind != "work":
        raise HTTPException(status_code=400, detail="Личные кабинеты есть только в Звёздах «Работа»")
    if not owner_id:
        raise HTTPException(status_code=400, detail="Укажите, чей это кабинет")
    await _target_member(db, star.id, owner_id)
    return owner_id


def _channel_event(channel: StarChannel) -> dict:
    # Без shared_*: клиент сохраняет их из списка каналов (у хозяина и гостей они разные).
    return {
        "type": "star_channel_upsert",
        "channel": StarChannelOut.model_validate(channel).model_dump(mode="json", exclude={"shared_from", "shared_with"}),
    }


@router.post("/{star_id}/channels", response_model=StarChannelOut, status_code=status.HTTP_201_CREATED)
async def create_channel(star_id: str, body: CreateChannel, current_user: CurrentUser, db: Db):
    star, me = await _require_perm(db, star_id, current_user, Perm.MANAGE_CHANNELS)
    not_in_guide(star)
    # Блокируем Звезду: два одновременных запроса не превысят лимит каналов.
    await db.execute(select(Star.id).where(Star.id == star_id).with_for_update())

    existing = (
        await db.execute(
            select(func.count(), func.max(StarChannel.position)).where(
                StarChannel.star_id == star_id,
                StarChannel.kind == body.kind,
                # Зал ожидания — системная комната, в лимит не входит; временные Планеты — тоже.
                or_(StarChannel.room_kind.is_(None), StarChannel.room_kind != "lobby"),
                StarChannel.temporary.is_(False),
            )
        )
    ).one()
    count, max_position = existing
    owner = await db.get(User, star.owner_id)
    limit = None if current_user.is_superuser else rules.channel_limit(star.kind, body.kind, owner)
    if limit is not None and count >= limit:
        noun = "Спутников" if body.kind == "satellite" else "Планет"
        name = "gaming_satellites" if body.kind == "satellite" else "gaming_planets"
        more = "" if premium.active(owner) else (
            f" С Quazar Premium " + ("— до" if owner and owner.id == current_user.id else "владельца — до")
            + f" {premium.LIMITS[name][1]}."
        )
        raise HTTPException(
            status_code=409, detail=f"В игровой Звезде можно не больше {limit} {noun}.{more}"
        )

    channel = StarChannel(
        star_id=star_id,
        kind=body.kind,
        name=body.name,
        position=(max_position + 1) if max_position is not None else 0,
    )
    if body.kind == "satellite":
        channel.announcement = body.announcement
    if body.kind == "planet":
        channel.room_kind = body.room_kind if star.kind == "work" else None
        channel.capacity = body.capacity or rules.default_capacity(channel.room_kind)
        channel.access = body.access
        channel.cabinet_owner_id = await _cabinet_owner(db, star, body.access, body.cabinet_owner_id)
        channel.listen_only = body.listen_only
        channel.hide_people = body.hide_people and star.kind == "work"
    db.add(channel)

    floor = None
    if body.kind == "planet" and star.kind == "work":
        floors = await floors_svc.ensure_floors(db, star)
        hidden = await floors_svc.hidden_floor_ids(db, star, me)
        if body.floor_id in hidden:
            raise _forbid("У вас нет доступа к этому этажу")
        visible = [f for f in floors if f.id not in hidden]
        if not visible:
            raise _forbid("У вас нет доступа ни к одному этажу")
        target = next((f for f in visible if f.id == body.floor_id), visible[0])
        floor = await floors_svc.lock_floor(db, star_id, target.id)
        await floors_svc.place_room(db, channel, floor)

    await db.commit()
    await _broadcast(db, star_id, _channel_event(channel))
    if floor:
        await _broadcast(db, star_id, floors_event(await floors_svc.list_floors(db, star_id)))
    await star_audit.record(db, star_id, current_user.id, "channel_create", channel.id, name=channel.name)
    return channel


@router.patch("/{star_id}/channels/{channel_id}", response_model=StarChannelOut)
async def update_channel(
    star_id: str, channel_id: str, body: UpdateChannel, current_user: CurrentUser, db: Db
):
    star, me = await _require_perm(db, star_id, current_user, Perm.MANAGE_CHANNELS)
    channel = await _channel(db, star_id, channel_id)
    await assert_room_access(db, star, me, channel)
    # Кому видно, кто в комнате, зависит и от настройки, и от двери — если поменялось, пересчитываем у всех.
    if star.kind == guide.KIND and body.model_fields_set - {"name"}:
        not_in_guide(star)
    before_hidden = voice.hides_people(channel, star.kind)
    if body.name is not None:
        channel.name = body.name
    if channel.kind == "planet":
        if body.capacity is not None:
            channel.capacity = body.capacity
        if body.room_kind is not None and star.kind == "work" and channel.room_kind != "lobby":
            channel.room_kind = body.room_kind
        if (body.access is not None or body.cabinet_owner_id is not None) and channel.room_kind != "lobby":
            access = body.access or channel.access
            owner_id = body.cabinet_owner_id or channel.cabinet_owner_id
            channel.cabinet_owner_id = await _cabinet_owner(db, star, access, owner_id)
            channel.access = access
    if channel.kind == "planet" and star.kind == "work" and body.hide_people is not None:
        channel.hide_people = body.hide_people
    privacy_changed = voice.hides_people(channel, star.kind) != before_hidden
    listen_only_changed = (
        channel.kind == "planet"
        and body.listen_only is not None
        and body.listen_only != channel.listen_only
    )
    if listen_only_changed:
        channel.listen_only = body.listen_only
    if channel.kind == "satellite" and body.slow_mode_sec is not None:
        channel.slow_mode_sec = body.slow_mode_sec
    if channel.kind == "satellite" and body.announcement is not None:
        channel.announcement = body.announcement

    moved = False
    if (
        channel.kind == "planet"
        and star.kind == "work"
        and body.floor_id is not None
        and body.floor_id != channel.floor_id
    ):
        if not rules.has_perm(me.role, Perm.EDIT_MAP, star.role_permissions):
            raise _forbid("Переносить комнаты между этажами может тот, кто редактирует карту офиса")
        new_floor = await floors_svc.lock_floor(db, star_id, body.floor_id)
        if not new_floor:
            raise HTTPException(status_code=404, detail="Этаж не найден")
        if channel.floor_id:
            old_floor = await floors_svc.lock_floor(db, star_id, channel.floor_id)
            if old_floor:
                old_floor.version += 1
        await floors_svc.place_room(db, channel, new_floor)
        moved = True

    await db.commit()
    await _broadcast(db, star_id, _channel_event(channel))
    if listen_only_changed:
        # Кто уже внутри — сразу забираем (или возвращаем) право на микрофон.
        await voice.set_listen_only(star_id, channel_id, channel.listen_only)
    if privacy_changed and voice.participants(channel_id):
        await voice.broadcast(star_id, channel_id)
    if moved:
        await _broadcast(db, star_id, floors_event(await floors_svc.list_floors(db, star_id)))
        await enforce_floor_access(db, star)
    await star_audit.record(
        db, star_id, current_user.id, "channel_update", channel.id,
        name=channel.name, changes=sorted(body.model_dump(exclude_none=True)),
    )
    return channel


@router.delete("/{star_id}/channels/{channel_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_channel(star_id: str, channel_id: str, current_user: CurrentUser, db: Db):
    star, me = await _require_perm(db, star_id, current_user, Perm.MANAGE_CHANNELS)
    channel = await _channel(db, star_id, channel_id)
    await assert_room_access(db, star, me, channel)
    is_planet = channel.kind == "planet"
    floor = await floors_svc.lock_floor(db, star_id, channel.floor_id) if channel.floor_id else None
    if floor:
        floor.version += 1  # план этажа изменился
    name = channel.name
    guests = await shares.guest_star_ids(db, channel_id)
    # Пропуска по гостевым ссылкам в эту Комнату уходят каскадом — их владельцам скажем отдельно.
    holders = {uid for uid, rooms in (await floors_svc.room_passes(db, star_id)).items() if channel_id in rooms}
    await db.delete(channel)
    await db.commit()
    await _broadcast(db, star_id, {"type": "star_channel_deleted", "channel_id": channel_id})
    # Общий Спутник пропадает и у гостевых Звёзд (подключения ушли каскадом).
    for guest_id in guests:
        await _broadcast(db, guest_id, {"type": "star_channel_deleted", "channel_id": channel_id})
    await star_audit.record(db, star_id, current_user.id, "channel_delete", channel_id, name=name)
    if floor:
        await _broadcast(db, star_id, floors_event(await floors_svc.list_floors(db, star_id)))
    if is_planet:
        await voice.close_planet(star_id, channel_id)
    if star.kind == guide.KIND:
        await guide.forget_strays(db, star_id)
    await passes_changed(db, star, holders)


@router.put("/{star_id}/channels/order", status_code=status.HTTP_204_NO_CONTENT)
async def reorder_channels(star_id: str, body: ReorderChannels, current_user: CurrentUser, db: Db):
    await _require_perm(db, star_id, current_user, Perm.MANAGE_CHANNELS)
    channels = {c.id: c for c in await _channels(db, star_id)}
    # Общие Спутники других Звёзд стоят после своих — их порядок здесь не меняем.
    foreign = set(await shares.shared_channel_ids(db, star_id))
    if not set(body.channel_ids) <= channels.keys() | foreign:
        raise HTTPException(status_code=400, detail="Неизвестный канал")
    own_ids = [i for i in body.channel_ids if i in channels]
    for position, channel_id in enumerate(own_ids):
        channels[channel_id].position = position
    await db.commit()
    await _broadcast(db, star_id, {"type": "star_channels_order", "channel_ids": own_ids})


# --- Сообщения Спутников --------------------------------------------------


async def assert_slow_mode(db: AsyncSession, channel: StarChannel, me: StarMember) -> None:
    """Медленный режим: следующее сообщение — не раньше чем через slow_mode_sec после своего прошлого."""
    if not channel.slow_mode_sec or _staff_here(me, channel):
        return
    last = (
        await db.execute(
            select(func.max(StarMessage.created_at)).where(
                StarMessage.channel_id == channel.id, StarMessage.sender_id == me.user_id
            )
        )
    ).scalar_one_or_none()
    if last:
        wait = channel.slow_mode_sec - (_now() - last).total_seconds()
        if wait > 0:
            raise HTTPException(
                status_code=429, detail=f"Медленный режим: следующее сообщение через {int(wait) + 1} с"
            )


async def _satellite(db: AsyncSession, star_id: str, channel_id: str) -> StarChannel:
    """Спутник этой Звезды или общий Спутник, подключённый к ней. Настройки канала — через _channel."""
    channel = (await db.execute(select(StarChannel).where(StarChannel.id == channel_id))).scalar_one_or_none()
    if not channel or (channel.star_id != star_id and not await shares.is_shared_into(db, channel_id, star_id)):
        raise HTTPException(status_code=404, detail="Канал не найден")
    if channel.kind != "satellite":
        raise HTTPException(status_code=400, detail="Сообщения есть только в Спутниках")
    return channel


async def _chat(db: AsyncSession, star_id: str, channel_id: str, user_id: str) -> tuple[Star, StarMember, StarChannel]:
    """Лента сообщений: Спутник или чат комнаты. Чат комнаты — тем, кто может в неё войти,
    в том числе посетителю по гостевой ссылке в эту комнату (room_chat)."""
    star, me = await _load_viewer(db, star_id, user_id)
    channel = (await db.execute(select(StarChannel).where(StarChannel.id == channel_id))).scalar_one_or_none()
    if channel and channel.kind == "planet" and channel.star_id == star_id:
        if not room_chat.has_chat(channel):
            raise HTTPException(status_code=400, detail="В зале ожидания нет чата")
        if not await room_chat.can_read(db, star, me, channel):
            raise _forbid("Чат комнаты — для тех, кто может в неё войти")
        return star, me, channel
    if me.role == floors_svc.VISITOR:
        raise HTTPException(status_code=404, detail="Канал не найден")
    return star, me, await _satellite(db, star_id, channel_id)


class StargazerTurn(BaseModel):
    question: Annotated[str, StringConstraints(max_length=1500)]
    answer: Annotated[str, StringConstraints(max_length=4000)] = ""


class StargazerQuestion(BaseModel):
    question: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=1500)]
    # Часовой пояс устройства: «вчера» и «за неделю» считаются в нём.
    tz: Annotated[str, StringConstraints(max_length=64)] | None = None
    # Последние вопросы и ответы — чтобы понять уточнение вроде «а позавчера?».
    history: list[StargazerTurn] = Field(default_factory=list, max_length=3)


async def _stargazer_member(db: AsyncSession, star_id: str, user_id: str, response: Response):
    star, member = await _load_membership(db, star_id, user_id)
    if not stargazer.enabled(star, member):
        raise HTTPException(404, "Звездочёт недоступен")
    response.headers["Cache-Control"] = "no-store"
    return star, member


@router.post("/{star_id}/stargazer")
async def ask_stargazer(star_id: str, body: StargazerQuestion, current_user: CurrentUser, db: Db, response: Response):
    # stargazer.ask откатывает транзакцию, и current_user после него просрочен: id берём заранее.
    user_id = current_user.id
    star, member = await _stargazer_member(db, star_id, user_id, response)
    assert_can_post(star, member)
    # Для уточнений берём свою историю с сервера; body.history остаётся для старых клиентов.
    earlier = await stargazer.history(db, star_id, user_id, limit=3)
    closed = await stargazer.closed_ids(db, star, member, earlier)
    earlier = [item for item in earlier if item.id not in closed]
    history = [{"question": item.question[:500], "answer": item.answer[:800]} for item in earlier] or [
        {"question": turn.question[:500], "answer": turn.answer[:800]} for turn in body.history]
    result = await stargazer.ask(db, star, member, body.question, body.tz, history)
    item = await stargazer.remember(db, star_id, user_id, body.question, result)
    # Другие устройства и вкладки подтянут новый ответ.
    await manager.send_to_user(user_id, {"type": "stargazer_history", "star_id": star_id, "id": item.id})
    return {**result, "id": item.id, "created_at": item.created_at.isoformat()}


class StargazerRegenerate(BaseModel):
    mode: Literal["retry", "details", "concise"] = "retry"
    tz: Annotated[str, StringConstraints(max_length=64)] | None = None


@router.post("/{star_id}/stargazer/{exchange_id}/regenerate")
async def regenerate_stargazer(star_id: str, exchange_id: str, body: StargazerRegenerate,
                               current_user: CurrentUser, db: Db, response: Response):
    """Заново ответить на свой вопрос из истории: просто ещё раз, подробнее или короче."""
    user_id = current_user.id  # после stargazer.ask current_user просрочен, как и в ask_stargazer
    star, member = await _stargazer_member(db, star_id, user_id, response)
    assert_can_post(star, member)
    item = await db.get(StargazerExchange, exchange_id)
    if not item or item.star_id != star_id or item.user_id != user_id:
        raise HTTPException(404, "Ответ не найден — обновите историю")
    question, previous, created_at = item.question, item.answer, item.created_at
    earlier = [entry for entry in await stargazer.history(db, star_id, user_id)
               if (entry.created_at, entry.id) < (created_at, exchange_id)][-3:]
    # Ответ, который человеку больше не положен, модели не отдаём — ни в уточнения, ни на переписывание.
    closed = await stargazer.closed_ids(db, star, member, [*earlier, item])
    history = [{"question": entry.question[:500], "answer": entry.answer[:800]} for entry in earlier
               if entry.id not in closed]
    prompt = None if exchange_id in closed else stargazer.REWRITE_PROMPTS[body.mode]
    result = await stargazer.ask(db, star, member, question, body.tz, history,
                                 rewrite=(previous, prompt) if prompt else None)
    # Пока модель думала, запись могли стереть («Очистить историю» на другом устройстве).
    item = await db.get(StargazerExchange, exchange_id)
    if not item:
        raise HTTPException(404, "История очищена — задайте вопрос заново")
    await stargazer.replace_answer(db, item, result)
    await manager.send_to_user(user_id, {"type": "stargazer_history", "star_id": star_id, "id": item.id})
    return {**result, "id": item.id, "created_at": item.created_at.isoformat()}


@router.get("/{star_id}/stargazer/history")
async def stargazer_history(star_id: str, current_user: CurrentUser, db: Db, response: Response):
    star, member = await _stargazer_member(db, star_id, current_user.id, response)
    items = await stargazer.history(db, star_id, current_user.id)
    closed = await stargazer.closed_ids(db, star, member, items)
    return [stargazer.exchange_out(item, item.id in closed) for item in items]


@router.delete("/{star_id}/stargazer/history", status_code=status.HTTP_204_NO_CONTENT)
async def clear_stargazer_history(star_id: str, current_user: CurrentUser, db: Db, response: Response):
    await _stargazer_member(db, star_id, current_user.id, response)
    await stargazer.forget(db, star_id, current_user.id)
    await manager.send_to_user(current_user.id, {"type": "stargazer_history", "star_id": star_id, "id": None})


async def _recordings_out(
    db: AsyncSession, ids: list[str], viewer_id: str | None = None,
) -> dict[str, "RecordingOut"]:
    """Записи встреч для сообщений kind == "recording": время, кто записал, файлы видео и звука.
    Закрытую встречу целиком получает только тот, кому она видна (viewer_id); без viewer_id — заглушка."""
    from app.core import meeting_privacy
    from app.models.recording import RecordingParticipant, RecordingTracks, RoomRecording
    from app.schemas.star import RecordingOut, RecordingParticipantOut

    if not ids:
        return {}
    recs = (await db.execute(select(RoomRecording).where(RoomRecording.id.in_(ids)))).scalars().all()
    closed = [r for r in recs if r.hidden]
    if closed:
        by_star = defaultdict(list)
        for r in closed:
            by_star[r.star_id].append(r.id)
        open_to_me: set[str] = set()
        if viewer_id:
            for sid, rec_ids in by_star.items():
                open_to_me |= await meeting_privacy.visible_recording_ids(db, sid, rec_ids, viewer_id)
        stubs = {
            r.id: RecordingOut(id=r.id, status=r.status, started_by=r.started_by, started_at=r.started_at,
                               ended_at=r.ended_at, hidden=True, locked=True)
            for r in closed if r.id not in open_to_me
        }
        if stubs:
            recs = [r for r in recs if r.id not in stubs]
            ids = [r.id for r in recs]
            if not recs:
                return stubs
    else:
        stubs = {}
    participants = defaultdict(list)
    for person in await db.scalars(select(RecordingParticipant).where(RecordingParticipant.recording_id.in_(ids))
                                   .order_by(RecordingParticipant.id)):
        participants[person.recording_id].append(
            RecordingParticipantOut(id=person.id, user_id=person.user_id, name=person.name)
        )
    speaker_tracks = set(await db.scalars(select(RecordingTracks.recording_id)
                                         .where(RecordingTracks.recording_id.in_(ids))))
    file_ids = [fid for r in recs for fid in (r.video_file_id, r.audio_file_id)]
    files = {f.id: StarFileOut.of(f)
             for f in (await db.execute(select(StarFile).where(StarFile.id.in_(file_ids)))).scalars()}
    return {
        r.id: RecordingOut(id=r.id, status=r.status, started_by=r.started_by, started_at=r.started_at,
                           title=r.title, participants=participants[r.id], metadata_version=r.metadata_version,
                           ended_at=r.ended_at, video=files.get(r.video_file_id), audio=files.get(r.audio_file_id),
                           has_speaker_tracks=r.id in speaker_tracks,
                           files_deleted_by=r.files_deleted_by, files_deleted_at=r.files_deleted_at,
                           hidden=r.hidden,
                           can_hide=await meeting_privacy.can_hide_recording(db, r, viewer_id) if viewer_id else None)
        for r in recs
    } | stubs


async def _recap_refs(db: AsyncSession, message_ids: list[str]) -> dict[str, "RecapRefOut"]:
    """Опубликованные итоги встреч по id их сообщений."""
    from app.models.meeting_recap import MeetingRecap, RoomMeetingRecap
    from app.models.recording import RoomRecording
    from app.schemas.star import RecapRefOut

    if not message_ids:
        return {}
    out = {
        message_id: RecapRefOut(id=rec_id, hidden=hidden)
        for message_id, rec_id, hidden in await db.execute(
            select(MeetingRecap.published_message_id, MeetingRecap.recording_id, RoomRecording.hidden)
            .join(RoomRecording, RoomRecording.id == MeetingRecap.recording_id)
            .where(MeetingRecap.published_message_id.in_(message_ids))
        )
    }
    for recap in await db.scalars(select(RoomMeetingRecap).where(RoomMeetingRecap.published_message_id.in_(message_ids))):
        out[recap.published_message_id] = RecapRefOut(id=recap.id, room_id=recap.room_id, hidden=recap.hidden)
    return out


async def _messages_out(
    db: AsyncSession, rows: list[tuple[StarMessage, User | None]], viewer_id: str | None = None, *, star_id: str | None = None
) -> list[StarMessageOut]:
    """Сообщения с цитатами ответов и реакциями — двумя запросами на всю страницу."""
    reply_ids = {m.reply_to_id for m, _ in rows if m.reply_to_id}
    root_ids = {m.thread_id for m, _ in rows if m.thread_id}
    root_authors = dict((await db.execute(select(StarMessage.id, StarMessage.sender_id)
        .where(StarMessage.id.in_(root_ids)))).all()) if root_ids else {}
    replies: dict[str, StarReplyOut] = {}
    if reply_ids:
        reply_rows = await db.execute(
            select(StarMessage, User)
            .outerjoin(User, User.id == StarMessage.sender_id)
            .where(StarMessage.id.in_(reply_ids))
        )
        replies = {
            m.id: StarReplyOut(id=m.id, sender=_user_out(u) if u else None, text=m.text, bot_name=m.bot_name)
            for m, u in reply_rows.all()
        }

    reactions: dict[str, list[StarReactionOut]] = defaultdict(list)
    if rows:
        reaction_rows = await db.execute(
            select(StarMessageReaction)
            .where(StarMessageReaction.message_id.in_([m.id for m, _ in rows]))
            .order_by(StarMessageReaction.created_at)
        )
        for r in reaction_rows.scalars():
            reactions[r.message_id].append(StarReactionOut(user_id=r.user_id, emoji=r.emoji))

    from app.api.star_play import lfgs_out, polls_out

    polls = await polls_out(db, [m.ref_id for m, _ in rows if m.kind == "poll" and m.ref_id], viewer_id)
    lfgs = await lfgs_out(db, [m.ref_id for m, _ in rows if m.kind == "lfg" and m.ref_id])
    threads = await thread_summaries(db, [m.id for m, _ in rows if not m.thread_id])
    threads_new: dict[str, int] = {}
    if viewer_id and star_id:
        threads_new = await star_unread.thread_unread(db, viewer_id, star_id, list(threads))
    file_ids = [m.id for m, _ in rows if m.kind == "file"]
    files: dict[str, StarFileOut] = {}
    if file_ids:
        for f in (await db.execute(select(StarFile).where(StarFile.message_id.in_(file_ids)))).scalars():
            files[f.message_id] = StarFileOut.of(f)
    recordings = await _recordings_out(db, [m.ref_id for m, _ in rows if m.kind == "recording" and m.ref_id], viewer_id)
    recaps = await _recap_refs(db, [m.id for m, _ in rows if m.kind == "meeting_recap"])
    ack_ids = [m.id for m, _ in rows if m.ack_required]
    ack_counts: dict[str, int] = {}
    my_acks: set[str] = set()
    if ack_ids:
        ack_counts = dict(
            (
                await db.execute(
                    select(StarMessageAck.message_id, func.count())
                    .where(StarMessageAck.message_id.in_(ack_ids))
                    .group_by(StarMessageAck.message_id)
                )
            ).all()
        )
        if viewer_id:
            my_acks = set(
                (
                    await db.execute(
                        select(StarMessageAck.message_id).where(
                            StarMessageAck.message_id.in_(ack_ids), StarMessageAck.user_id == viewer_id
                        )
                    )
                ).scalars().all()
            )

    outs = [
        StarMessageOut(
            id=m.id,
            star_id=m.star_id,
            channel_id=m.channel_id,
            sender=_user_out(u) if u else None,
            text=m.text,
            kind=m.kind,
            poll=polls.get(m.ref_id) if m.kind == "poll" else None,
            lfg=lfgs.get(m.ref_id) if m.kind == "lfg" else None,
            recording=recordings.get(m.ref_id) if m.kind == "recording" else None,
            recap=recaps.get(m.id),
            file=files.get(m.id),
            mentions=m.mentions or [],
            mention_all=m.mention_all,
            link_preview=m.link_preview,
            bot_name=m.bot_name,
            agent_name=m.agent_name,
            bot_kind=m.bot_kind,
            bot_id=m.bot_id,
            buttons=m.buttons or [],
            thread_id=m.thread_id,
            thread_author_id=root_authors.get(m.thread_id),
            thread_count=threads.get(m.id, (0, None, []))[0],
            thread_last_at=threads.get(m.id, (0, None, []))[1],
            thread_participants=threads.get(m.id, (0, None, []))[2],
            thread_unread=threads_new.get(m.id, 0),
            ack_required=m.ack_required,
            ack_count=ack_counts.get(m.id, 0),
            acked=m.id in my_acks,
            created_at=m.created_at,
            edited_at=m.edited_at,
            reply_to=replies.get(m.reply_to_id) if m.reply_to_id else None,
            reactions=reactions[m.id],
        )
        for m, u in rows
    ]
    for sid in ({star_id} if star_id else {m.star_id for m, _ in rows}):
        await pseudonyms.in_star(db, sid, outs if star_id else [out for out in outs if out.star_id == sid])
    return outs


async def _star_message(db: AsyncSession, star_id: str, channel_id: str, message_id: str) -> StarMessage:
    message = (
        await db.execute(
            select(StarMessage).where(StarMessage.id == message_id, StarMessage.channel_id == channel_id)
        )
    ).scalar_one_or_none()
    if not message or (message.star_id != star_id and not await shares.is_shared_into(db, channel_id, star_id)):
        raise HTTPException(status_code=404, detail="Сообщение не найдено")
    return message


async def thread_root(db: AsyncSession, star_id: str, channel_id: str, root_id: str) -> StarMessage:
    root = await _star_message(db, star_id, channel_id, root_id)
    if root.thread_id or root.kind == "system":
        raise HTTPException(status_code=422, detail="Ветку можно начать только от обычного сообщения")
    return root


@router.get("/{star_id}/channels/{channel_id}/messages", response_model=list[StarMessageOut])
async def list_messages(
    star_id: str,
    channel_id: str,
    current_user: CurrentUser,
    db: Db,
    limit: int = Query(50, ge=1, le=100),
    before_id: str | None = Query(None),
):
    await _chat(db, star_id, channel_id, current_user.id)

    query = (
        select(StarMessage, User)
        .outerjoin(User, User.id == StarMessage.sender_id)
        # Ответы в ветках в ленте не показываются — только сводка под корнем.
        .where(StarMessage.channel_id == channel_id, StarMessage.thread_id.is_(None))
    )
    if before_id:
        cursor = (
            await db.execute(select(StarMessage.created_at).where(StarMessage.id == before_id))
        ).scalar_one_or_none()
        if cursor:
            query = query.where(StarMessage.created_at < cursor)
    rows = (await db.execute(query.order_by(StarMessage.created_at.desc()).limit(limit))).all()
    return _as_star(await _messages_out(db, [(m, u) for m, u in reversed(rows)], current_user.id, star_id=star_id), star_id)


@router.get("/{star_id}/latest", response_model=list[StarMessageOut])
async def latest_messages(star_id: str, current_user: CurrentUser, db: Db, limit: int = Query(5, ge=1, le=20)):
    """«Обзор»: последнее сообщение каждого Спутника (своего и общего), свежие первыми."""
    await _load_membership(db, star_id, current_user.id)
    satellites = [c.id for c in await _channels(db, star_id) if c.kind == "satellite"]
    satellites += await shares.shared_channel_ids(db, star_id)
    last = (
        select(StarMessage.id)
        .where(StarMessage.channel_id.in_(satellites), StarMessage.thread_id.is_(None))
        .distinct(StarMessage.channel_id)
        .order_by(StarMessage.channel_id, StarMessage.created_at.desc())
    )
    rows = (
        await db.execute(
            select(StarMessage, User)
            .outerjoin(User, User.id == StarMessage.sender_id)
            .where(StarMessage.id.in_(last))
            .order_by(StarMessage.created_at.desc())
            .limit(limit)
        )
    ).all()
    return _as_star(await _messages_out(db, [(m, u) for m, u in rows], current_user.id, star_id=star_id), star_id)


@router.post(
    "/{star_id}/channels/{channel_id}/messages",
    response_model=StarMessageOut,
    status_code=status.HTTP_201_CREATED,
)
async def send_message(
    star_id: str, channel_id: str, body: SendStarMessage, current_user: CurrentUser, db: Db
):
    star, me, channel, reply_to = await prepare_message(db, star_id, channel_id, body, current_user)
    file = None
    if body.file_id:
        file = (
            await db.execute(
                select(StarFile)
                .where(
                    StarFile.id == body.file_id,
                    StarFile.channel_id == channel_id,
                    StarFile.uploader_id == current_user.id,
                    StarFile.message_id.is_(None),
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        if not file:
            raise HTTPException(status_code=422, detail="Файл не найден — загрузите его снова")
    mentions, everyone = await _mentions(db, star_id, me, body.text, channel)
    message = StarMessage(
        # Сообщения общего Спутника хранятся у Звезды-хозяина.
        star_id=channel.star_id,
        channel_id=channel_id,
        sender_id=current_user.id,
        text=body.text,
        kind="file" if file else "text",
        reply_to_id=body.reply_to_id,
        thread_id=body.thread_id,
        ack_required=body.ack_required,
        mentions=mentions,
        mention_all=everyone,
        link_preview=body.link_preview.model_dump() if body.link_preview else None,
        agent_name=agents.acting_agent.get(),
    )
    db.add(message)
    await db.flush()
    if file:
        file.message_id = message.id
    activity = await message_activity(db, star, channel, message)
    await db.commit()
    await inbox.publish(db, activity)
    return await publish_star_message(db, star, channel, message, current_user, reply_to, file)


async def publish_star_message(
    db: AsyncSession, star: Star, channel: StarChannel, message: StarMessage, sender: User,
    reply_to: StarMessage | None = None, file: StarFile | None = None,
) -> StarMessageOut:
    star_id, channel_id = star.id, channel.id
    out = (await _messages_out(db, [(message, sender)]))[0]
    await _broadcast(db, star_id, {"type": "star_message", "message": out.model_dump(mode="json")})
    if message.thread_id:
        await thread_event(db, star_id, channel_id, message.thread_id)
    await _push_message(db, star, channel, message, sender, reply_to, file)
    bots.dispatch_later(await bot_targets(db, channel), out.model_dump(mode="json"))
    out.star_id = star_id
    return await pseudonyms.in_star(db, star_id, out)


async def bot_targets(
    db: AsyncSession, channel: StarChannel, exclude_bot_id: str | None = None
) -> list[tuple[str, str, str]]:
    """Боты Звезды-хозяина канала, которым слать новые сообщения: (id, events_url, signing_secret)."""
    rows = await db.execute(
        select(StarBot.id, StarBot.events_url, StarBot.signing_secret).where(
            StarBot.star_id == channel.star_id,
            StarBot.events_url.is_not(None),
            StarBot.message_events.is_(True),
        )
    )
    return [(i, url, secret) for i, url, secret in rows.all() if i != exclude_bot_id]


async def prepare_message(
    db: AsyncSession,
    star_id: str,
    channel_id: str,
    body: SendStarMessage,
    current_user: User,
    *,
    check_slow_mode: bool = True,
) -> tuple[Star, StarMember, StarChannel, StarMessage | None]:
    """Общие проверки обычной и отложенной отправки; права проверяются и при доставке."""
    star, me, channel = await _chat(db, star_id, channel_id, current_user.id)
    assert_can_post(star, me)
    # В общем Спутнике админы гостевой Звезды — обычные участники.
    is_admin = me.role in ("owner", "admin") and me.star_id == channel.star_id
    # В объявлениях пишут владелец и админы; обсуждать в ветках может любой.
    if channel.announcement and not body.thread_id and not is_admin:
        raise _forbid("Здесь пишут только владелец и админы — обсудить можно в ветке")
    if body.ack_required and not (channel.announcement and is_admin and not body.thread_id):
        raise HTTPException(status_code=422, detail="Подтверждение — только для объявлений")
    if body.thread_id:
        await thread_root(db, star_id, channel_id, body.thread_id)
    if check_slow_mode:
        await assert_slow_mode(db, channel, me)
    assert_clean_text(star, me, body.text)
    reply_to = None
    if body.reply_to_id:
        try:
            reply_to = await _star_message(db, star_id, channel_id, body.reply_to_id)
        except HTTPException:
            raise HTTPException(status_code=422, detail="Сообщение для ответа не найдено") from None
    return star, me, channel, reply_to


async def _mentions(
    db: AsyncSession, star_id: str, me: StarMember, text: str, channel: StarChannel | None = None
) -> tuple[list[str], bool]:
    """@имя участников этой Звезды и @группа (все, у кого роль с этим именем упоминания).

    @все и @here — только у модераторов и выше (у остальных это просто текст). @here упоминает
    тех, кто в сети прямо сейчас: их id попадают в mentions, как при упоминании по имени.
    """
    if "@" not in text:
        return [], False
    # В общем Спутнике — участники всех подключённых Звёзд.
    star_ids = await shares.audience_star_ids(db, channel.id, star_id) if channel else [star_id]
    names = dict(
        (
            await db.execute(
                select(func.lower(User.username), User.id)
                .join(StarMember, StarMember.user_id == User.id)
                .where(StarMember.star_id.in_(star_ids))
            )
        ).all()
    )
    groups: dict[str, list[str]] = {}
    for handle, user_id in (
        await db.execute(
            select(func.lower(StarTag.handle), StarMemberTag.user_id)
            .join(StarMemberTag, StarMemberTag.tag_id == StarTag.id)
            .where(StarTag.star_id == star_id, StarTag.handle.is_not(None))
        )
    ).all():
        groups.setdefault(handle, []).append(user_id)
    found = notify.find_mentions(text, names, groups)
    staff = _staff_here(me, channel) if channel else rules.is_staff(me.role)
    if found.here and staff:
        found.ids.update(uid for uid in names.values() if presence.status_of(uid) == presence.ONLINE)
    found.ids.discard(me.user_id)
    return sorted(found.ids), found.everyone and staff


async def message_activity(
    db: AsyncSession, star: Star, channel: StarChannel, message: StarMessage
) -> list[InboxNotification]:
    mentioned = set(message.mentions or [])
    followers = set()
    if message.thread_id:
        followers.update((await db.scalars(
            select(StarThreadSubscription.user_id).where(StarThreadSubscription.root_id == message.thread_id)
        )).all())
    wanted = (mentioned | followers) - {message.sender_id}
    if not wanted and not message.mention_all:
        return []

    if channel.kind == "planet":
        readers = await room_chat.audience(db, star, channel)
        contexts = {star.id: readers if message.mention_all else readers & wanted}
    else:
        star_ids = await shares.audience_star_ids(db, channel.id, channel.star_id)
        query = select(StarMember.star_id, StarMember.user_id).where(StarMember.star_id.in_(star_ids))
        if not message.mention_all:
            query = query.where(StarMember.user_id.in_(wanted))
        contexts = {sid: set() for sid in star_ids}
        for sid, uid in (await db.execute(query)).all():
            contexts[sid].add(uid)

    # Заблокировавшие автора здесь (в Спутниках или в Планетах/Комнатах) его упоминаний не получают.
    sent = {message.sender_id} | await blocks.blockers_of(
        db, message.sender_id, blocks.channel_scope(channel.kind), set().union(*contexts.values())
    )
    activity = []
    for sid, users in contexts.items():
        recipients = users - sent
        sent.update(recipients)
        mentions = recipients if message.mention_all else recipients & mentioned
        data = {"star_id": sid, "channel_id": channel.id, "message_id": message.id, "thread_id": message.thread_id}
        body = f"#{channel.name}" if channel.kind == "satellite" else ""
        activity.extend(inbox.add(db, mentions, "mention", "Вас упомянули", body, data))
        activity.extend(inbox.add(db, recipients - mentions, "thread_reply", "Новый ответ в ветке", body, data))
    return activity


async def _push_message(
    db: AsyncSession,
    star: Star,
    channel: StarChannel,
    message: StarMessage,
    sender: User,
    reply_to: StarMessage | None,
    file: StarFile | None,
) -> None:
    """Push тем, кто не в приложении: по их уровню уведомлений. Ответ мне и ответ в моей ветке — как упоминание."""
    also = {reply_to.sender_id} if reply_to and reply_to.sender_id else set()
    if message.thread_id:
        root_author = (
            await db.execute(select(StarMessage.sender_id).where(StarMessage.id == message.thread_id))
        ).scalar_one_or_none()
        if root_author:
            also.add(root_author)
    also.discard(sender.id)
    targets = await notify.star_push_targets(db, star, channel, message, also)
    blockers = await blocks.blockers_of(db, sender.id, blocks.channel_scope(channel.kind), targets)
    targets = [uid for uid in targets if uid not in blockers]
    body = markup.plain_text(message.text or "") or (f"📎 {file.name}" if file else "")
    contexts = {star.id: targets}
    star_names = {star.id: star.name}
    audience = await shares.audience_star_ids(db, channel.id, channel.star_id)
    if len(audience) > 1 and targets:
        selected = {}
        for uid, sid in (await db.execute(select(StarMember.user_id, StarMember.star_id).where(
            StarMember.user_id.in_(targets), StarMember.star_id.in_(audience)))).all():
            if uid not in selected or audience.index(sid) < audience.index(selected[uid]):
                selected[uid] = sid
        contexts = {sid: [uid for uid in targets if selected.get(uid) == sid] for sid in audience}
        star_names = dict((await db.execute(select(Star.id, Star.name).where(Star.id.in_(audience)))).all())
    for sid, users in contexts.items():
        sender_profile = await pseudonyms.in_star(db, sid, _user_out(sender))
        notify.push_later(users, {
            "type": "star_message", "title": f"{sender_profile.pseudonym or sender.display_name} · #{channel.name} · {star_names.get(sid, star.name)}",
            "body": body[:200], "star_id": sid, "channel_id": channel.id, "message_id": message.id, "thread_id": message.thread_id,
            "tag": f"quazar-star-message-{message.id}",
            "sender_name": sender_profile.pseudonym or sender.display_name, "channel_name": channel.name,
            "star_name": star_names.get(sid, star.name),
            "sent_at": message.created_at.isoformat() if message.created_at else None,
        })


async def thread_summaries(db: AsyncSession, root_ids: list[str]) -> dict[str, tuple[int, datetime | None, list[str]]]:
    """root_id → (сколько ответов, когда последний, до трёх последних участников)."""
    if not root_ids:
        return {}
    rows = (
        await db.execute(
            select(StarMessage.thread_id, StarMessage.sender_id, StarMessage.created_at)
            .where(StarMessage.thread_id.in_(root_ids))
            .order_by(StarMessage.created_at.desc())
        )
    ).all()
    out: dict[str, tuple[int, datetime | None, list[str]]] = {}
    for root_id, sender_id, at in rows:
        count, last, people = out.get(root_id, (0, None, []))
        if sender_id and sender_id not in people and len(people) < 3:
            people = [*people, sender_id]
        out[root_id] = (count + 1, last or at, people)
    return out


async def thread_event(db: AsyncSession, star_id: str, channel_id: str, root_id: str) -> None:
    count, last, people = (await thread_summaries(db, [root_id])).get(root_id, (0, None, []))
    await _broadcast(
        db,
        star_id,
        {
            "type": "star_thread",
            "channel_id": channel_id,
            "root_id": root_id,
            "count": count,
            "last_at": last.isoformat() if last else None,
            "participants": people,
        },
    )


@router.patch("/{star_id}/channels/{channel_id}/messages/{message_id}", response_model=StarMessageOut)
async def edit_message(
    star_id: str,
    channel_id: str,
    message_id: str,
    body: EditStarMessage,
    current_user: CurrentUser,
    db: Db,
):
    """Исправить можно только своё сообщение — модераторам доступно лишь удаление."""
    star, me, channel = await _chat(db, star_id, channel_id, current_user.id)
    message = await _star_message(db, star_id, channel_id, message_id)
    if message.sender_id != current_user.id or message.kind != "text":
        raise _forbid("Исправить можно только своё сообщение")
    assert_can_post(star, me)
    assert_clean_text(star, me, body.text)
    await stage_star_message_edit(db, me, channel, message, body.text)
    await db.commit()
    await publish_star_message_edit(db, star_id, message)
    return _as_star(await _messages_out(db, [(message, current_user)], star_id=star_id), star_id)[0]


async def stage_star_message_edit(
    db: AsyncSession, me: StarMember, channel: StarChannel, message: StarMessage, text: str,
) -> None:
    if text != message.text:
        await revisions.remember(
            db, StarMessageRevision, message.id, message.edited_at or message.created_at, text=message.text
        )
    message.text = text
    # Ссылки в новом тексте другие — старое превью убираем.
    message.link_preview = None
    # Упоминания пересчитываем для подсветки; push о правке не шлём.
    message.mentions, message.mention_all = await _mentions(db, me.star_id, me, text, channel)
    message.edited_at = _now()


async def publish_star_message_edit(db: AsyncSession, star_id: str, message: StarMessage) -> None:
    await _broadcast(
        db,
        star_id,
        {
            "type": "star_message_edited",
            "channel_id": message.channel_id,
            "message_id": message.id,
            "text": message.text,
            "edited_at": message.edited_at.isoformat(),
            "mentions": message.mentions or [],
            "mention_all": message.mention_all,
        },
    )


class StarRevisionOut(BaseModel):
    text: str
    written_at: datetime


@router.get(
    "/{star_id}/channels/{channel_id}/messages/{message_id}/revisions", response_model=list[StarRevisionOut]
)
async def list_revisions(star_id: str, channel_id: str, message_id: str, current_user: CurrentUser, db: Db):
    """Прежние версии исправленного сообщения, старые первыми. Текущая — в самом сообщении."""
    await _chat(db, star_id, channel_id, current_user.id)
    await _star_message(db, star_id, channel_id, message_id)
    rows = await db.execute(
        select(StarMessageRevision)
        .where(StarMessageRevision.message_id == message_id)
        .order_by(StarMessageRevision.written_at)
    )
    return [StarRevisionOut(text=r.text, written_at=r.written_at) for r in rows.scalars()]


@router.put(
    "/{star_id}/channels/{channel_id}/messages/{message_id}/reaction",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def set_reaction(
    star_id: str,
    channel_id: str,
    message_id: str,
    body: SetStarReaction,
    current_user: CurrentUser,
    db: Db,
):
    """Поставить или сменить свою реакцию (одна на человека)."""
    star, me, _ = await _chat(db, star_id, channel_id, current_user.id)
    await _star_message(db, star_id, channel_id, message_id)
    assert_can_post(star, me)
    now = _now()
    await db.execute(
        insert(StarMessageReaction)
        .values(message_id=message_id, user_id=current_user.id, emoji=body.emoji, created_at=now)
        .on_conflict_do_update(
            index_elements=[StarMessageReaction.message_id, StarMessageReaction.user_id],
            set_={"emoji": body.emoji, "created_at": now},
        )
    )
    await db.commit()
    await _broadcast_reaction(db, star_id, channel_id, message_id, current_user.id, body.emoji)


@router.delete(
    "/{star_id}/channels/{channel_id}/messages/{message_id}/reaction",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def remove_reaction(
    star_id: str, channel_id: str, message_id: str, current_user: CurrentUser, db: Db
):
    await _chat(db, star_id, channel_id, current_user.id)
    await _star_message(db, star_id, channel_id, message_id)
    await db.execute(
        delete(StarMessageReaction).where(
            StarMessageReaction.message_id == message_id,
            StarMessageReaction.user_id == current_user.id,
        )
    )
    await db.commit()
    await _broadcast_reaction(db, star_id, channel_id, message_id, current_user.id, None)


async def _broadcast_reaction(
    db: AsyncSession, star_id: str, channel_id: str, message_id: str, user_id: str, emoji: str | None
) -> None:
    await _broadcast(
        db,
        star_id,
        {
            "type": "star_message_reaction",
            "channel_id": channel_id,
            "message_id": message_id,
            "user_id": user_id,
            "emoji": emoji,
        },
    )


@router.delete(
    "/{star_id}/channels/{channel_id}/messages/{message_id}", status_code=status.HTTP_204_NO_CONTENT
)
async def delete_message(
    star_id: str, channel_id: str, message_id: str, current_user: CurrentUser, db: Db
):
    star, me, _ = await _chat(db, star_id, channel_id, current_user.id)
    message = await _star_message(db, star_id, channel_id, message_id)
    # Чужие сообщения общего Спутника удаляют модераторы Звезды-хозяина, гости — только свои.
    home = message.star_id == me.star_id
    sender_role = None
    if message.sender_id:
        sender = (
            await db.execute(
                select(StarMember.role).where(
                    StarMember.star_id == message.star_id, StarMember.user_id == message.sender_id
                )
            )
        ).scalar_one_or_none()
        sender_role = sender
    if not rules.can_delete_message(
        current_user.id, me.role if home else "member", message.sender_id, sender_role, star.role_permissions
    ):
        raise _forbid()
    if message.sender_id != current_user.id:
        await star_audit.record(
            db, star_id, current_user.id, "message_delete", message.sender_id, text=message.text[:200]
        )

    await remove_message(db, star_id, message)


async def remove_message(db: AsyncSession, star_id: str, message: StarMessage) -> None:
    """Удалить сообщение (права уже проверены): с ответами в ветке и их файлами, всем — событие."""
    channel_id, message_id, root_id = message.channel_id, message.id, message.thread_id
    # Файлы сообщения и его ветки: строки уйдут каскадом, с диска убираем сразу.
    file_ids = (
        await db.execute(
            select(StarFile.id)
            .join(StarMessage, StarMessage.id == StarFile.message_id)
            .where(or_(StarMessage.id == message.id, StarMessage.thread_id == message.id))
        )
    ).scalars().all()
    await db.delete(message)
    await db.commit()
    for file_id in file_ids:
        star_files.delete_file(file_id)
    await _broadcast(
        db,
        star_id,
        {"type": "star_message_deleted", "channel_id": channel_id, "message_id": message_id},
    )
    if root_id:
        await thread_event(db, star_id, channel_id, root_id)
