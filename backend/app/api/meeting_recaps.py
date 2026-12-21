from datetime import date, datetime, timedelta, timezone
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import delete, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.star_tasks import BitrixStatus, CreateTask, TaskStatus, TaskTitle, new_task, task_assignment
from app.api.stars import (
    _broadcast, _chat, _forbid, _mentions, assert_can_post, assert_clean_text,
    message_activity, prepare_message, publish_star_message, publish_star_message_edit, stage_star_message_edit,
)
from app.core import bitrix_tasks, inbox, meeting_privacy, recap_drafts, shares, stars as rules
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.meeting_recap import MeetingRecap, RecapDraft, RoomMeetingRecap
from app.models.recording import RoomRecording
from app.models.star import Star, StarBooking, StarChannel, StarMember, StarMessage, StarMessageRevision
from app.models.star_task import StarTask
from app.models.user import User
from app.schemas.star import SendStarMessage

router = APIRouter(prefix="/stars/{star_id}/recordings/{rec_id}/recap", tags=["meeting-recaps"])
room_router = APIRouter(prefix="/stars/{star_id}/rooms/{room_id}/recaps", tags=["meeting-recaps"])
Recap = MeetingRecap | RoomMeetingRecap
CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]


class RecapAction(BaseModel):
    id: UUID
    title: TaskTitle
    assignee_id: str | None = None
    due_on: date | None = None


class RecapActionOut(RecapAction):
    task_id: str | None = None


class RecapOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    title: str
    decisions: str
    actions: list[RecapActionOut]
    version: int
    published_version: int | None
    published_channel_id: str | None
    published_message_id: str | None


class RecapTaskBitrix(BaseModel):
    """Задача Б24 по поручению: статус выгрузки и ссылка, когда Б24 подтвердил создание."""
    status: BitrixStatus
    url: str | None = None


class RecapView(BaseModel):
    can_edit: bool
    # Закрытая встреча и может ли этот человек её закрыть или открыть.
    hidden: bool = False
    can_hide: bool = False
    # Комната встречи: итоги можно опубликовать в её Спутник (чат комнаты).
    room_id: str | None = None
    recap: RecapOut | None = None
    task_statuses: dict[str, TaskStatus] = Field(default_factory=dict)
    task_bitrix: dict[str, RecapTaskBitrix] = Field(default_factory=dict)
    default_title: str = "Итоги встречи"
    starts_at: datetime | None = None
    ends_at: datetime | None = None


class RoomRecapItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    title: str
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    created_at: datetime
    hidden: bool = False
    # Закрытые итоги, которые этому человеку не видны: без темы, открыть нельзя.
    locked: bool = False


class RecapBooking(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    title: str
    starts_at: datetime
    ends_at: datetime


class RoomRecapPage(BaseModel):
    items: list[RoomRecapItem]
    bookings: list[RecapBooking]
    has_more: bool


class RecapVersion(BaseModel):
    version: int = Field(ge=0)


class SaveRecap(RecapVersion):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    decisions: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1400)] = ""
    actions: list[RecapAction] = Field(default_factory=list, max_length=10)
    # Только для итогов комнаты без записи: закрыть их от всех, кроме участников. None — не менять.
    hidden: bool | None = None


class PublishRecap(RecapVersion):
    channel_id: str


async def _context(
    db: AsyncSession, star_id: str, rec_id: str, user: User, *, edit: bool = False,
) -> tuple[Star, StarMember, bool, MeetingRecap | None]:
    query = select(RoomRecording).where(RoomRecording.id == rec_id, RoomRecording.star_id == star_id)
    if edit:
        # В записи есть строка и до создания итогов. Она сериализует сохранение, поручения и публикацию.
        query = query.with_for_update()
    rec = await db.scalar(query)
    if not rec:
        raise HTTPException(404, "Запись не найдена")
    star, member, _ = await _chat(db, star_id, rec.channel_id, user.id)
    if star.kind != "work" or member.role == "visitor":
        raise HTTPException(404, "Итоги встречи недоступны")
    if not await meeting_privacy.can_view_recording(db, rec, user.id):
        raise HTTPException(404, "Итоги встречи недоступны")
    if rec.status not in ("finished", "expired") or not rec.message_id:
        raise HTTPException(409, "Итоги доступны после сохранения записи встречи")
    can_edit = rec.started_by == user.id or rules.is_staff(member.role)
    if edit:
        if not can_edit:
            raise _forbid("Итоги может менять автор записи или модератор")
        assert_can_post(star, member)
    return star, member, can_edit, await db.get(MeetingRecap, rec_id)


