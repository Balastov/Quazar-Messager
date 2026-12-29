"""Обратная связь: обращения людей (предложения, вопросы, ошибки) и их разбор в «Чёрной дыре».

Сама переписка — в чате поддержки (app.core.support); здесь — создание обращения из формы
и раздел «Обращения» для владельцев ресурса.
"""

import asyncio
import uuid
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin import AdminUserOut, _user_out
from app.api.chats import _load_chat
from app.api.attachments import AttachmentOut
from app.core import attachments, premium, support, ticket_export
from app.core.database import get_db
from app.core.deps import get_current_user, get_superuser
from app.models.attachment import Attachment
from app.models.message import Message
from app.models.support import SupportMessage, SupportTicket
from app.models.user import User
from app.schemas.chat import ChatOut
from app.schemas.support import (
    CreateTicket,
    EditTicket,
    EditTicketReply,
    TicketKind,
    TicketOut,
    TicketReply,
    TicketStatusBody,
)
from app.ws.hub import manager

router = APIRouter(prefix="/support", tags=["support"])
admin_router = APIRouter(prefix="/admin/tickets", tags=["admin"], include_in_schema=False)

CurrentUser = Annotated[User, Depends(get_current_user)]
Super = Annotated[User, Depends(get_superuser)]
Db = Annotated[AsyncSession, Depends(get_db)]


@router.post("/chat", response_model=ChatOut)
async def open_support_chat(current_user: CurrentUser, db: Db):
    """Чат с Quazar_Admin_bot — нужен форме до отправки, чтобы загрузить в него картинки."""
    chat = await support.support_chat(db, current_user)
    return await _load_chat(chat.id, db)


@router.post("/tickets", response_model=TicketOut, status_code=status.HTTP_201_CREATED)
async def create_ticket(body: CreateTicket, current_user: CurrentUser, db: Db):
    left = await support.tickets_left(db, current_user)
    if left is not None and left <= 0:
        raise HTTPException(status_code=429, detail="Слишком много обращений — попробуйте завтра")
    return await support.create_ticket(db, current_user, body.kind, body.text, body.images)


@router.put("/tickets/{ticket_id}", response_model=TicketOut)
async def edit_ticket(ticket_id: str, body: EditTicket, current_user: CurrentUser, db: Db):
    """Человек исправляет своё обращение (кнопка «Изменить» на карточке в чате с ботом)."""
    ticket = await db.get(SupportTicket, ticket_id)
    if not ticket or ticket.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Обращение не найдено")
    return await support.edit_ticket(db, current_user, ticket, body.kind, body.text, body.images)


# --- «Чёрная дыра» ---------------------------------------------------------------------


class AdminTicketOut(TicketOut):
    author: AdminUserOut | None
    # Сообщения человека, которых команда ещё не видела (не открывала обращение).
    unread: int = 0
    recovery_login: str | None = None
    password_reset_at: datetime | None = None
    password_reset_allowed: bool = True


class AdminTicketMessage(BaseModel):
    id: str
    # user — автор обращения, bot — ответ команды или служебное сообщение бота.
    sender: Literal["user", "bot"]
    # Кто из команды ответил от имени бота.
    admin: AdminUserOut | None = None
    payload: str
    created_at: datetime
    edited_at: datetime | None = None
    # Свой текстовый ответ — его можно исправить.
    editable: bool = False


class AdminTicketDetail(AdminTicketOut):
    messages: list[AdminTicketMessage]


async def _ticket(db: AsyncSession, ticket_id: str) -> SupportTicket:
    ticket = await db.get(SupportTicket, ticket_id)
    if not ticket:
        raise HTTPException(status_code=404, detail="Обращение не найдено")
    return ticket


def _unread_query(ticket_ids: list[str]):
    return (
        select(SupportMessage.ticket_id, func.count())
        .join(Message, Message.id == SupportMessage.message_id)
        .join(SupportTicket, SupportTicket.id == SupportMessage.ticket_id)
        .where(
            SupportMessage.ticket_id.in_(ticket_ids),
            Message.sender_id == SupportTicket.user_id,
            Message.status != "read",
        )
        .group_by(SupportMessage.ticket_id)
    )


async def _tickets_out(db: AsyncSession, tickets: list[SupportTicket]) -> list[AdminTicketOut]:
    ids = [t.id for t in tickets]
    accounts = {
        u.id: u
        for u in (await db.execute(select(User).where(User.id.in_({t.user_id for t in tickets})))).scalars()
    }
    users = {key: _user_out(user) for key, user in accounts.items()}
    unread = dict((await db.execute(_unread_query(ids))).all()) if ids else {}
    return [
        AdminTicketOut(
            **TicketOut.model_validate(t).model_dump(),
            author=users.get(t.user_id),
            unread=unread.get(t.id, 0),
            recovery_login=t.recovery_login,
            password_reset_at=t.password_reset_at,
            password_reset_allowed=bool(accounts.get(t.user_id) and not accounts[t.user_id].phone_verified_at),
        )
        for t in tickets
    ]


