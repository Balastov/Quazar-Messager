"""Обратная связь: бот Quazar_Admin_bot, чат поддержки и обращения (app.models.support).

- Обращение создаётся формой: в чат поддержки уходит карточка «TKT1:{…}» от имени человека,
  бот отвечает, что принял. Человек может и просто написать боту: сообщение попадёт в открытое
  обращение (или в то, на чью карточку он отвечает), а если открытых нет — станет новым вопросом.
- Команда отвечает из «Чёрной дыры» — сообщением бота. Смена статуса обновляет карточку и
  приходит сообщением бота.
- Чат поддержки не шифруется: обращения читает команда. Клиент предупреждает об этом.
"""

from __future__ import annotations

import json
import secrets
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import hash_password
from app.models.chat import Chat, ChatMember
from app.models.message import Message
from app.models.support import SupportMessage, SupportTicket
from app.models.user import User
from app.ws.hub import manager

if TYPE_CHECKING:
    from app.schemas.support import TicketImage

BOT_USERNAME = "Quazar_Admin_bot"
# Номер-заглушка: не проходит проверку телефона, поэтому войти под ботом нельзя.
BOT_PHONE = "bot:quazar-admin"
TICKET_PREFIX = "TKT1:"
IMAGE_PREFIX = "IMG1:"
ALBUM_PREFIX = "IMG2:"

KINDS = {"idea": "Предложение", "question": "Вопрос", "bug": "Ошибка"}
STATUSES = {
    "queued": "В очереди",
    "in_progress": "В работе",
    "done": "Готово",
    "rejected": "Отклонено",
    "obsolete": "Потеряло актуальность",
}
# Закрытые обращения: дописки к ним не попадают, исправить их нельзя.
CLOSED = ("done", "rejected", "obsolete")
# Новых обращений от человека за сутки; у суперпользователей ограничения нет.
TICKETS_PER_DAY = 20
# Когда осталось столько, бот предупреждает о лимите.
TICKETS_LEFT_WARNING = 3

def _now() -> datetime:
    return datetime.now(timezone.utc)


async def bot_user(db: AsyncSession) -> User:
    """Quazar_Admin_bot; создаётся при первом обращении (и при старте сервера)."""
    bot = (
        await db.execute(select(User).where(User.phone == BOT_PHONE, User.is_official.is_(True)))
    ).scalar_one_or_none()
    if bot:
        return bot
    bot = User(
        username=BOT_USERNAME,
        phone=BOT_PHONE,
        password_hash=hash_password(secrets.token_urlsafe(32)),
        phone_discoverable=False,
        is_official=True,
    )
    db.add(bot)
    await db.commit()
    return bot


async def support_chat(db: AsyncSession, user: User) -> Chat:
    """Чат человека с ботом — один на человека, создаётся при первом обращении."""
    bot = await bot_user(db)
    await db.execute(select(User.id).where(User.id == user.id).with_for_update())
    existing = (
        await db.execute(
            select(Chat)
            .join(ChatMember, ChatMember.chat_id == Chat.id)
            .where(Chat.type == "support", ChatMember.user_id == user.id)
        )
    ).scalar_one_or_none()
    if existing:
        return existing
    chat = Chat(type="support", name=BOT_USERNAME)
    db.add(chat)
    await db.flush()
    db.add(ChatMember(chat_id=chat.id, user_id=bot.id, role="owner"))
    db.add(ChatMember(chat_id=chat.id, user_id=user.id, role="member"))
    await db.commit()
    return chat


def card_payload(ticket: SupportTicket) -> str:
    """Карточка обращения в чате — открытый JSON: чат поддержки не шифруется."""
    return TICKET_PREFIX + json.dumps(
        {
            "id": ticket.id,
            "number": ticket.number,
            "kind": ticket.kind,
            "text": ticket.text,
            "images": ticket.images or [],
            "status": ticket.status,
        },
        ensure_ascii=False,
    )