async def _room_member(db: AsyncSession, star_id: str, room_id: str, user: User) -> tuple[Star, StarMember]:
    star, member, channel = await _chat(db, star_id, room_id, user.id)
    if star.kind != "work" or channel.kind != "planet" or member.role == "visitor":
        raise HTTPException(404, "Итоги встречи недоступны")
    return star, member


async def _recap_context(
    db: AsyncSession, star_id: str, rec_id: str, user: User,
    room_id: str | None, *, edit: bool = False,
) -> tuple[Star, StarMember, bool, Recap | None, StarBooking | None]:
    if room_id is None:
        star, member, can_edit, recap = await _context(db, star_id, rec_id, user, edit=edit)
        return star, member, can_edit, recap, None
    try:
        rec_id = str(UUID(rec_id))
    except ValueError:
        raise HTTPException(404, "Итоги встречи не найдены") from None
    star, member = await _room_member(db, star_id, room_id, user)
    if edit:
        # Строка комнаты существует и до сохранения первых итогов.
        room = await db.scalar(select(StarChannel.id).where(StarChannel.id == room_id).with_for_update())
        if not room:
            raise HTTPException(404, "Комната не найдена")
    recap = await db.get(RoomMeetingRecap, (room_id, rec_id))
    booking_query = select(StarBooking).where(
        StarBooking.id == rec_id, StarBooking.star_id == star_id, StarBooking.channel_id == room_id,
    )
    if edit:
        booking_query = booking_query.with_for_update(read=True, key_share=True)
    booking = await db.scalar(booking_query)
    if recap and not await meeting_privacy.can_view_room_recap(db, star_id, recap, booking, user.id):
        raise HTTPException(404, "Итоги встречи не найдены")
    if not recap and booking and booking.starts_at > datetime.now(timezone.utc):
        raise HTTPException(409, "Итоги можно подвести после начала встречи")
    can_edit = (
        not recap or recap.created_by == user.id or rules.is_staff(member.role)
        or (booking is not None and booking.created_by == user.id)
    )
    if edit:
        if not can_edit:
            raise _forbid("Итоги может менять их автор, организатор встречи или модератор")
        assert_can_post(star, member)
    return star, member, can_edit, recap, booking


@room_router.get("", response_model=RoomRecapPage)
async def list_room_recaps(
    star_id: str, room_id: str, current_user: CurrentUser, db: Db,
    before: datetime | None = None, before_id: str | None = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
):
    await _room_member(db, star_id, room_id, current_user)
    query = select(RoomMeetingRecap).where(RoomMeetingRecap.room_id == room_id)
    if before and before_id:
        query = query.where(tuple_(RoomMeetingRecap.created_at, RoomMeetingRecap.id) < (before, before_id))
    items = (await db.scalars(query.order_by(RoomMeetingRecap.created_at.desc(), RoomMeetingRecap.id.desc()).limit(limit + 1))).all()
    bookings = []
    if not before:
        now = datetime.now(timezone.utc)
        booked_recaps = select(RoomMeetingRecap.id).where(RoomMeetingRecap.room_id == room_id)
        bookings = (await db.scalars(select(StarBooking).where(
            StarBooking.star_id == star_id, StarBooking.channel_id == room_id,
            StarBooking.starts_at <= now, StarBooking.ends_at >= now - timedelta(days=7),
            StarBooking.id.not_in(booked_recaps),
        ).order_by(StarBooking.starts_at.desc()).limit(12))).all()
    visible = await meeting_privacy.visible_room_recaps(db, star_id, list(items[:limit]), current_user.id)
    return RoomRecapPage(
        items=[_room_recap_item(item, (item.room_id, item.id) in visible) for item in items[:limit]],
        bookings=[RecapBooking.model_validate(booking) for booking in bookings],
        has_more=len(items) > limit,
    )


