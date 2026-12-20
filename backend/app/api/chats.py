from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.messages import _assert_member, messages_out, visible_to
from app.core.database import get_db
from app.core import notify, premium
from app.core.deps import get_current_user
from app.models.attachment import Attachment
from app.models.call import Call
from app.models.chat import Chat, ChatMember
from app.models.message import Message
from app.models.user import User
from app.schemas.chat import (
    ChatOut,
    CreateDirectChat,
    CreateGroupChat,
    SetChatBackground,
    SetChatTtl,
)
from app.ws.hub import manager

router = APIRouter(prefix="/chats", tags=["chats"])


async def _attach_last_activity(chats: list[Chat], db: AsyncSession) -> None:
    """Последняя активность чата: последнее сообщение, последний звонок или создание."""
    chat_ids = [c.id for c in chats]
    if not chat_ids:
        return
    last_message = dict(
        (
            await db.execute(
                select(Message.chat_id, func.max(Message.created_at))
                .where(Message.chat_id.in_(chat_ids))
                .group_by(Message.chat_id)
            )
        ).all()
    )
    last_call = dict(
        (
            await db.execute(
                select(Call.chat_id, func.max(Call.started_at))
                .where(Call.chat_id.in_(chat_ids))
                .group_by(Call.chat_id)
            )
        ).all()
    )
    for chat in chats:
        candidates = [chat.created_at, last_message.get(chat.id), last_call.get(chat.id)]
        chat.last_activity_at = max(ts for ts in candidates if ts is not None)


async def _attach_previews(chats: list[Chat], user_id: str, db: AsyncSession) -> None:
    """Для списка чатов: последнее видимое мне сообщение и сколько я ещё не прочитал."""
    chat_ids = [c.id for c in chats]
    if not chat_ids:
        return
    ranked = (
        select(
            Message.id,
            func.row_number()
            .over(partition_by=Message.chat_id, order_by=Message.created_at.desc())
            .label("rn"),
        )
        .where(Message.chat_id.in_(chat_ids), visible_to(user_id))
        .subquery()
    )
    last = list(
        (
            await db.execute(
                select(Message).join(ranked, ranked.c.id == Message.id).where(ranked.c.rn == 1)
            )
        ).scalars()
    )
    last_by_chat = {m.chat_id: out for m, out in zip(last, await messages_out(db, last, user_id))}

    # Личные чаты: у сообщения один получатель — его статус и есть «прочитано».
    direct_ids = [c.id for c in chats if c.type != "group"]
    unread = dict(
        (
            await db.execute(
                select(Message.chat_id, func.count())
                .where(
                    Message.chat_id.in_(direct_ids),
                    Message.sender_id != user_id,
                    Message.status != "read",
                    visible_to(user_id),
                )
                .group_by(Message.chat_id)
            )
        ).all()
    ) if direct_ids else {}
    # Группы: статус общий на всех, поэтому считаем от моей отметки «прочитано до».
    group_ids = [c.id for c in chats if c.type == "group"]
    mentions = {}
    if group_ids:
        unread.update(
            (
                await db.execute(
                    select(Message.chat_id, func.count())
                    .join(
                        ChatMember,
                        and_(ChatMember.chat_id == Message.chat_id, ChatMember.user_id == user_id),
                    )
                    .where(
                        Message.chat_id.in_(group_ids),
                        Message.sender_id != user_id,
                        Message.created_at > func.coalesce(ChatMember.last_read_at, ChatMember.joined_at),
                        visible_to(user_id),
                    )
                    .group_by(Message.chat_id)
                )
            ).all()
        )
        conditions = (
            Message.chat_id.in_(group_ids), Message.sender_id != user_id,
            Message.created_at > func.coalesce(ChatMember.last_read_at, ChatMember.joined_at), visible_to(user_id),
        )
        mentions = dict((await db.execute(select(Message.chat_id, func.count()).join(ChatMember,
            and_(ChatMember.chat_id == Message.chat_id, ChatMember.user_id == user_id))
            .where(*conditions, Message.mention_user_ids.contains([user_id])).group_by(Message.chat_id))).all())
        # Historical messages have no saved targets. Parse only this user's unread bodies.
        username = (await db.execute(select(User.username).where(User.id == user_id))).scalar_one()
        legacy = (await db.execute(select(Message.chat_id, Message.payload).join(ChatMember,
            and_(ChatMember.chat_id == Message.chat_id, ChatMember.user_id == user_id))
            .where(*conditions, Message.mention_user_ids.is_(None)))).all()
        for chat_id, payload in legacy:
            found = notify.find_mentions(notify.chat_mention_text(payload), {username.lower(): user_id})
            if user_id in found.ids or found.everyone or found.here: mentions[chat_id] = mentions.get(chat_id, 0) + 1
    for chat in chats:
        chat.last_message = last_by_chat.get(chat.id)
        chat.unread_count = unread.get(chat.id, 0)
        chat.unread_mentions = mentions.get(chat.id, 0)