def image_ref(payload: str) -> dict | None:
    """Картинка из сообщения «IMG1:{…}» — чтобы показать её в «Чёрной дыре»."""
    if not payload.startswith(IMAGE_PREFIX):
        return None
    try:
        raw = json.loads(payload[len(IMAGE_PREFIX):])
    except ValueError:
        return None
    return raw if isinstance(raw, dict) and isinstance(raw.get("id"), str) else None


def album_ref(payload: str) -> tuple[list[dict], str] | None:
    """Картинки и подпись сообщения: «IMG1:{…}» — одна без подписи, «IMG2:{images, text}» — альбом."""
    image = image_ref(payload)
    if image:
        return [image], ""
    if not payload.startswith(ALBUM_PREFIX):
        return None
    try:
        raw = json.loads(payload[len(ALBUM_PREFIX):])
    except ValueError:
        return None
    if not isinstance(raw, dict) or not isinstance(raw.get("images"), list):
        return None
    images = [i for i in raw["images"] if isinstance(i, dict) and isinstance(i.get("id"), str)]
    text = raw.get("text") if isinstance(raw.get("text"), str) else ""
    return (images, text) if images else None


async def superuser_ids(db: AsyncSession) -> list[str]:
    return list(
        (
            await db.execute(select(User.id).where(User.is_superuser.is_(True), User.blocked_at.is_(None)))
        ).scalars()
    )


async def notify_team(db: AsyncSession, ticket: SupportTicket) -> None:
    """Открытая «Чёрная дыра» обновляет список обращений."""
    await manager.broadcast_to_users(
        await superuser_ids(db),
        {"type": "support_ticket", "ticket_id": ticket.id, "status": ticket.status},
    )