def _room_recap_item(recap: RoomMeetingRecap, visible: bool) -> RoomRecapItem:
    item = RoomRecapItem.model_validate(recap)
    if not visible:
        item.title, item.locked = meeting_privacy.HIDDEN_RECAP_TEXT, True
    return item


def _require_recap(recap: Recap | None) -> Recap:
    if not recap:
        raise HTTPException(409, "Сначала сохраните итоги встречи")
    return recap


def _check_version(recap: Recap | None, version: int) -> None:
    if version != (recap.version if recap else 0):
        raise HTTPException(409, "Итоги уже изменились. Откройте свежую версию")


@router.get("", response_model=RecapView)
@room_router.get("/{rec_id}", response_model=RecapView)
async def get_recap(star_id: str, rec_id: str, current_user: CurrentUser, db: Db, room_id: str | None = None):
    _, _, can_edit, recap, booking = await _recap_context(db, star_id, rec_id, current_user, room_id)
    tasks, bitrix = {}, {}
    if recap and (ids := [action["task_id"] for action in recap.actions if action.get("task_id")]):
        rows = (await db.execute(select(StarTask.id, StarTask.status, StarTask.bitrix_status, StarTask.bitrix_url).where(
            StarTask.star_id == star_id, StarTask.id.in_(ids)
        ))).all()
        tasks = {task_id: status for task_id, status, _, _ in rows}
        bitrix = {
            task_id: RecapTaskBitrix(status=state, url=url if state == "sent" else None)
            for task_id, _, state, url in rows if state
        }
    meeting = recap if isinstance(recap, RoomMeetingRecap) else booking
    if room_id is None:
        rec = await db.get(RoomRecording, rec_id)
        hidden, room = rec.hidden, rec.channel_id
        can_hide = await meeting_privacy.can_hide_recording(db, rec, current_user.id)
    else:
        hidden, room, can_hide = bool(recap and recap.hidden), room_id, can_edit
    return RecapView(
        can_edit=can_edit, hidden=hidden, can_hide=can_hide, room_id=room, recap=RecapOut.model_validate(recap) if recap else None, task_statuses=tasks, task_bitrix=bitrix,
        default_title=booking.title if booking else "Итоги встречи",
        starts_at=meeting.starts_at if meeting else None, ends_at=meeting.ends_at if meeting else None,
    )


@router.put("", response_model=RecapOut)
@room_router.put("/{rec_id}", response_model=RecapOut)
async def save_recap(star_id: str, rec_id: str, body: SaveRecap, current_user: CurrentUser, db: Db, room_id: str | None = None):
    star, member, _, recap, booking = await _recap_context(db, star_id, rec_id, current_user, room_id, edit=True)
    links = {item["id"]: item.get("task_id") for item in recap.actions} if recap else {}
    actions = [item.model_dump(mode="json") | {"task_id": links.get(str(item.id))} for item in body.actions]
    if len({item.id for item in body.actions}) != len(body.actions):
        raise HTTPException(422, "В списке есть повторяющиеся поручения")
    hidden = body.hidden if room_id else None
    if recap and (recap.title, recap.decisions, recap.actions) == (body.title, body.decisions, actions) \
            and (hidden is None or hidden == recap.hidden):
        return recap
    _check_version(recap, body.version)
    for text in (body.title, body.decisions, *(item.title for item in body.actions)):
        assert_clean_text(star, member, text)
    if not recap:
        recap = RoomMeetingRecap(
            room_id=room_id, id=str(UUID(rec_id)), created_by=current_user.id,
            booking_id=booking.id if booking else None,
            starts_at=booking.starts_at if booking else None, ends_at=booking.ends_at if booking else None,
            version=0,
        ) if room_id else MeetingRecap(recording_id=rec_id, version=0)
        db.add(recap)
    recap.title, recap.decisions, recap.actions = body.title, body.decisions, actions
    recap.version += 1
    privacy_changed = hidden is not None and hidden != bool(recap.hidden)
    if hidden is not None:
        recap.hidden = hidden
    message = await sync_publication(db, star_id, recap, bool(recap.hidden)) if privacy_changed else None
    await db.commit()
    if message is not None:
        await publish_star_message_edit(db, star_id, message)
    return recap


