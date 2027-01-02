"""Удаление своего аккаунта — сразу и насовсем.

Переписка: у собеседников и в Звёздах сообщения остаются, но без имени («Удалённый аккаунт»), «Избранное» и
обращения в поддержку стираются. Свои Звёзды: где есть другие участники, хозяином становится старший из них,
остальные удаляются вместе со всем содержимым. Остальное чистят внешние ключи на users.
"""
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import case, delete, exists, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.api.passkeys import session_is_fresh
from app.api.stars import _broadcast, _member_out, _star_updated
from app.core import auth_log, doors, floors, star_assets, voice
from app.core.account_proof import AccountProof, require_account_proof
from app.core.avatars import delete_avatar_files, delete_star_avatar_files
from app.core.backgrounds import delete_background
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.chat import Chat, ChatMember
from app.models.star import Star, StarChannel, StarMember
from app.models.user import User
from app.ws.hub import manager

router = APIRouter(prefix="/users/me/deletion", tags=["users"])

Me = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]


class OwnedStar(BaseModel):
    id: str
    name: str
    # Кто станет владельцем; null — других участников нет, и Звезда удалится.
    heir: str | None


class DeletionPlan(BaseModel):
    stars: list[OwnedStar]


def _allowed(user: User) -> None:
    if user.is_official:
        raise HTTPException(status_code=403, detail="Служебный аккаунт удалить нельзя")
    if user.is_superuser:
        raise HTTPException(status_code=403, detail="Сначала снимите с этого аккаунта права суперпользователя в «Чёрной дыре»")


async def _heir(db: AsyncSession, star: Star) -> StarMember | None:
    """Старший по роли, среди равных — кто дольше в Звезде. Заблокированным не передаём."""
    rank = case({"admin": 0, "moderator": 1}, value=StarMember.role, else_=2)
    return (await db.execute(
        select(StarMember).join(User, User.id == StarMember.user_id)
        .where(StarMember.star_id == star.id, StarMember.user_id != star.owner_id, User.blocked_at.is_(None))
        .order_by(rank, StarMember.joined_at, StarMember.user_id).limit(1)
    )).scalar_one_or_none()


@router.get("", response_model=DeletionPlan)
async def deletion_plan(me: Me, db: Db):
    """Что будет со своими Звёздами: показываем до подтверждения."""
    _allowed(me)
    stars = (await db.execute(select(Star).where(Star.owner_id == me.id).order_by(Star.created_at))).scalars().all()
    out = []
    for star in stars:
        heir = await _heir(db, star)
        out.append(OwnedStar(id=star.id, name=star.name, heir=(await db.get(User, heir.user_id)).display_name if heir else None))
    return DeletionPlan(stars=out)


@router.post("", status_code=204)
async def delete_account(body: AccountProof, request: Request, me: Me, db: Db):
    _allowed(me)
    # Без подтверждённого номера звонить не с чего: тогда хватает входа не старше 15 минут.
    if me.phone_verified_at or not await session_is_fresh(db, request):
        await require_account_proof(db, me, body)
    user_id, name, background = me.id, me.username, me.background_url

    owned = (await db.execute(select(Star).where(Star.owner_id == user_id).with_for_update())).scalars().all()
    passed: list[tuple[Star, StarMember]] = []
    gone: list[tuple[str, str | None, list[str]]] = []
    for star in owned:
        heir = await _heir(db, star)
        if heir:
            star.owner_id, heir.role = heir.user_id, "owner"
            passed.append((star, heir))
        else:
            planets = (await db.execute(select(StarChannel.id).where(
                StarChannel.star_id == star.id, StarChannel.kind == "planet"))).scalars().all()
            gone.append((star.id, star.background_url, list(planets)))
    await db.flush()
    await db.execute(delete(Star).where(Star.id.in_([star_id for star_id, *_ in gone])))

    star_ids = (await db.execute(select(StarMember.star_id).where(StarMember.user_id == user_id))).scalars().all()
    for star_id in star_ids:
        await floors.forget_member(db, star_id, user_id)

    await _leave_chats(db, user_id)
    # Не через ORM: он попытался бы обнулить ссылки сам, вместо внешних ключей.
    await db.execute(delete(User).where(User.id == user_id))
    await db.commit()

    delete_avatar_files(user_id)
    delete_background(background)
    for star_id, star_background, planets in gone:
        delete_star_avatar_files(star_id)
        delete_background(star_background)
        star_assets.delete_star(star_id)
        for channel_id in planets:
            await voice.close_planet(star_id, channel_id)
    await auth_log.record(db, "revoked", user_id=user_id, reason="deleted", detail=f"Аккаунт @{name} удалён владельцем")
    await manager.close_user(user_id, 4001)
    for star_id in star_ids:
        await _broadcast(db, star_id, {"type": "star_member_removed", "user_id": user_id, "reason": "left"})
        await doors.forget_user(star_id, user_id)
        await voice.evict_user(star_id, user_id)
    for star, heir in passed:
        await _broadcast(db, star.id, {"type": "star_member_upsert", "member": (await _member_out(db, heir)).model_dump(mode="json")})
        await _broadcast(db, star.id, _star_updated(star))


async def _leave_chats(db: AsyncSession, user_id: str) -> None:
    """Чаты, где больше никого не останется, стираем целиком; группе без хозяина даём нового."""
    mine, other = aliased(ChatMember), aliased(ChatMember)
    in_chat = exists().where(mine.chat_id == Chat.id, mine.user_id == user_id)
    somebody = exists().where(other.chat_id == Chat.id, other.user_id != user_id)
    alone = (await db.execute(select(Chat.id).where(in_chat, (Chat.type.in_(["saved", "support"])) | ~somebody))).scalars().all()
    await db.execute(delete(Chat).where(Chat.id.in_(alone)))
    owned = (await db.execute(select(ChatMember.chat_id).join(Chat, Chat.id == ChatMember.chat_id).where(
        ChatMember.user_id == user_id, ChatMember.role == "owner", Chat.type == "group"))).scalars().all()
    for chat_id in owned:
        rank = case((ChatMember.role == "admin", 0), else_=1)
        heir = (await db.execute(select(ChatMember).where(ChatMember.chat_id == chat_id, ChatMember.user_id != user_id)
                                 .order_by(rank, ChatMember.joined_at, ChatMember.user_id).limit(1))).scalar_one()
        heir.role = "owner"