StatusFilter = Annotated[
    Literal["open", "all", "queued", "in_progress", "done", "rejected", "obsolete"], Query(alias="status")
]
# Созданы за последние N дней; None — за всё время.
DaysFilter = Annotated[int | None, Query(ge=1, le=3660)]


def _filtered(status_filter: str, kind: str | None, days: int | None):
    """Отбор раздела «Обращения» — один и тот же для списка и для выгрузки в файл."""
    query = select(SupportTicket)
    if status_filter == "open":
        query = query.where(SupportTicket.status.not_in(support.CLOSED))
    elif status_filter != "all":
        query = query.where(SupportTicket.status == status_filter)
    if kind:
        query = query.where(SupportTicket.kind == kind)
    if days:
        query = query.where(SupportTicket.created_at >= datetime.now(timezone.utc) - timedelta(days=days))
    return query


@admin_router.get("", response_model=list[AdminTicketOut])
async def list_tickets(
    me: Super,
    db: Db,
    status_filter: StatusFilter = "open",
    kind: TicketKind | None = None,
    days: DaysFilter = None,
    limit: int = Query(100, ge=1, le=200),
):
    """Свежие сверху; «open» — всё, что ещё не закрыто (не готово, не отклонено, актуально)."""
    query = _filtered(status_filter, kind, days).order_by(SupportTicket.updated_at.desc()).limit(limit)
    return await _tickets_out(db, list((await db.execute(query)).scalars()))


def _name(user: User | None) -> str:
    if not user:
        return "удалённый аккаунт"
    return " ".join(filter(None, (user.first_name, user.last_name))) or user.username


@admin_router.get("/export")
async def export_tickets(
    me: Super,
    db: Db,
    status_filter: StatusFilter = "open",
    kind: TicketKind | None = None,
    days: DaysFilter = None,
    tz: str = Query("Europe/Moscow", max_length=64),
):
    """Все обращения по фильтру, с перепиской, — файлом Excel. Прочитанными они не становятся."""
    try:
        zone = ZoneInfo(tz)
    except (ValueError, OSError, LookupError):
        zone = ZoneInfo("Europe/Moscow")
    query = _filtered(status_filter, kind, days)
    tickets = list((await db.execute(query.order_by(SupportTicket.number.desc()))).scalars())
    talks = (
        await db.execute(
            select(SupportMessage.ticket_id, SupportMessage.admin_id, Message)
            .join(Message, Message.id == SupportMessage.message_id)
            .where(SupportMessage.ticket_id.in_(query.with_only_columns(SupportTicket.id)))
            .order_by(Message.created_at)
        )
    ).all()
    people_ids = {t.user_id for t in tickets} | {admin_id for _, admin_id, _ in talks if admin_id}
    people = {u.id: u for u in (await db.execute(select(User).where(User.id.in_(people_ids)))).scalars()}

    rows = {}
    for t in tickets:
        author = people.get(t.user_id)
        rows[t.id] = ticket_export.Row(
            number=t.number, kind=t.kind, status=t.status, created_at=t.created_at, updated_at=t.updated_at,
            author=_name(author), username=f"@{author.username}" if author else "", text=t.text,
            images=len(t.images or []),
        )
    first = {t.message_id for t in tickets}
    for ticket_id, admin_id, message in talks:
        row = rows.get(ticket_id)
        # Первое сообщение — само обращение, у него своя колонка.
        if not row or message.id in first:
            continue
        if admin_id:
            who = f"{support.BOT_USERNAME} · {_name(people.get(admin_id))}"
        else:
            author = people.get(message.sender_id)
            who = _name(author) if author else support.BOT_USERNAME
        row.lines.append(ticket_export.Line(who=who, at=message.created_at, payload=message.payload))
    content = await asyncio.to_thread(ticket_export.workbook, list(rows.values()), zone)
    return Response(content, media_type=ticket_export.MEDIA_TYPE, headers={"Cache-Control": "no-store"})


async def _detail(db: AsyncSession, ticket: SupportTicket, me: User | None = None) -> AdminTicketDetail:
    rows = (
        await db.execute(
            select(Message, SupportMessage.admin_id, SupportMessage.reply)
            .join(SupportMessage, SupportMessage.message_id == Message.id)
            .where(SupportMessage.ticket_id == ticket.id)
            .order_by(Message.created_at)
        )
    ).all()
    admin_ids = {admin_id for _, admin_id, _ in rows if admin_id}
    with_files = set(
        (
            await db.execute(
                select(Attachment.message_id).where(Attachment.message_id.in_([m.id for m, _, _ in rows]))
            )
        ).scalars()
    ) if rows else set()
    admins = {
        u.id: _user_out(u)
        for u in (await db.execute(select(User).where(User.id.in_(admin_ids)))).scalars()
    } if admin_ids else {}
    messages = [
        AdminTicketMessage(
            id=m.id,
            sender="user" if m.sender_id == ticket.user_id else "bot",
            admin=admins.get(admin_id) if admin_id else None,
            payload=m.payload,
            created_at=m.created_at,
            edited_at=m.edited_at,
            editable=bool(me and reply and admin_id == me.id and m.id not in with_files),
        )
        for m, admin_id, reply in rows
    ]
    (out,) = await _tickets_out(db, [ticket])
    return AdminTicketDetail(**out.model_dump(), messages=messages)


