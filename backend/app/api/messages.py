from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel
from sqlalchemy import delete, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import attachments as attachment_files
from app.core import inbox, revisions, support, notify
from app.core.blocks import block_state, direct_peer
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.reactions import REACTIONS
from app.models.attachment import Attachment
from app.models.chat import Chat, ChatMember
from app.models.message import HiddenMessage, Message, MessageReaction, MessageReadReceipt, MessageRevision
from app.models.user import User
from app.schemas.message import (
    MAX_MESSAGE_ATTACHMENTS,
    EditMessage,
    MessageOut,
    ReactionOut,
    ReplyOut,
    SendMessage,
    SetReaction,
    MessageReaderOut,
    MessageUnreadOut,
    MessageReadersOut,
)
from app.ws.hub import manager

router = APIRouter(prefix="/chats/{chat_id}/messages", tags=["messages"])

E2E_PREFIXES = ("ENC1:", "ENC2:")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def visible_to(user_id: str, now: datetime | None = None):
    """Сообщения, которые человек видит: не «удалены у меня» и ещё не исчезли."""
    hidden = select(HiddenMessage.message_id).where(HiddenMessage.user_id == user_id)
    return Message.id.not_in(hidden) & or_(
        Message.expires_at.is_(None), Message.expires_at > (now or _now())
    )


async def _get_chat_member_ids(chat_id: str, db: AsyncSession) -> list[str]:
    result = await db.execute(
        select(ChatMember.user_id).where(ChatMember.chat_id == chat_id)
    )
    return [row[0] for row in result.all()]


async def _assert_member(chat_id: str, user_id: str, db: AsyncSession) -> ChatMember:
    result = await db.execute(
        select(ChatMember).where(
            ChatMember.chat_id == chat_id,
            ChatMember.user_id == user_id,
        )
    )
    member = result.scalar_one_or_none()
    if not member:
        raise HTTPException(status_code=403, detail="Access denied")
    return member


async def _chat_message(chat_id: str, message_id: str, db: AsyncSession) -> Message:
    message = (
        await db.execute(
            select(Message).where(Message.id == message_id, Message.chat_id == chat_id)
        )
    ).scalar_one_or_none()
    if not message:
        raise HTTPException(status_code=404, detail="Сообщение не найдено")
    return message


def _reply_out(message: Message | None) -> ReplyOut | None:
    if message is None:
        return None
    return ReplyOut(id=message.id, sender_id=message.sender_id, payload=message.payload)


async def messages_out(db: AsyncSession, messages: list[Message], viewer_id: str | None = None) -> list[MessageOut]:
    """Сообщения вместе с цитатами ответов и реакциями — двумя запросами на всю страницу."""
    reply_ids = {m.reply_to_id for m in messages if m.reply_to_id}
    replies: dict[str, Message] = {}
    if reply_ids:
        rows = await db.execute(select(Message).where(Message.id.in_(reply_ids)))
        replies = {m.id: m for m in rows.scalars()}

    reactions: dict[str, list[ReactionOut]] = defaultdict(list)
    if messages:
        rows = await db.execute(
            select(MessageReaction)
            .where(MessageReaction.message_id.in_([m.id for m in messages]))
            .order_by(MessageReaction.created_at)
        )
        for r in rows.scalars():
            reactions[r.message_id].append(ReactionOut(user_id=r.user_id, payload=r.payload))

    read_ids: set[str] = set()
    if viewer_id and messages:
        read_ids = set((await db.execute(select(MessageReadReceipt.message_id).where(
            MessageReadReceipt.user_id == viewer_id, MessageReadReceipt.message_id.in_([m.id for m in messages])
        ))).scalars())
    return [
        MessageOut(
            id=m.id,
            chat_id=m.chat_id,
            sender_id=m.sender_id,
            payload=m.payload,
            status=m.status,
            created_at=m.created_at,
            edited_at=m.edited_at,
            expires_at=m.expires_at,
            reply_to=_reply_out(replies.get(m.reply_to_id)) if m.reply_to_id else None,
            reactions=reactions[m.id],
            read_by_me=m.id in read_ids,
        )
        for m in messages
    ]


