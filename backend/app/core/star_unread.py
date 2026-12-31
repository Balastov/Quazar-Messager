"""Непрочитанное в Звёздах: Спутники и чаты комнат, рабочие и игровые Звёзды.

Отметка «прочитано до» (star_channel_reads) одна на человека и канал — общая для всех его
устройств. Пока канал ни разу не открывали, считаем с star_members.unread_since (время
вступления; у старых участников — время появления колонки). Непрочитанные — сообщения ленты
после отметки не от меня; ответы в ветках не считаются, как и в окне Quazar. Упоминания —
@я, @все и ответы на мои сообщения.

Ветки считаются отдельно — число новых ответов на плашке под корнем (star_thread_reads; пока ветку
не открывали — с star_members.threads_since).

Каналы — те, что человек видит в Звезде: свои Спутники, подключённые общие Спутники и чаты
комнат, которые он может читать (доступ к этажам рабочей Звезды; у закрытой комнаты — кто может
в неё войти, см. room_chat).
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy import and_, case, cast, false, func, not_, or_, select
from sqlalchemy.dialects.postgresql import JSONB, insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core import blocks, room_chat, shares
from app.models.star import Star, StarChannel, StarChannelRead, StarMember, StarMessage, StarThreadRead


@dataclass
class ChannelUnread:
    star_id: str
    channel_id: str
    count: int
    mentions: int


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def _visible_channels(db: AsyncSession, star: Star, member: StarMember) -> list[str]:
    """Каналы с лентой, которые участник видит в этой Звезде."""
    own = list((await db.execute(select(StarChannel).where(StarChannel.star_id == star.id))).scalars())
    ids = [c.id for c in own if c.kind == "satellite"]
    if any(room_chat.has_chat(c) for c in own):
        # Чат комнаты — по тем же правилам, что и сам чат: закрытую комнату видно в списке,
        # но читает её чат только тот, кто может войти. Иначе число не сбросить (прочитать — 403).
        hidden = await room_chat.hidden_rooms(db, star, member)
        ids += [c.id for c in own if room_chat.has_chat(c) and c.id not in hidden]
    ids += [c.id for c in await shares.shared_into(db, star.id) if c.kind == "satellite"]
    return ids


async def unread_for(db: AsyncSession, user_id: str, *, with_guide: bool = True) -> list[ChannelUnread]:
    """Непрочитанное во всех Звёздах человека: только каналы, где что-то есть."""
    rows = (await db.execute(
        select(Star, StarMember).join(StarMember, StarMember.star_id == Star.id).where(
            StarMember.user_id == user_id, *([] if with_guide else [Star.kind != "guide"]))
    )).all()
    reply = aliased(StarMessage)
    mine = or_(StarMessage.mention_all.is_(True), cast(StarMessage.mentions, JSONB).contains([user_id]),
               reply.sender_id == user_id)
    out: list[ChannelUnread] = []
    seen: set[str] = set()
    # Сообщения тех, кого я заблокировал в Спутниках / в Планетах-Комнатах, не считаем.
    muted_satellites = await blocks.blocked_ids(db, user_id, "satellites")
    muted_rooms = await blocks.blocked_ids(db, user_id, "rooms")
    for star, member in rows:
        # Общий Спутник виден в двух Звёздах — считаем его один раз.
        channel_ids = [c for c in await _visible_channels(db, star, member) if c not in seen]
        seen.update(channel_ids)
        if not channel_ids:
            continue
        since = func.coalesce(StarChannelRead.read_at, member.unread_since or member.joined_at)
        muted = false()
        if muted_satellites or muted_rooms:
            kinds = dict((await db.execute(
                select(StarChannel.id, StarChannel.kind).where(StarChannel.id.in_(channel_ids))
            )).all())
            room_ids = [c for c in channel_ids if kinds.get(c) == "planet"]
            satellite_ids = [c for c in channel_ids if kinds.get(c) != "planet"]
            # sender_id IS NOT NULL: иначе NULL в IN съел бы системные сообщения.
            muted = and_(StarMessage.sender_id.is_not(None), or_(
                and_(StarMessage.channel_id.in_(satellite_ids), StarMessage.sender_id.in_(muted_satellites)),
                and_(StarMessage.channel_id.in_(room_ids), StarMessage.sender_id.in_(muted_rooms)),
            ))
        counts = await db.execute(
            select(StarMessage.channel_id, func.count(), func.count(case((mine, 1))))
            .outerjoin(StarChannelRead, and_(StarChannelRead.channel_id == StarMessage.channel_id,
                                             StarChannelRead.user_id == user_id))
            .outerjoin(reply, reply.id == StarMessage.reply_to_id)
            .where(
                StarMessage.channel_id.in_(channel_ids),
                StarMessage.thread_id.is_(None),
                or_(StarMessage.sender_id.is_(None), StarMessage.sender_id != user_id),
                StarMessage.created_at > since,
                not_(muted),
            )
            .group_by(StarMessage.channel_id)
        )
        out += [ChannelUnread(star.id, channel_id, count, mentions) for channel_id, count, mentions in counts]
    return out


async def mark_read(db: AsyncSession, user_id: str, channel_id: str, at: datetime | None = None) -> datetime:
    """Прочитано до at (не позже «сейчас»); отметка только растёт. Возвращает итоговую отметку."""
    now = _now()
    at = min(at or now, now)
    if at.tzinfo is None:
        at = at.replace(tzinfo=timezone.utc)
    stmt = insert(StarChannelRead).values(user_id=user_id, channel_id=channel_id, read_at=at)
    stmt = stmt.on_conflict_do_update(
        index_elements=[StarChannelRead.user_id, StarChannelRead.channel_id],
        set_={"read_at": func.greatest(StarChannelRead.read_at, stmt.excluded.read_at)},
    ).returning(StarChannelRead.read_at)
    result = (await db.execute(stmt)).scalar_one()
    await db.commit()
    return result


async def thread_unread(db: AsyncSession, user_id: str, star_id: str, root_ids: list[str]) -> dict[str, int]:
    """root_id → сколько в ветке новых ответов не от меня (только ветки, где они есть)."""
    if not root_ids:
        return {}
    since = await db.scalar(select(StarMember.threads_since).where(
        StarMember.star_id == star_id, StarMember.user_id == user_id))
    if since is None:
        return {}
    rows = await db.execute(
        select(StarMessage.thread_id, func.count())
        .outerjoin(StarThreadRead, and_(StarThreadRead.root_id == StarMessage.thread_id,
                                        StarThreadRead.user_id == user_id))
        .where(
            StarMessage.thread_id.in_(root_ids),
            or_(StarMessage.sender_id.is_(None), StarMessage.sender_id != user_id),
            StarMessage.created_at > func.coalesce(StarThreadRead.read_at, since),
        )
        .group_by(StarMessage.thread_id)
    )
    return {root_id: count for root_id, count in rows}


async def mark_thread_read(db: AsyncSession, user_id: str, root_id: str) -> None:
    """Ветку прочитали до «сейчас»; отметка только растёт. Коммит — за вызывающим."""
    stmt = insert(StarThreadRead).values(user_id=user_id, root_id=root_id, read_at=_now())
    await db.execute(stmt.on_conflict_do_update(
        index_elements=[StarThreadRead.root_id, StarThreadRead.user_id],
        set_={"read_at": func.greatest(StarThreadRead.read_at, stmt.excluded.read_at)},
    ))