@admin_router.get("/{ticket_id}", response_model=AdminTicketDetail)
async def get_ticket(ticket_id: str, me: Super, db: Db):
    """Обращение с перепиской. Открыли — сообщения человека прочитаны (у него две зелёные)."""
    ticket = await _ticket(db, ticket_id)
    read_ids = list(
        (
            await db.execute(
                update(Message)
                .where(
                    Message.id.in_(select(SupportMessage.message_id).where(SupportMessage.ticket_id == ticket.id)),
                    Message.sender_id == ticket.user_id,
                    Message.status != "read",
                )
                .values(status="read")
                .returning(Message.id)
            )
        ).scalars()
    )
    await db.commit()
    if read_ids:
        # У остальных из команды число на «Чёрной дыре» тоже уменьшится.
        await support.notify_team(db, ticket)
        bot = await support.bot_user(db)
        for message_id in read_ids:
            await manager.send_to_user(
                ticket.user_id,
                {"type": "message_status", "message_id": message_id, "status": "read", "updated_by": bot.id},
            )
    return await _detail(db, ticket, me)


@admin_router.post("/{ticket_id}/reply", response_model=AdminTicketDetail)
async def reply_ticket(ticket_id: str, body: TicketReply, me: Super, db: Db):
    """Ответ человеку — сообщением бота в его чат поддержки: текст, картинки или файл."""
    ticket = await _ticket(db, ticket_id)
    await support.bot_says(
        db, ticket, body.text, admin_id=me.id, reply=True, attachment_ids=body.attachment_ids or None
    )
    await support.notify_team(db, ticket)
    return await _detail(db, ticket, me)


@admin_router.put("/{ticket_id}/messages/{message_id}", response_model=AdminTicketDetail)
async def edit_ticket_reply(ticket_id: str, message_id: str, body: EditTicketReply, me: Super, db: Db):
    """Исправить свой ответ: у человека он меняется с пометкой «изменено»."""
    ticket = await _ticket(db, ticket_id)
    await support.edit_reply(db, ticket, message_id, body.text, me)
    return await _detail(db, ticket, me)


@admin_router.post("/{ticket_id}/attachments", response_model=AttachmentOut, status_code=status.HTTP_201_CREATED)
async def upload_ticket_attachment(ticket_id: str, request: Request, me: Super, db: Db):
    """Картинка или файл к ответу: зашифрованные клиентом байты — во вложения чата поддержки
    от имени бота. Ссылку и ключ клиент кладёт в ответ (IMG2:/FILE1:), как в обычном чате."""
    ticket = await _ticket(db, ticket_id)
    max_bytes = premium.file_bytes(me) + attachments.ENCRYPTION_OVERHEAD
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > max_bytes:
        raise HTTPException(status_code=413, detail=premium.file_limit_text(me))
    try:
        attachments.ensure_free_space()
    except attachments.StorageFull:
        raise HTTPException(status_code=507, detail="Server storage is full") from None
    attachment_id = str(uuid.uuid4())
    try:
        size = await attachments.save_stream(attachment_id, request.stream(), limit=max_bytes)
    except attachments.AttachmentTooLarge:
        raise HTTPException(status_code=413, detail=premium.file_limit_text(me)) from None
    if size <= attachments.ENCRYPTION_OVERHEAD:
        attachments.delete_file(attachment_id)
        raise HTTPException(status_code=422, detail="Empty file")
    bot = await support.bot_user(db)
    db.add(Attachment(id=attachment_id, chat_id=ticket.chat_id, uploader_id=bot.id, size=size,
                      keep_days=attachments.keep_days(premium.active(me))))
    await db.commit()
    return AttachmentOut(id=attachment_id, size=size)


@admin_router.put("/{ticket_id}/status", response_model=AdminTicketDetail)
async def set_ticket_status(ticket_id: str, body: TicketStatusBody, me: Super, db: Db):
    ticket = await _ticket(db, ticket_id)
    await support.set_status(db, ticket, body.status, me)
    return await _detail(db, ticket, me)


@admin_router.get("/{ticket_id}/attachments/{attachment_id}")
async def ticket_attachment(ticket_id: str, attachment_id: str, me: Super, db: Db):
    """Зашифрованная картинка обращения; ключ — в самом обращении, расшифровывает клиент."""
    ticket = await _ticket(db, ticket_id)
    attachment = (
        await db.execute(
            select(Attachment).where(Attachment.id == attachment_id, Attachment.chat_id == ticket.chat_id)
        )
    ).scalar_one_or_none()
    path = attachments.attachment_path(attachment.id) if attachment else None
    if not path or not path.is_file():
        # Удалена по сроку хранения (30 дней) — клиент так и пишет.
        raise HTTPException(status_code=404, detail="Attachment not found")
    return FileResponse(path, media_type="application/octet-stream")

