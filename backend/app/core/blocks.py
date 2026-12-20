"""Блокировки: кто кого заблокировал и в чём (звонки, личка, Спутники, Планеты/Комнаты)."""

from collections.abc import Iterable
from typing import Literal

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.chat import Chat, ChatMember
from app.models.moderation import UserBlock

Scope = Literal["calls", "dm", "satellites", "rooms"]


def _scope_column(scope: Scope):
    return getattr(UserBlock, scope)


def channel_scope(kind: str) -> Scope:
    """Лента Спутника — satellites; чат Планеты/Комнаты — rooms."""
    return "rooms" if kind == "planet" else "satellites"


async def blocked_ids(db: AsyncSession, user_id: str, scope: Scope | None = None) -> set[str]:
    """Кого заблокировал user_id (в этой части или хоть в чём-то)."""
    query = select(UserBlock.blocked_id).where(UserBlock.blocker_id == user_id)
    if scope:
        query = query.where(_scope_column(scope).is_(True))
    return set((await db.execute(query)).scalars().all())


async def blockers_of(
    db: AsyncSession, user_id: str | None, scope: Scope, among: Iterable[str] | None = None
) -> set[str]:
    """Кто заблокировал user_id в этой части (среди among, если задано)."""
    if not user_id:
        return set()
    query = select(UserBlock.blocker_id).where(UserBlock.blocked_id == user_id, _scope_column(scope).is_(True))
    if among is not None:
        among = list(among)
        if not among:
            return set()
        query = query.where(UserBlock.blocker_id.in_(among))
    return set((await db.execute(query)).scalars().all())


async def block_state(db: AsyncSession, me: str, other: str, scope: Scope = "dm") -> tuple[bool, bool]:
    """(я заблокировал его, он заблокировал меня) — в этой части."""
    rows = await db.execute(
        select(UserBlock.blocker_id).where(
            or_(
                (UserBlock.blocker_id == me) & (UserBlock.blocked_id == other),
                (UserBlock.blocker_id == other) & (UserBlock.blocked_id == me),
            ),
            _scope_column(scope).is_(True),
        )
    )
    blockers = set(rows.scalars().all())
    return me in blockers, other in blockers


async def direct_peer(db: AsyncSession, chat_id: str, me: str) -> str | None:
    """Собеседник в личном чате; в группе и «Избранном» — None."""
    chat_type = (await db.execute(select(Chat.type).where(Chat.id == chat_id))).scalar_one_or_none()
    if chat_type != "direct":
        return None
    rows = await db.execute(
        select(ChatMember.user_id).where(ChatMember.chat_id == chat_id, ChatMember.user_id != me)
    )
    return rows.scalars().first()