def new_message_event(message: Message, reply_to: Message | None = None) -> dict:
    return {
        "type": "new_message",
        "message_id": message.id,
        "chat_id": message.chat_id,
        "sender_id": message.sender_id,
        "payload": message.payload,
        "status": message.status,
        "timestamp": message.created_at.isoformat(),
        "reply_to": r.model_dump() if (r := _reply_out(reply_to)) else None,
        "expires_at": message.expires_at.isoformat() if message.expires_at else None,
    }


async def deliver(
    db: AsyncSession,
    chat: Chat,
    sender_id: str,
    payload: str,
    *,
    reply_to: Message | None = None,
    attachment_id: str | None = None,
    attachment_ids: list[str] | None = None,
    card: bool = False,
    notification_mentions: list[str] | None = None,
    client_id: str | None = None,
) -> Message:
    """Создать сообщение и разослать его. Общая для отправки и отложенных сообщений.

    - «Избранное» принимает только зашифрованное (старый клиент не отправит туда открытый текст).
    - Я заблокировал собеседника — 403. Он заблокировал меня — сообщение сохраняется, но у него
      скрыто и ему не приходит: у меня остаётся одна галочка, как в WhatsApp.
    - В чате с исчезающими сообщениями проставляется expires_at.
    - Чат поддержки: только открытый текст (его читает команда), карточку обращения (card)
      создаёт сам сервер. Боту сообщение доставлено сразу.
    """
    if chat.type == "news":
        raise HTTPException(status_code=403, detail="В этом чате публикуются новости Quazar. Ответы не принимаются.")
    if chat.type == "saved" and not payload.startswith(E2E_PREFIXES):
        raise HTTPException(status_code=422, detail="В «Записной книжке» сообщения только зашифрованные")
    from_person = True
    if chat.type == "support":
        _check_support_payload(payload, card=card)
        from_person = not (await db.get(User, sender_id)).is_official

    hidden_for: str | None = None
    peer = await direct_peer(db, chat.id, sender_id)
    if peer:
        i_blocked, they_blocked = await block_state(db, sender_id, peer)
        if i_blocked:
            raise HTTPException(
                status_code=403, detail="Вы заблокировали пользователя — разблокируйте, чтобы писать"
            )
        if they_blocked:
            hidden_for = peer

    message = Message(
        chat_id=chat.id,
        sender_id=sender_id,
        payload=payload,
        reply_to_id=reply_to.id if reply_to else None,
        expires_at=_now() + timedelta(seconds=chat.ttl_seconds) if chat.ttl_seconds else None,
        status="delivered" if chat.type == "support" and from_person else "sent",
        client_id=client_id,
    )
    db.add(message)
    await db.flush()
    wanted = list(dict.fromkeys([*([attachment_id] if attachment_id else []), *(attachment_ids or [])]))
    if len(wanted) > MAX_MESSAGE_ATTACHMENTS:
        raise HTTPException(status_code=422, detail=f"В одном сообщении — не больше {MAX_MESSAGE_ATTACHMENTS} картинок")
    if wanted:
        attachments = (
            await db.execute(
                select(Attachment).where(
                    Attachment.id.in_(wanted),
                    Attachment.chat_id == chat.id,
                    Attachment.uploader_id == sender_id,
                    Attachment.message_id.is_(None),
                )
            )
        ).scalars().all()
        if len(attachments) != len(wanted):
            raise HTTPException(status_code=422, detail="Attachment not found")
        for attachment in attachments:
            attachment.message_id = message.id
    if hidden_for:
        db.add(HiddenMessage(user_id=hidden_for, message_id=message.id))
    mention_targets = set()
    if chat.type == "group":
        message.mention_user_ids = await notify.group_mention_ids(db, chat.id, payload, sender_id)
        mention_targets.update(message.mention_user_ids)
    elif peer and not hidden_for and peer in (notification_mentions or []):
        mention_targets.add(peer)
    activity = inbox.add(
        db, mention_targets, "mention", "Вас упомянули", "",
        {"chat_id": chat.id, "message_id": message.id},
    )
    await db.commit()
    await db.refresh(message)

    await inbox.publish(db, activity)
    await publish_message(db, chat, message, reply_to=reply_to, notification_mentions=notification_mentions, hidden_for=hidden_for)
    if chat.type == "support" and from_person and not card:
        await support.on_user_message(db, chat, message, reply_to)
    return message