async def bot_says(
    db: AsyncSession,
    ticket: SupportTicket,
    text: str,
    *,
    admin_id: str | None = None,
    reply: bool = False,
    attachment_ids: list[str] | None = None,
) -> Message:
    """Сообщение бота в чат поддержки. Цитирует карточку обращения, только если разговор
    перед этим шёл о другом обращении, — иначе каждая реплика повторяла бы одну и ту же цитату."""
    from app.api.messages import deliver

    chat = await db.get(Chat, ticket.chat_id)
    last_ticket = (
        await db.execute(
            select(SupportMessage.ticket_id)
            .join(Message, Message.id == SupportMessage.message_id)
            .where(Message.chat_id == ticket.chat_id)
            .order_by(Message.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    card = None
    if ticket.message_id and last_ticket != ticket.id:
        card = await db.get(Message, ticket.message_id)
    bot = await bot_user(db)
    message = await deliver(db, chat, bot.id, text, reply_to=card, attachment_ids=attachment_ids)
    db.add(SupportMessage(message_id=message.id, ticket_id=ticket.id, admin_id=admin_id, reply=reply))
    ticket.updated_at = _now()
    await db.commit()
    return message


async def tickets_left(db: AsyncSession, user: User) -> int | None:
    """Сколько обращений ещё можно создать за сутки; None — без ограничения.
    Заявки с экрана входа создаёт система, поэтому они не в счёт."""
    if user.is_superuser:
        return None
    recent = (
        await db.execute(
            select(func.count())
            .select_from(SupportTicket)
            .where(
                SupportTicket.user_id == user.id,
                SupportTicket.recovery_login.is_(None),
                SupportTicket.created_at > _now() - timedelta(days=1),
            )
        )
    ).scalar_one()
    return max(TICKETS_PER_DAY - recent, 0)


async def _accepted_text(db: AsyncSession, ticket: SupportTicket) -> str:
    text = (
        f"Спасибо! Обращение №{ticket.number} ({KINDS[ticket.kind].lower()}) принято. "
        "Ответим здесь же — а пока можно дописать подробности."
    )
    user = await db.get(User, ticket.user_id)
    if ticket.recovery_login is None and await tickets_left(db, user) == TICKETS_LEFT_WARNING:
        text += (
            f"\n\nДо лимита осталось {TICKETS_LEFT_WARNING} обращения: за сутки можно создать "
            f"не больше {TICKETS_PER_DAY}. Дополнять открытое обращение можно без ограничений."
        )
    return text


async def create_ticket(
    db: AsyncSession, user: User, kind: str, text: str, images: list[TicketImage], *, recovery_login: str | None = None
) -> SupportTicket:
    """Обращение из формы: карточка и ответ бота. Восстановление отправляет система."""
    from fastapi import HTTPException

    from app.api.messages import deliver
    from app.models.attachment import Attachment

    chat = await support_chat(db, user)
    attachments = []
    for ref in images:
        attachment = (
            await db.execute(
                select(Attachment).where(
                    Attachment.id == ref.id,
                    Attachment.chat_id == chat.id,
                    Attachment.uploader_id == user.id,
                    Attachment.message_id.is_(None),
                )
            )
        ).scalar_one_or_none()
        if not attachment:
            raise HTTPException(status_code=422, detail="Картинка не найдена — прикрепите её заново")
        attachments.append(attachment)

    ticket = SupportTicket(
        user_id=user.id,
        chat_id=chat.id,
        kind=kind,
        text=text,
        recovery_login=recovery_login,
        images=[ref.model_dump() for ref in images],
    )
    db.add(ticket)
    await db.flush()
    # Заявка с экрана входа — сообщение системы, а не подтверждённое письмо владельца.
    sender_id = (await bot_user(db)).id if recovery_login else user.id
    card = await deliver(db, chat, sender_id, card_payload(ticket), card=True)
    ticket.message_id = card.id
    for attachment in attachments:
        attachment.message_id = card.id
    db.add(SupportMessage(message_id=card.id, ticket_id=ticket.id))
    await db.commit()
    await bot_says(db, ticket, await _accepted_text(db, ticket))
    await notify_team(db, ticket)
    return ticket


async def on_user_message(db: AsyncSession, chat: Chat, message: Message, reply_to: Message | None) -> None:
    """Человек написал боту сам: дописка к обращению или новый вопрос."""
    ticket = None
    if reply_to:
        ticket = (
            await db.execute(
                select(SupportTicket)
                .join(SupportMessage, SupportMessage.ticket_id == SupportTicket.id)
                .where(SupportMessage.message_id == reply_to.id)
            )
        ).scalar_one_or_none()
    if not ticket:
        ticket = (
            await db.execute(
                select(SupportTicket)
                .where(SupportTicket.chat_id == chat.id, SupportTicket.status.not_in(CLOSED))
                .order_by(SupportTicket.updated_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
    if ticket:
        db.add(SupportMessage(message_id=message.id, ticket_id=ticket.id))
        ticket.updated_at = _now()
        await db.commit()
        await notify_team(db, ticket)
        return

    album = album_ref(message.payload)
    ticket = SupportTicket(
        user_id=message.sender_id,
        chat_id=chat.id,
        message_id=message.id,
        kind="question",
        text=album[1] if album else message.payload,
        images=album[0] if album else [],
    )
    db.add(ticket)
    await db.flush()
    db.add(SupportMessage(message_id=message.id, ticket_id=ticket.id))
    await db.commit()
    await bot_says(db, ticket, await _accepted_text(db, ticket))
    await notify_team(db, ticket)


async def set_status(db: AsyncSession, ticket: SupportTicket, status: str, admin: User) -> None:
    """Новый статус: карточка в чате обновляется, бот сообщает человеку."""
    if ticket.status == status:
        return
    ticket.status = status
    ticket.updated_at = _now()
    card = await db.get(Message, ticket.message_id) if ticket.message_id else None
    if card and card.payload.startswith(TICKET_PREFIX):
        card.payload = card_payload(ticket)
    await db.commit()
    if card and card.payload.startswith(TICKET_PREFIX):
        # Не правка текста — без пометки «изменено».
        await _broadcast_edit(db, card, edited=False)
    text = {
        "queued": f"Обращение №{ticket.number} снова в очереди.",
        "in_progress": f"Взяли обращение №{ticket.number} в работу.",
        "done": f"Обращение №{ticket.number} — готово. Спасибо, что помогаете сделать Квазар лучше!",
        "rejected": f"Обращение №{ticket.number} отклонено. Если что-то упустили — напишите здесь.",
        "obsolete": f"Обращение №{ticket.number} закрыто: потеряло актуальность.",
    }[status]
    await bot_says(db, ticket, text, admin_id=admin.id)
    await notify_team(db, ticket)


async def _broadcast_edit(db: AsyncSession, message: Message, *, edited: bool) -> None:
    from app.api.messages import _get_chat_member_ids

    await manager.broadcast_to_users(
        await _get_chat_member_ids(message.chat_id, db),
        {
            "type": "message_edited",
            "chat_id": message.chat_id,
            "message_id": message.id,
            "payload": message.payload,
            "edited_at": message.edited_at.isoformat() if edited and message.edited_at else None,
        },
    )


async def _remember(db: AsyncSession, message: Message) -> None:
    """Прежняя версия — в историю правок, как у обычного сообщения."""
    from app.core import revisions
    from app.models.message import MessageRevision

    await revisions.remember(
        db, MessageRevision, message.id, message.edited_at or message.created_at, payload=message.payload
    )


async def _unread_again(db: AsyncSession, message: Message) -> None:
    """Человек исправил сообщение — команда видит «новое», а у него снова одна галочка доставки."""
    bot = await bot_user(db)
    if message.status == "read":
        message.status = "delivered"
        await manager.send_to_user(
            message.sender_id,
            {"type": "message_status", "message_id": message.id, "status": "delivered", "updated_by": bot.id},
        )


async def edit_ticket(
    db: AsyncSession, user: User, ticket: SupportTicket, kind: str, text: str, images: list[TicketImage]
) -> SupportTicket:
    """Человек исправляет своё обращение из чата с ботом: тип, текст и картинки.

    Прежние картинки можно оставить или убрать, новые — уже загружены в чат поддержки. Карточка
    в чате обновляется с пометкой «изменено», прежняя версия — в истории правок."""
    from fastapi import HTTPException

    from app.models.attachment import Attachment

    if ticket.user_id != user.id or ticket.recovery_login is not None:
        raise HTTPException(status_code=403, detail="Исправить можно только своё обращение")
    if ticket.status in CLOSED:
        raise HTTPException(status_code=409, detail="Обращение закрыто — напишите боту, чтобы открыть новое")
    card = await db.get(Message, ticket.message_id) if ticket.message_id else None
    if not card or not card.payload.startswith(TICKET_PREFIX):
        raise HTTPException(status_code=422, detail="Это обращение — обычное сообщение: исправьте его в чате")

    kept = {i.get("id") for i in ticket.images or [] if isinstance(i, dict)}
    fresh = []
    for ref in images:
        if ref.id in kept:
            continue
        attachment = (
            await db.execute(
                select(Attachment).where(
                    Attachment.id == ref.id,
                    Attachment.chat_id == ticket.chat_id,
                    Attachment.uploader_id == user.id,
                    Attachment.message_id.is_(None),
                )
            )
        ).scalar_one_or_none()
        if not attachment:
            raise HTTPException(status_code=422, detail="Картинка не найдена — прикрепите её заново")
        fresh.append(attachment)

    images_out = [ref.model_dump() for ref in images]
    if ticket.kind == kind and ticket.text == text and ticket.images == images_out:
        return ticket
    await _remember(db, card)
    ticket.kind = kind
    ticket.text = text
    ticket.images = images_out
    ticket.updated_at = _now()
    for attachment in fresh:
        attachment.message_id = card.id
    card.payload = card_payload(ticket)
    card.edited_at = _now()
    await _unread_again(db, card)
    await db.commit()
    await _broadcast_edit(db, card, edited=True)
    await notify_team(db, ticket)
    return ticket


async def on_user_edit(db: AsyncSession, message: Message) -> None:
    """Человек исправил своё сообщение в чате с ботом. Если с него началось обращение — меняется
    и текст обращения; в любом случае команда видит правку как новое."""
    ticket = (
        await db.execute(
            select(SupportTicket)
            .join(SupportMessage, SupportMessage.ticket_id == SupportTicket.id)
            .where(SupportMessage.message_id == message.id)
        )
    ).scalar_one_or_none()
    if not ticket or message.sender_id != ticket.user_id:
        return
    if ticket.message_id == message.id:
        ticket.text = message.payload
    ticket.updated_at = _now()
    await _unread_again(db, message)
    await db.commit()
    await notify_team(db, ticket)


async def edit_reply(db: AsyncSession, ticket: SupportTicket, message_id: str, text: str, admin: User) -> None:
    """Исправить свой ответ из «Чёрной дыры». Сообщения о смене статуса и вложения не правятся."""
    from fastapi import HTTPException

    row = (
        await db.execute(
            select(Message, SupportMessage)
            .join(SupportMessage, SupportMessage.message_id == Message.id)
            .where(SupportMessage.ticket_id == ticket.id, Message.id == message_id)
        )
    ).one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Сообщение не найдено")
    message, link = row
    if not link.reply or link.admin_id != admin.id:
        raise HTTPException(status_code=403, detail="Исправить можно только свой ответ")
    from app.models.attachment import Attachment

    has_attachment = (
        await db.execute(select(Attachment.id).where(Attachment.message_id == message.id).limit(1))
    ).first()
    if has_attachment or album_ref(message.payload) or message.payload.startswith(("FILE1:", "VOC1:", TICKET_PREFIX)):
        raise HTTPException(status_code=422, detail="Вложение исправить нельзя")
    if message.payload == text:
        return
    await _remember(db, message)
    message.payload = text
    message.edited_at = _now()
    await db.commit()
    await _broadcast_edit(db, message, edited=True)
    await notify_team(db, ticket)


async def unread_count(db: AsyncSession) -> int:
    """Сообщения людей в обращениях, которые команда ещё не открывала, — число на «Чёрной дыре»."""
    return (
        await db.execute(
            select(func.count())
            .select_from(SupportMessage)
            .join(Message, Message.id == SupportMessage.message_id)
            .join(SupportTicket, SupportTicket.id == SupportMessage.ticket_id)
            .where(Message.sender_id == SupportTicket.user_id, Message.status != "read")
        )
    ).scalar_one()


async def queued_count(db: AsyncSession) -> int:
    return (
        await db.execute(select(func.count()).select_from(SupportTicket).where(SupportTicket.status == "queued"))
    ).scalar_one()


async def bot_notice(db: AsyncSession, user: User, text: str) -> Message:
    """Служебное сообщение бота в чат человека — не про обращение (например, код для входа).
    Команда его не видит: в «Чёрную дыру» попадают только сообщения обращений."""
    from app.api.messages import deliver

    chat = await support_chat(db, user)
    bot = await bot_user(db)
    return await deliver(db, chat, bot.id, text)


async def rewrite_bot_notice(db: AsyncSession, message_id: str, text: str) -> None:
    """Заменить текст служебного сообщения бота — без пометки «изменено»."""
    from app.api.messages import _get_chat_member_ids

    message = await db.get(Message, message_id)
    bot = await bot_user(db)
    if not message or message.sender_id != bot.id:
        return
    message.payload = text
    await db.commit()
    await manager.broadcast_to_users(
        await _get_chat_member_ids(message.chat_id, db),
        {"type": "message_edited", "chat_id": message.chat_id, "message_id": message.id,
         "payload": text, "edited_at": None},
    )