class AiDraftContent(BaseModel):
    title: str
    decisions: str
    actions: list[RecapActionOut]


class AiDraftView(BaseModel):
    """Черновик AI видит только тот, кто может править итоги: это ещё не итоги, а подсказка."""
    enabled: bool
    # Есть готовая расшифровка, по которой можно подготовить черновик.
    available: bool
    status: str  # idle | queued | running | ready | failed
    source: str | None = None
    draft: AiDraftContent | None = None
    error: str | None = None


async def _ai_draft_view(db: AsyncSession, rec_id: str) -> AiDraftView:
    draft = await db.get(RecapDraft, rec_id)
    found = await recap_drafts.transcript_of(db, rec_id)
    return AiDraftView(
        enabled=recap_drafts.configured(), available=found is not None,
        status=draft.status if draft else "idle", source=draft.source if draft else None,
        # После неудачной повторной попытки прежний черновик остаётся доступен.
        draft=AiDraftContent.model_validate(draft.content)
        if draft and draft.status in ("ready", "failed") and draft.content else None,
        error=draft.error if draft and draft.status == "failed" else None,
    )


@router.get("/draft", response_model=AiDraftView)
async def get_ai_draft(star_id: str, rec_id: str, current_user: CurrentUser, db: Db):
    _, _, can_edit, _ = await _context(db, star_id, rec_id, current_user)
    if not can_edit:
        raise _forbid("Черновик итогов видит автор записи или модератор")
    return await _ai_draft_view(db, rec_id)


@router.post("/draft", response_model=AiDraftView, status_code=202)
async def request_ai_draft(star_id: str, rec_id: str, request: Request, current_user: CurrentUser, db: Db):
    """Подготовить черновик заново — например, для записи, расшифрованной до появления черновиков,
    или когда появилась расшифровка по участникам."""
    await _context(db, star_id, rec_id, current_user, edit=True)
    if not recap_drafts.configured():
        raise HTTPException(503, "Черновики итогов пока не настроены")
    if request.headers.get("x-recap-consent") != "cloudflare":
        raise HTTPException(422, "Подтвердите отправку текста расшифровки в Cloudflare")
    found = await recap_drafts.transcript_of(db, rec_id)
    if not found:
        raise HTTPException(409, "Сначала расшифруйте запись встречи")
    await recap_drafts.enqueue(db, rec_id, current_user.id, found[0], force=True)
    return await _ai_draft_view(db, rec_id)


async def _action_task(
    db: AsyncSession, star: Star, member: StarMember, body: CreateTask, actor: str,
) -> tuple[StarTask, list]:
    """Задача из поручения; в очередь Б24 она встаёт здесь же, если для Звезды настроены задачи Б24."""
    task = await new_task(db, star, member, body, str(uuid4()))
    await bitrix_tasks.enqueue(db, task)
    db.add(task)
    return task, task_assignment(db, task, actor)


async def _create_missing_tasks(
    db: AsyncSession, star: Star, member: StarMember, recap: Recap, actor: str,
    channel_id: str | None, message_id: str | None,
) -> tuple[bool, list]:
    """При публикации итогов создать задачи по всем поручениям, у которых их ещё нет."""
    created, activity, actions = False, [], []
    for item in recap.actions:
        if item.get("task_id"):
            actions.append(item)
            continue
        body = CreateTask(**RecapAction.model_validate(item).model_dump(exclude={"id"}))
        if channel_id and message_id:
            body.channel_id, body.source_message_id = channel_id, message_id
        task, notes = await _action_task(db, star, member, body, actor)
        activity += notes
        actions.append(item | {"task_id": task.id})
        created = True
    if created:
        recap.actions = actions
    return created, activity


MISSING_ASSIGNEE = "Выберите исполнителя в каждом поручении или уберите поручения без него"