async def publish_message(
    db: AsyncSession, chat: Chat, message: Message, *, reply_to: Message | None = None,
    notification_mentions: list[str] | None = None, hidden_for: str | None = None,
) -> None:
    """Publish an already committed message through the usual WebSocket/push filters."""
    recipients = [uid for uid in await _get_chat_member_ids(chat.id, db) if uid != hidden_for]
    if chat.type == "news":
        recipients = list((await db.execute(select(User.id).where(User.id.in_(recipients), User.blocked_at.is_(None)))).scalars())
    event = new_message_event(message, reply_to)
    if chat.type == "group":
        if message.mention_user_ids is None:
            message.mention_user_ids = await notify.group_mention_ids(db, chat.id, message.payload, message.sender_id)
            await db.commit()
        notification_mentions = message.mention_user_ids
    if notification_mentions is not None:
        event["notification_mentions"] = sorted(set(notification_mentions) & set(recipients))
    await manager.broadcast_to_users(user_ids=recipients, event=event)
    targets = await notify.chat_push_targets(db, chat, message, recipients, notification_mentions, reply_to)
    if targets:
        sender = await db.get(User, message.sender_id)
        notify.push_later(targets, {
            "type": "chat_message", "title": f"{sender.display_name if sender else 'Новое сообщение'}{(' · ' + chat.name) if chat.type == 'group' and chat.name else ''}",
            "body": "Новое сообщение", "chat_id": chat.id, "message_id": message.id,
            "tag": f"quazar-message-{message.id}",
            # Для уведомления, которое строит само приложение для Android (ответ прямо из шторки).
            "chat_type": chat.type, "chat_name": chat.name if chat.type == "group" else None,
            "sender_id": message.sender_id, "sender_name": sender.display_name if sender else None,
            "sent_at": message.created_at.isoformat() if message.created_at else None,
            "ttl": max(1, min(86400, int((message.expires_at - _now()).total_seconds()))) if message.expires_at else 86400,
        })


def _check_support_payload(payload: str, *, card: bool = False) -> None:
    if payload.startswith(E2E_PREFIXES):
        raise HTTPException(status_code=422, detail="В чате поддержки сообщения не шифруются")
    if payload.startswith(support.TICKET_PREFIX) and not card:
        raise HTTPException(status_code=422, detail="Обращение создаётся через «Обратную связь»")


async def purge(db: AsyncSession, chat_id: str, message_ids: list[str]) -> None:
    """Удалить сообщения у всех: строки, картинки и голосовые с диска, событие участникам."""
    if not message_ids:
        return
    attachment_ids = (
        await db.execute(select(Attachment.id).where(Attachment.message_id.in_(message_ids)))
    ).scalars().all()
    await db.execute(delete(Message).where(Message.id.in_(message_ids)))
    await db.commit()
    for attachment_id in attachment_ids:
        attachment_files.delete_file(attachment_id)
    member_ids = await _get_chat_member_ids(chat_id, db)
    for message_id in message_ids:
        await manager.broadcast_to_users(
            member_ids, {"type": "message_deleted", "chat_id": chat_id, "message_id": message_id}
        )


