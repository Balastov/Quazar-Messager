from datetime import date
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.star_tasks import CreateTask, TaskTitle, new_task, task_assignment
from app.api.stars import (
    _broadcast, _chat, _forbid, _mentions, assert_can_post, assert_clean_text,
    message_activity, prepare_message, publish_star_message, publish_star_message_edit, stage_star_message_edit,
)
from app.core import inbox, shares, stars as rules
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.meeting_recap import MeetingRecap
from app.models.recording import RoomRecording
from app.models.star import Star, StarChannel, StarMember, StarMessage
from app.models.star_task import StarTask
from app.models.user import User
from app.schemas.star import SendStarMessage

router = APIRouter(prefix="/stars/{star_id}/recordings/{rec_id}/recap", tags=["meeting-recaps"])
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


class RecapView(BaseModel):
    can_edit: bool
    recap: RecapOut | None = None


class RecapVersion(BaseModel):
    version: int = Field(ge=0)


class SaveRecap(RecapVersion):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    decisions: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1400)] = ""
    actions: list[RecapAction] = Field(default_factory=list, max_length=10)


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
    if rec.status not in ("finished", "expired") or not rec.message_id:
        raise HTTPException(409, "Итоги доступны после сохранения записи встречи")
    can_edit = rec.started_by == user.id or rules.is_staff(member.role)
    if edit:
        if not can_edit:
            raise _forbid("Итоги может менять автор записи или модератор")
        assert_can_post(star, member)
    return star, member, can_edit, await db.get(MeetingRecap, rec_id)


def _require_recap(recap: MeetingRecap | None) -> MeetingRecap:
    if not recap:
        raise HTTPException(409, "Сначала сохраните итоги встречи")
    return recap


def _check_version(recap: MeetingRecap | None, version: int) -> None:
    if version != (recap.version if recap else 0):
        raise HTTPException(409, "Итоги уже изменились. Откройте свежую версию")


@router.get("", response_model=RecapView)
async def get_recap(star_id: str, rec_id: str, current_user: CurrentUser, db: Db):
    _, _, can_edit, recap = await _context(db, star_id, rec_id, current_user)
    return RecapView(can_edit=can_edit, recap=RecapOut.model_validate(recap) if recap else None)


@router.put("", response_model=RecapOut)
async def save_recap(star_id: str, rec_id: str, body: SaveRecap, current_user: CurrentUser, db: Db):
    star, member, _, recap = await _context(db, star_id, rec_id, current_user, edit=True)
    links = {item["id"]: item.get("task_id") for item in recap.actions} if recap else {}
    actions = [item.model_dump(mode="json") | {"task_id": links.get(str(item.id))} for item in body.actions]
    if len({item.id for item in body.actions}) != len(body.actions):
        raise HTTPException(422, "В списке есть повторяющиеся поручения")
    if recap and (recap.title, recap.decisions, recap.actions) == (body.title, body.decisions, actions):
        return recap
    _check_version(recap, body.version)
    for text in (body.title, body.decisions, *(item.title for item in body.actions)):
        assert_clean_text(star, member, text)
    if not recap:
        recap = MeetingRecap(recording_id=rec_id, version=0)
        db.add(recap)
    recap.title, recap.decisions, recap.actions = body.title, body.decisions, actions
    recap.version += 1
    await db.commit()
    return recap


@router.post("/actions/{action_id}/task", response_model=RecapOut)
async def create_recap_task(
    star_id: str, rec_id: str, action_id: UUID, body: RecapVersion, current_user: CurrentUser, db: Db,
):
    star, member, _, recap = await _context(db, star_id, rec_id, current_user, edit=True)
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
    task = await new_task(db, star, member, task_body, str(uuid4()))
    db.add(task)
    recap.actions = [action | {"task_id": task.id} if action["id"] == item["id"] else action for action in recap.actions]
    activity = task_assignment(db, task, current_user.id)
    await db.commit()
    await inbox.publish(db, activity)
    await _broadcast(db, star_id, {"type": "star_tasks_changed"})
    return recap


async def _message_text(db: AsyncSession, star_id: str, recap: MeetingRecap) -> str:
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
async def publish_recap(star_id: str, rec_id: str, body: PublishRecap, current_user: CurrentUser, db: Db):
    _, _, _, recap = await _context(db, star_id, rec_id, current_user, edit=True)
    recap = _require_recap(recap)
    _check_version(recap, body.version)
    if not recap.decisions and not recap.actions:
        raise HTTPException(422, "Добавьте решения или поручения")
    # Публикуется только заполненный текст итогов. Запись и расшифровка остаются в комнате.
    _, _, destination = await _chat(db, star_id, body.channel_id, current_user.id)
    if destination.kind != "satellite":
        raise HTTPException(422, "Выберите Спутник для публикации")
    previous = None
    if recap.published_message_id:
        previous = await db.scalar(
            select(StarMessage).where(StarMessage.id == recap.published_message_id).with_for_update()
        )
    if previous and previous.channel_id != body.channel_id:
        raise HTTPException(409, "Итоги уже опубликованы в другом Спутнике")
    if previous and recap.published_version == recap.version:
        return recap
    text = await _message_text(db, star_id, recap)
    if len(text) > rules.MAX_MESSAGE_LENGTH:
        raise HTTPException(422, "Итоги слишком длинные для сообщения. Сократите текст")
    star, member, channel, _ = await prepare_message(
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
    if task_ids and channel.star_id == star_id and not await shares.guest_star_ids(db, channel.id):
        # Привязываем уже созданные поручения к опубликованному итогу, доступному всем задачам Звезды.
        linked = await db.execute(update(StarTask).where(
            StarTask.star_id == star_id, StarTask.id.in_(task_ids), StarTask.source_message_id.is_(None)
        ).values(channel_id=channel.id, source_message_id=message.id))
        tasks_linked = linked.rowcount > 0
    await db.commit()
    if previous:
        await publish_star_message_edit(db, star_id, message)
    else:
        await inbox.publish(db, activity)
        await publish_star_message(db, star, channel, message, current_user)
    if tasks_linked:
        await _broadcast(db, star_id, {"type": "star_tasks_changed"})
    return recap