@router.post("/actions/{action_id}/task", response_model=RecapOut)
@room_router.post("/{rec_id}/actions/{action_id}/task", response_model=RecapOut)
async def create_recap_task(
    star_id: str, rec_id: str, action_id: UUID, body: RecapVersion, current_user: CurrentUser, db: Db,
    room_id: str | None = None,
):
    star, member, _, recap, _ = await _recap_context(db, star_id, rec_id, current_user, room_id, edit=True)
    recap = _require_recap(recap)
    item = next((item for item in recap.actions if item["id"] == str(action_id)), None)
    if not item:
        raise HTTPException(404, "Поручение не найдено")
    if item.get("task_id"):
        return recap
    _check_version(recap, body.version)
    task_body = CreateTask(**RecapAction.model_validate(item).model_dump(exclude={"id"}))
    if recap.published_message_id and recap.published_channel_id:
        channel = await db.get(StarChannel, recap.published_channel_id)
        if channel and channel.star_id == star_id and not await shares.guest_star_ids(db, channel.id):
            source_id = await db.scalar(
                select(StarMessage.id).where(StarMessage.id == recap.published_message_id)
                .with_for_update(read=True, key_share=True)
            )
            if source_id:
                task_body.channel_id = channel.id
                task_body.source_message_id = source_id
    task, activity = await _action_task(db, star, member, task_body, current_user.id)
    recap.actions = [action | {"task_id": task.id} if action["id"] == item["id"] else action for action in recap.actions]
    await db.commit()
    await inbox.publish(db, activity)
    await _broadcast(db, star_id, {"type": "star_tasks_changed"})
    return recap


async def _message_text(db: AsyncSession, star_id: str, recap: Recap) -> str:
    pieces = [f"**{recap.title}**"]
    if recap.decisions:
        pieces.append(f"**Решения**\n{recap.decisions}")
    if recap.actions:
        assignees = {item["assignee_id"] for item in recap.actions if item["assignee_id"]}
        names = {
            user.id: pseudonym or user.display_name
            for user, pseudonym in (await db.execute(
                select(User, StarMember.pseudonym).join(StarMember, StarMember.user_id == User.id)
                .where(StarMember.star_id == star_id, User.id.in_(assignees))
            )).all()
        } if assignees else {}
        lines = []
        for item in recap.actions:
            details = []
            if item["assignee_id"]:
                name = names.get(item["assignee_id"], "бывший участник")
                details.append(" ".join(name.split()).replace("@", "＠"))
            if item["due_on"]:
                details.append(f"до {date.fromisoformat(item['due_on']).strftime('%d.%m.%Y')}")
            suffix = f" ({', '.join(details)})" if details else ""
            lines.append(f"- {item['title']}{suffix}")
        pieces.append("**Поручения**\n" + "\n".join(lines))
    return "\n\n".join(pieces)