@router.get("", response_model=list[MessageOut])
async def get_messages(
    chat_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: int = Query(50, le=100),
    before_id: str | None = Query(None),
):
    await _assert_member(chat_id, current_user.id, db)

    query = select(Message).where(Message.chat_id == chat_id, visible_to(current_user.id))
    if before_id:
        # курсорная пагинация по id (uuid не сортируется по времени, используем created_at)
        result = await db.execute(select(Message.created_at).where(Message.id == before_id))
        cursor_ts = result.scalar_one_or_none()
        if cursor_ts:
            query = query.where(Message.created_at < cursor_ts)

    query = query.order_by(Message.created_at.desc()).limit(limit)
    result = await db.execute(query)
    messages = list(reversed(result.scalars().all()))
    return await messages_out(db, messages, current_user.id)


@router.post("", response_model=MessageOut, status_code=201)
async def send_message(
    chat_id: str,
    body: SendMessage,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    await _assert_member(chat_id, current_user.id, db)
    if body.client_id and (sent := await _sent_with_client_id(db, current_user.id, chat_id, body.client_id)):
        return (await messages_out(db, [sent], current_user.id))[0]

    reply_to = None
    if body.reply_to_id:
        reply_to = (
            await db.execute(
                select(Message).where(
                    Message.id == body.reply_to_id, Message.chat_id == chat_id
                )
            )
        ).scalar_one_or_none()
        if not reply_to:
            raise HTTPException(status_code=422, detail="Сообщение для ответа не найдено")

    chat = (await db.execute(select(Chat).where(Chat.id == chat_id))).scalar_one()
    try:
        message = await deliver(
            db,
            chat,
            current_user.id,
            body.payload,
            reply_to=reply_to,
            attachment_id=body.attachment_id,
            attachment_ids=body.attachment_ids,
            notification_mentions=body.notification_mentions,
            client_id=body.client_id,
        )
    except IntegrityError:
        # Тот же повтор пришёл дважды одновременно: второй получает уже созданное сообщение.
        await db.rollback()
        sent = body.client_id and await _sent_with_client_id(db, current_user.id, chat_id, body.client_id)
        if not sent:
            raise
        message = sent
    return (await messages_out(db, [message], current_user.id))[0]


async def _sent_with_client_id(db: AsyncSession, sender_id: str, chat_id: str, client_id: str) -> Message | None:
    """Сообщение, уже отправленное с этой меткой. Метка из другого чата — ошибка клиента, не повтор."""
    sent = (
        await db.execute(select(Message).where(Message.sender_id == sender_id, Message.client_id == client_id))
    ).scalar_one_or_none()
    if sent and sent.chat_id != chat_id:
        raise HTTPException(status_code=409, detail="Эта метка отправки уже использована в другом чате")
    return sent


@router.get("/media", response_model=list[MessageOut])
async def list_media(
    chat_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: int = Query(60, ge=1, le=100),
    before_id: str | None = Query(None),
):
    """Сообщения с вложениями (фото, голосовые) — для галереи в профиле, свежие первыми.

    Что внутри, сервер не знает (в личных чатах зашифровано) — клиент разбирает сам.
    """
    await _assert_member(chat_id, current_user.id, db)
    with_attachment = select(Attachment.message_id).where(
        Attachment.chat_id == chat_id, Attachment.message_id.is_not(None)
    )
    query = select(Message).where(
        Message.chat_id == chat_id, Message.id.in_(with_attachment), visible_to(current_user.id)
    )
    if before_id:
        cursor = (
            await db.execute(select(Message.created_at).where(Message.id == before_id))
        ).scalar_one_or_none()
        if cursor:
            query = query.where(Message.created_at < cursor)
    rows = await db.execute(query.order_by(Message.created_at.desc()).limit(limit))
    return await messages_out(db, list(rows.scalars().all()), current_user.id)


@router.patch("/{message_id}", response_model=MessageOut)
async def edit_message(
    chat_id: str,
    message_id: str,
    body: EditMessage,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Исправить свой текст. Новый payload клиент шифрует заново, как при отправке."""
    await _assert_member(chat_id, current_user.id, db)
    message = await _chat_message(chat_id, message_id, db)
    if message.sender_id != current_user.id:
        raise HTTPException(status_code=403, detail="Исправить можно только своё сообщение")
    if message.payload.startswith(support.TICKET_PREFIX):
        raise HTTPException(status_code=422, detail="Обращение исправляется кнопкой «Изменить» на его карточке")
    chat = await db.get(Chat, chat_id)
    if chat.type == "support":
        _check_support_payload(body.payload)
    has_attachment = (
        await db.execute(select(Attachment.id).where(Attachment.message_id == message.id).limit(1))
    ).first()
    if has_attachment:
        raise HTTPException(status_code=422, detail="Картинку исправить нельзя")

    if body.payload != message.payload:
        # Прежняя версия — в историю правок (в личных чатах это шифротекст, читают его только участники).
        await revisions.remember(
            db, MessageRevision, message.id, message.edited_at or message.created_at, payload=message.payload
        )
    message.payload = body.payload
    if chat.type == "group":
        message.mention_user_ids = await notify.group_mention_ids(db, chat.id, message.payload, message.sender_id)
    message.edited_at = datetime.now(timezone.utc)
    await db.commit()
    if chat.type == "support":
        # Правка обращения или дописки к нему — команда видит её как новое.
        await support.on_user_edit(db, message)

    await manager.broadcast_to_users(
        await _get_chat_member_ids(chat_id, db),
        {
            "type": "message_edited",
            "chat_id": chat_id,
            "message_id": message.id,
            "payload": message.payload,
            "edited_at": message.edited_at.isoformat(),
        },
    )
    return (await messages_out(db, [message], current_user.id))[0]


@router.get("/{message_id}/readers", response_model=MessageReadersOut)
async def message_readers(
    chat_id: str,
    message_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    response: Response,
):
    await _assert_member(chat_id, current_user.id, db)
    message = (await db.execute(select(Message).where(
        Message.chat_id == chat_id, Message.id == message_id, visible_to(current_user.id)
    ))).scalar_one_or_none()
    if not message:
        raise HTTPException(status_code=404, detail="Сообщение не найдено")
    # Видят все участники группы (с 2.21.0; раньше — только автор).
    if (await db.execute(select(Chat.type).where(Chat.id == chat_id))).scalar_one() != "group":
        raise HTTPException(status_code=400, detail="Список прочитавших доступен только в групповом чате")
    rows = (await db.execute(select(User, MessageReadReceipt.read_at).join(
        MessageReadReceipt, MessageReadReceipt.user_id == User.id
    ).where(MessageReadReceipt.message_id == message_id, User.id != message.sender_id).order_by(MessageReadReceipt.read_at, User.id))).all()
    read_ids = {user.id for user, _ in rows}
    waiting = (await db.execute(select(User).join(ChatMember, ChatMember.user_id == User.id).where(
        ChatMember.chat_id == chat_id, ChatMember.joined_at <= message.created_at,
        User.id != message.sender_id, User.id.not_in(read_ids) if read_ids else True,
    ).order_by(User.id))).scalars().all()
    response.headers["Cache-Control"] = "no-store"
    return MessageReadersOut(
        readers=[MessageReaderOut(id=user.id, username=user.username, display_name=user.display_name,
                                  avatar_url=user.avatar_url, read_at=read_at) for user, read_at in rows],
        unread=[MessageUnreadOut(id=user.id, username=user.username, display_name=user.display_name,
                                 avatar_url=user.avatar_url) for user in waiting],
    )


class RevisionOut(BaseModel):
    payload: str
    written_at: datetime


@router.get("/{message_id}/revisions", response_model=list[RevisionOut])
async def list_revisions(
    chat_id: str,
    message_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Прежние версии исправленного сообщения, старые первыми. Текущая — в самом сообщении."""
    await _assert_member(chat_id, current_user.id, db)
    visible = (
        await db.execute(
            select(Message.id).where(
                Message.id == message_id, Message.chat_id == chat_id, visible_to(current_user.id)
            )
        )
    ).first()
    if not visible:
        raise HTTPException(status_code=404, detail="Сообщение не найдено")
    rows = await db.execute(
        select(MessageRevision).where(MessageRevision.message_id == message_id).order_by(MessageRevision.written_at)
    )
    return [RevisionOut(payload=r.payload, written_at=r.written_at) for r in rows.scalars()]


@router.delete("/{message_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_message(
    chat_id: str,
    message_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Удалить у всех: своё — всегда, чужое — владелец и админы группы."""
    me = await _assert_member(chat_id, current_user.id, db)
    message = await _chat_message(chat_id, message_id, db)
    if message.sender_id != current_user.id:
        chat_type = (await db.execute(select(Chat.type).where(Chat.id == chat_id))).scalar_one()
        if chat_type != "group" or me.role not in ("owner", "admin"):
            raise HTTPException(status_code=403, detail="Удалить у всех можно только своё сообщение")

    # Картинка уходит вместе с сообщением — и с диска сразу, а не при уборке.
    await purge(db, chat_id, [message.id])


@router.post("/{message_id}/hide", status_code=status.HTTP_204_NO_CONTENT)
async def hide_message(
    chat_id: str,
    message_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Удалить у меня: у собеседников сообщение остаётся."""
    await _assert_member(chat_id, current_user.id, db)
    await _chat_message(chat_id, message_id, db)
    await db.execute(
        insert(HiddenMessage)
        .values(user_id=current_user.id, message_id=message_id)
        .on_conflict_do_nothing()
    )
    await db.commit()
    # Только своим устройствам: на остальных у этого человека оно тоже пропадает.
    await manager.send_to_user(
        current_user.id,
        {"type": "message_deleted", "chat_id": chat_id, "message_id": message_id},
    )


@router.put("/{message_id}/reaction", status_code=status.HTTP_204_NO_CONTENT)
async def set_reaction(
    chat_id: str,
    message_id: str,
    body: SetReaction,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Поставить или сменить свою реакцию. В личных чатах payload — зашифрованный эмодзи."""
    await _assert_member(chat_id, current_user.id, db)
    await _chat_message(chat_id, message_id, db)
    chat_type = (await db.execute(select(Chat.type).where(Chat.id == chat_id))).scalar_one()
    if chat_type == "group" and body.payload not in REACTIONS:
        raise HTTPException(status_code=422, detail="Такой реакции нет")
    peer = await direct_peer(db, chat_id, current_user.id)
    if peer and any(await block_state(db, current_user.id, peer)):
        # Заблокировавшему реакции не доходят; заблокировавший сам ставить не может.
        raise HTTPException(status_code=403, detail="Пользователь заблокирован")

    now = datetime.now(timezone.utc)
    await db.execute(
        insert(MessageReaction)
        .values(message_id=message_id, user_id=current_user.id, payload=body.payload, created_at=now)
        .on_conflict_do_update(
            index_elements=[MessageReaction.message_id, MessageReaction.user_id],
            set_={"payload": body.payload, "created_at": now},
        )
    )
    await db.commit()
    await _broadcast_reaction(db, chat_id, message_id, current_user.id, body.payload)


@router.delete("/{message_id}/reaction", status_code=status.HTTP_204_NO_CONTENT)
async def remove_reaction(
    chat_id: str,
    message_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    await _assert_member(chat_id, current_user.id, db)
    await _chat_message(chat_id, message_id, db)
    await db.execute(
        delete(MessageReaction).where(
            MessageReaction.message_id == message_id,
            MessageReaction.user_id == current_user.id,
        )
    )
    await db.commit()
    await _broadcast_reaction(db, chat_id, message_id, current_user.id, None)


async def _broadcast_reaction(
    db: AsyncSession, chat_id: str, message_id: str, user_id: str, payload: str | None
) -> None:
    await manager.broadcast_to_users(
        await _get_chat_member_ids(chat_id, db),
        {
            "type": "message_reaction",
            "chat_id": chat_id,
            "message_id": message_id,
            "user_id": user_id,
            "payload": payload,
        },
    )