async def _load_chat(chat_id: str, db: AsyncSession) -> Chat:
    result = await db.execute(
        select(Chat)
        .where(Chat.id == chat_id)
        .options(selectinload(Chat.members).selectinload(ChatMember.user))
    )
    chat = result.scalar_one_or_none()
    if not chat:
        raise HTTPException(status_code=404, detail="Chat not found")
    await _attach_last_activity([chat], db)
    return chat


@router.get("", response_model=list[ChatOut])
async def list_chats(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    result = await db.execute(
        select(Chat)
        .join(ChatMember)
        .where(ChatMember.user_id == current_user.id)
        .options(selectinload(Chat.members).selectinload(ChatMember.user))
    )
    chats = list(result.scalars().unique().all())
    await _attach_last_activity(chats, db)
    await _attach_previews(chats, current_user.id, db)
    # Свежие сверху.
    chats.sort(key=lambda c: c.last_activity_at, reverse=True)
    return chats


@router.post("/direct", response_model=ChatOut, status_code=status.HTTP_201_CREATED)
async def create_direct_chat(
    body: CreateDirectChat,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    if body.user_id == current_user.id:
        raise HTTPException(status_code=400, detail="Cannot create chat with yourself")

    # Проверяем, существует ли уже direct-чат между этими двумя
    existing = await db.execute(
        select(Chat)
        .join(ChatMember, ChatMember.chat_id == Chat.id)
        .where(
            Chat.type == "direct",
            ChatMember.user_id == current_user.id,
        )
        .options(selectinload(Chat.members))
    )
    for chat in existing.scalars().unique():
        member_ids = {m.user_id for m in chat.members}
        if body.user_id in member_ids:
            return await _load_chat(chat.id, db)

    # Проверяем, что собеседник существует
    result = await db.execute(select(User).where(User.id == body.user_id))
    peer = result.scalar_one_or_none()
    if not peer:
        raise HTTPException(status_code=404, detail="User not found")
    if peer.is_official:
        raise HTTPException(status_code=422, detail="Команде Квазара пишут через «Обратную связь»")

    chat = Chat(type="direct")
    db.add(chat)
    await db.flush()

    db.add(ChatMember(chat_id=chat.id, user_id=current_user.id, role="owner"))
    db.add(ChatMember(chat_id=chat.id, user_id=body.user_id, role="member"))
    await db.commit()

    return await _load_chat(chat.id, db)


@router.post("/saved", response_model=ChatOut)
async def open_saved_chat(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """«Избранное» — чат с самим собой. Один на человека: создаётся при первом открытии."""
    existing = (
        await db.execute(
            select(Chat.id)
            .join(ChatMember, ChatMember.chat_id == Chat.id)
            .where(Chat.type == "saved", ChatMember.user_id == current_user.id)
        )
    ).scalar_one_or_none()
    if existing:
        return await _load_chat(existing, db)
    chat = Chat(type="saved")
    db.add(chat)
    await db.flush()
    db.add(ChatMember(chat_id=chat.id, user_id=current_user.id, role="owner"))
    await db.commit()
    return await _load_chat(chat.id, db)


@router.post("/group", response_model=ChatOut, status_code=status.HTTP_201_CREATED)
async def create_group_chat(
    body: CreateGroupChat,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    chat = Chat(type="group", name=body.name)
    db.add(chat)
    await db.flush()

    member_ids = list({current_user.id, *body.member_ids})
    for uid in member_ids:
        role = "owner" if uid == current_user.id else "member"
        db.add(ChatMember(chat_id=chat.id, user_id=uid, role=role))

    await db.commit()
    return await _load_chat(chat.id, db)


@router.get("/{chat_id}", response_model=ChatOut)
async def get_chat(
    chat_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    chat = await _load_chat(chat_id, db)
    member_ids = {m.user_id for m in chat.members}
    if current_user.id not in member_ids:
        raise HTTPException(status_code=403, detail="Access denied")
    return chat


async def _member_chat(chat_id: str, user: User, db: AsyncSession) -> Chat:
    chat = (await db.execute(select(Chat).where(Chat.id == chat_id))).scalar_one_or_none()
    if not chat:
        raise HTTPException(status_code=404, detail="Chat not found")
    is_member = (
        await db.execute(
            select(ChatMember).where(ChatMember.chat_id == chat_id, ChatMember.user_id == user.id)
        )
    ).scalar_one_or_none()
    if not is_member:
        raise HTTPException(status_code=403, detail="Access denied")
    return chat


async def _background_changed(chat: Chat, user: User, db: AsyncSession) -> None:
    """Фон чата общий: меняется сразу у всех участников."""
    member_ids = (
        await db.execute(select(ChatMember.user_id).where(ChatMember.chat_id == chat.id))
    ).scalars().all()
    await manager.broadcast_to_users(
        list(member_ids),
        {
            "type": "chat_background",
            "chat_id": chat.id,
            "background": chat.background,
            "changed_by": user.id,
        },
    )


@router.put("/{chat_id}/background", status_code=status.HTTP_204_NO_CONTENT)
async def set_chat_background(
    chat_id: str,
    body: SetChatBackground,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Общий фон чата — ставит любой участник с Quazar Premium (убрать может любой). Картинку клиент
    заранее загружает в /chats/{chat_id}/attachments (зашифрованной), ключ к ней — в payload.
    Когда Premium поставившего закончится, фон уберётся в конце месяца (premium.sweep_backgrounds)."""
    chat = await _member_chat(chat_id, current_user, db)
    if not premium.active(current_user):
        raise HTTPException(status_code=403, detail="Свой фон чата — с Quazar Premium")
    attachment = (
        await db.execute(
            select(Attachment).where(
                Attachment.id == body.attachment_id,
                Attachment.chat_id == chat_id,
                Attachment.uploader_id == current_user.id,
                Attachment.message_id.is_(None),
            )
        )
    ).scalar_one_or_none()
    if not attachment:
        raise HTTPException(status_code=422, detail="Attachment not found")
    chat.background = body.payload
    chat.background_attachment_id = attachment.id
    await db.commit()
    await _background_changed(chat, current_user, db)


@router.delete("/{chat_id}/background", status_code=status.HTTP_204_NO_CONTENT)
async def remove_chat_background(
    chat_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    chat = await _member_chat(chat_id, current_user, db)
    chat.background = None
    chat.background_attachment_id = None
    await db.commit()
    await _background_changed(chat, current_user, db)


@router.put("/{chat_id}/ttl", status_code=status.HTTP_204_NO_CONTENT)
async def set_chat_ttl(
    chat_id: str,
    body: SetChatTtl,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Исчезающие сообщения. В личном чате включает любой из двоих, в группе — владелец и админы.
    Действует на сообщения, отправленные после включения."""
    chat = await _member_chat(chat_id, current_user, db)
    if chat.type in ("support", "news"):
        raise HTTPException(status_code=422, detail="В служебных чатах сообщения не исчезают")
    if chat.type == "group":
        role = (
            await db.execute(
                select(ChatMember.role).where(
                    ChatMember.chat_id == chat_id, ChatMember.user_id == current_user.id
                )
            )
        ).scalar_one()
        if role not in ("owner", "admin"):
            raise HTTPException(status_code=403, detail="Менять могут владелец и админы группы")
    chat.ttl_seconds = body.ttl_seconds
    await db.commit()
    member_ids = (
        await db.execute(select(ChatMember.user_id).where(ChatMember.chat_id == chat_id))
    ).scalars().all()
    await manager.broadcast_to_users(
        list(member_ids),
        {
            "type": "chat_ttl",
            "chat_id": chat_id,
            "ttl_seconds": chat.ttl_seconds,
            "changed_by": current_user.id,
        },
    )


class MarkRead(BaseModel):
    # Прочитано до этого сообщения включительно; нет — всё, что есть сейчас.
    up_to_message_id: str | None = Field(default=None, max_length=36)


@router.post("/{chat_id}/read", status_code=status.HTTP_204_NO_CONTENT)
async def mark_chat_read(
    chat_id: str,
    body: MarkRead,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """«Прочитано» без открытого чата — из уведомления на телефоне. То же, что прочитать чат в
    приложении (WebSocket «status: read»): отметки у отправителей, счётчик непрочитанного."""
    from app.ws.router import _handle_status  # ws.router сам импортирует api.messages

    member = await _assert_member(chat_id, current_user.id, db)
    chat = await db.get(Chat, chat_id)
    query = select(Message.id).where(
        Message.chat_id == chat_id,
        Message.sender_id.is_not(None),
        Message.sender_id != current_user.id,
        visible_to(current_user.id),
    )
    if body.up_to_message_id:
        cutoff = (await db.execute(select(Message.created_at).where(
            Message.id == body.up_to_message_id, Message.chat_id == chat_id))).scalar_one_or_none()
        if cutoff is None:
            raise HTTPException(status_code=404, detail="Сообщение не найдено")
        query = query.where(Message.created_at <= cutoff)
    if chat.type == "group":
        if member.last_read_at is not None:
            query = query.where(Message.created_at > member.last_read_at)
    else:
        query = query.where(Message.status != "read")
    ids = list((await db.execute(query.order_by(Message.created_at.desc()).limit(512))).scalars())
    if ids:
        await _handle_status({"status": "read", "message_ids": ids}, current_user.id)