@router.post("/publish", response_model=RecapOut)
@room_router.post("/{rec_id}/publish", response_model=RecapOut)
async def publish_recap(star_id: str, rec_id: str, body: PublishRecap, current_user: CurrentUser, db: Db, room_id: str | None = None):
    star, member, _, recap, _ = await _recap_context(db, star_id, rec_id, current_user, room_id, edit=True)
    recap = _require_recap(recap)
    _check_version(recap, body.version)
    if not recap.decisions and not recap.actions:
        raise HTTPException(422, "Добавьте решения или поручения")
    # При публикации по каждому поручению создаётся задача (и задача Б24, если она настроена),
    # поэтому у поручений без задачи нужен исполнитель. Итоги есть только в рабочих Звёздах.
    if any(not item.get("assignee_id") and not item.get("task_id") for item in recap.actions):
        raise HTTPException(422, MISSING_ASSIGNEE)
    # Публикуется только заполненный текст итогов. Запись и расшифровка остаются в комнате.
    _, _, destination = await _chat(db, star_id, body.channel_id, current_user.id)
    meeting_room = room_id or (await db.get(RoomRecording, rec_id)).channel_id
    # Кроме Спутников — Спутник (чат) комнаты, где прошла встреча.
    if destination.kind != "satellite" and destination.id != meeting_room:
        raise HTTPException(422, "Выберите Спутник для публикации")
    hidden = await _recap_hidden(db, recap)
    previous = None
    if recap.published_message_id:
        previous = await db.scalar(
            select(StarMessage).where(StarMessage.id == recap.published_message_id).with_for_update()
        )
    if previous and previous.channel_id != body.channel_id:
        raise HTTPException(409, "Итоги уже опубликованы в другом Спутнике")
    # Задачи привязываются к опубликованному итогу, только если его видят все участники Звезды.
    linkable = (destination.kind == "satellite" and not hidden and destination.star_id == star_id
                and not await shares.guest_star_ids(db, destination.id))
    if previous and recap.published_version == recap.version:
        # Итоги, опубликованные до автосоздания задач: повторная публикация досоздаёт задачи.
        created, task_activity = await _create_missing_tasks(
            db, star, member, recap, current_user.id,
            destination.id if linkable else None, previous.id if linkable else None,
        )
        if created:
            await db.commit()
            await inbox.publish(db, task_activity)
            await _broadcast(db, star_id, {"type": "star_tasks_changed"})
        return recap
    text = meeting_privacy.HIDDEN_RECAP_TEXT if hidden else await _message_text(db, star_id, recap)
    if len(text) > rules.MAX_MESSAGE_LENGTH:
        raise HTTPException(422, "Итоги слишком длинные для сообщения. Сократите текст")
    _, _, channel, _ = await prepare_message(
        db, star_id, body.channel_id, SendStarMessage(text=text), current_user, check_slow_mode=previous is None,
    )
    activity = []
    if previous:
        message = previous
        await stage_star_message_edit(db, member, channel, message, text)
    else:
        mentions, everyone = await _mentions(db, star_id, member, text, channel)
        message = StarMessage(
            star_id=channel.star_id, channel_id=channel.id, sender_id=current_user.id,
            text=text, kind="meeting_recap", mentions=mentions, mention_all=everyone,
        )
        db.add(message)
        await db.flush()
        activity = await message_activity(db, star, channel, message)
    recap.published_message_id = message.id
    recap.published_channel_id = channel.id
    recap.published_version = recap.version
    task_ids = [item["task_id"] for item in recap.actions if item.get("task_id")]
    tasks_linked = False
    if task_ids and linkable:
        # Привязываем уже созданные поручения к опубликованному итогу, доступному всем задачам Звезды.
        linked = await db.execute(update(StarTask).where(
            StarTask.star_id == star_id, StarTask.id.in_(task_ids), StarTask.source_message_id.is_(None)
        ).values(channel_id=channel.id, source_message_id=message.id))
        tasks_linked = linked.rowcount > 0
    created, task_activity = await _create_missing_tasks(
        db, star, member, recap, current_user.id,
        channel.id if linkable else None, message.id if linkable else None,
    )
    tasks_linked = tasks_linked or created
    await db.commit()
    if previous:
        await publish_star_message_edit(db, star_id, message)
    else:
        await inbox.publish(db, activity)
        await publish_star_message(db, star, channel, message, current_user)
    await inbox.publish(db, task_activity)
    if tasks_linked:
        await _broadcast(db, star_id, {"type": "star_tasks_changed"})
    return recap


async def _recap_hidden(db: AsyncSession, recap: Recap) -> bool:
    if isinstance(recap, RoomMeetingRecap):
        return bool(recap.hidden)
    return bool(await db.scalar(select(RoomRecording.hidden).where(RoomRecording.id == recap.recording_id)))


async def sync_publication(db: AsyncSession, star_id: str, recap: Recap | None, hidden: bool) -> StarMessage | None:
    """Встречу закрыли или открыли: в опубликованных итогах — «Итоги закрытой встречи» или сам текст.
    Прежние версии текста стираем, чтобы итоги не читались через «Изменено». Коммит и событие — за вызывающим."""
    if recap is None or not recap.published_message_id:
        return None
    message = await db.scalar(select(StarMessage).where(StarMessage.id == recap.published_message_id).with_for_update())
    if message is None:
        return None
    text = meeting_privacy.HIDDEN_RECAP_TEXT if hidden else await _message_text(db, star_id, recap)
    if hidden:
        await db.execute(delete(StarMessageRevision).where(StarMessageRevision.message_id == message.id))
    if text != message.text:
        message.text, message.link_preview = text, None
        message.mentions, message.mention_all = [], False
        message.edited_at = datetime.now(timezone.utc)
        recap.published_version = recap.version
        return message
    return None
