from datetime import date, datetime, time, timezone
from typing import Annotated, Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, StringConstraints, field_validator
from sqlalchemy import func, select, tuple_
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.stars import _broadcast, _forbid, _load_membership, assert_can_post, assert_clean_text
from app.core import inbox, shares, work_hours
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.star import Star, StarChannel, StarMember, StarMessage
from app.models.star_task import StarTask
from app.models.user import User

router = APIRouter(prefix="/stars/{star_id}/tasks", tags=["star-tasks"])
me_router = APIRouter(prefix="/users/me/tasks", tags=["star-tasks"])
CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]
TaskStatus = Literal["open", "in_progress", "done"]
BitrixStatus = Literal["queued", "sending", "sent", "failed"]
TaskTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]


class CreateTask(BaseModel):
    request_id: UUID | None = None
    title: TaskTitle
    channel_id: str | None = None
    source_message_id: str | None = None
    assignee_id: str | None = None
    due_on: date | None = None


class UpdateTask(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: TaskTitle | None = None
    assignee_id: str | None = None
    due_on: date | None = None
    status: TaskStatus | None = None

    @field_validator("title", "status")
    @classmethod
    def required_when_sent(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("Поле нельзя оставить пустым")
        return value


class TaskOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    star_id: str
    channel_id: str | None
    source_message_id: str | None
    source_thread_id: str | None = None
    created_by: str | None
    assignee_id: str | None
    title: str
    status: TaskStatus
    due_on: date | None
    created_at: datetime
    bitrix_status: BitrixStatus | None = None
    bitrix_url: str | None = None
    bitrix_error: str | None = None


class TaskPage(BaseModel):
    items: list[TaskOut]
    has_more: bool


class AssignedTask(BaseModel):
    id: str
    star_id: str
    star_name: str
    title: str
    status: TaskStatus
    due_on: date | None
    bitrix_status: BitrixStatus | None = None


class AssignedTaskPage(BaseModel):
    items: list[AssignedTask]
    has_more: bool


@me_router.get("", response_model=AssignedTaskPage)
async def list_my_tasks(
    current_user: CurrentUser, db: Db, include_done: bool = False,
    before_due: date | None = None, before_id: str | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
):
    due_order = func.coalesce(StarTask.due_on, date.max)
    query = select(
        StarTask.id, StarTask.star_id, Star.name.label("star_name"), StarTask.title, StarTask.status, StarTask.due_on,
        StarTask.bitrix_status,
    ).join(Star, Star.id == StarTask.star_id).join(StarMember, StarMember.star_id == Star.id).where(
        Star.kind == "work", StarMember.user_id == current_user.id, StarTask.assignee_id == current_user.id,
    )
    if not include_done:
        query = query.where(StarTask.status != "done")
    if before_id:
        query = query.where(tuple_(due_order, StarTask.id) > (before_due or date.max, before_id))
    rows = (await db.execute(query.order_by(due_order, StarTask.id).limit(limit + 1))).mappings().all()
    return AssignedTaskPage(items=[AssignedTask.model_validate(row) for row in rows[:limit]], has_more=len(rows) > limit)


async def _work_member(db: AsyncSession, star_id: str, user_id: str) -> tuple[Star, StarMember]:
    star, member = await _load_membership(db, star_id, user_id)
    if star.kind != "work":
        raise HTTPException(404, "Задачи доступны в рабочих Звёздах")
    return star, member


async def _task(db: AsyncSession, star_id: str, task_id: str, *, lock: bool = False) -> StarTask:
    query = select(StarTask).where(StarTask.id == task_id, StarTask.star_id == star_id)
    if lock:
        query = query.with_for_update()
    task = (await db.scalars(query)).one_or_none()
    if not task:
        raise HTTPException(404, "Задача не найдена")
    return task


async def _source(db: AsyncSession, star_id: str, channel_id: str | None, message_id: str | None) -> str | None:
    if channel_id is None and message_id is None:
        return None
    channel = await db.get(StarChannel, channel_id) if channel_id else None
    if not channel or channel.star_id != star_id or channel.kind != "satellite":
        raise HTTPException(404, "Спутник не найден")
    if await shares.guest_star_ids(db, channel.id):
        raise HTTPException(409, "Создание задач доступно во внутренних Спутниках")
    if message_id:
        message = await db.get(StarMessage, message_id)
        if not message or message.channel_id != channel.id or message.kind == "system":
            raise HTTPException(404, "Сообщение не найдено")
        return message.thread_id
    return None


async def _check_assignee(db: AsyncSession, star_id: str, assignee_id: str | None) -> None:
    if assignee_id and not await db.scalar(
        select(StarMember.user_id).join(User, User.id == StarMember.user_id)
        .where(StarMember.star_id == star_id, StarMember.user_id == assignee_id, User.blocked_at.is_(None))
    ):
        raise HTTPException(422, "Выберите участника этой Звезды")


def _remind_at(star: Star, task: StarTask) -> datetime | None:
    if not task.due_on or not task.assignee_id or task.status == "done":
        return None
    tz = ZoneInfo((star.work_hours or work_hours.DEFAULT_SCHEDULE)["tz"])
    if task.due_on < datetime.now(tz).date():
        return None
    return datetime.combine(task.due_on, time(9), tz).astimezone(timezone.utc)


def _out(task: StarTask, thread_id: str | None = None) -> TaskOut:
    return TaskOut.model_validate(task).model_copy(update={"source_thread_id": thread_id})


async def _thread_id(db: AsyncSession, task: StarTask) -> str | None:
    if task.source_message_id:
        return await db.scalar(select(StarMessage.thread_id).where(StarMessage.id == task.source_message_id))
    return None


def task_assignment(db: AsyncSession, task: StarTask, actor: str):
    if not task.assignee_id or task.assignee_id == actor:
        return []
    return inbox.add(db, [task.assignee_id], "task_assigned", "Вам назначили задачу", task.title,
                     {"star_id": task.star_id, "task_id": task.id})


async def new_task(db: AsyncSession, star: Star, member: StarMember, body: CreateTask, task_id: str) -> StarTask:
    assert_clean_text(star, member, body.title)
    await _check_assignee(db, star.id, body.assignee_id)
    task = StarTask(
        id=task_id, star_id=star.id, created_by=member.user_id, title=body.title, status="open",
        channel_id=body.channel_id, source_message_id=body.source_message_id,
        assignee_id=body.assignee_id, due_on=body.due_on,
    )
    task.remind_at = _remind_at(star, task)
    return task


@router.get("", response_model=TaskPage)
async def list_tasks(
    star_id: str, current_user: CurrentUser, db: Db, mine: bool = False,
    status: TaskStatus | None = None, channel_id: str | None = None,
    before: datetime | None = None, before_id: str | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 40,
):
    await _work_member(db, star_id, current_user.id)
    query = (
        select(StarTask, StarMessage.thread_id)
        .outerjoin(StarMessage, StarMessage.id == StarTask.source_message_id)
        .where(StarTask.star_id == star_id)
    )
    if mine:
        query = query.where(StarTask.assignee_id == current_user.id)
    if status:
        query = query.where(StarTask.status == status)
    if channel_id:
        query = query.where(StarTask.channel_id == channel_id)
    if before and before_id:
        query = query.where(tuple_(StarTask.created_at, StarTask.id) < (before, before_id))
    rows = (await db.execute(query.order_by(StarTask.created_at.desc(), StarTask.id.desc()).limit(limit + 1))).all()
    return TaskPage(items=[_out(task, thread_id) for task, thread_id in rows[:limit]], has_more=len(rows) > limit)


@router.get("/{task_id}", response_model=TaskOut)
async def get_task(star_id: str, task_id: str, current_user: CurrentUser, db: Db):
    await _work_member(db, star_id, current_user.id)
    task = await _task(db, star_id, task_id)
    return _out(task, await _thread_id(db, task))


@router.post("", response_model=TaskOut, status_code=201)
async def create_task(star_id: str, body: CreateTask, current_user: CurrentUser, db: Db):
    star, me = await _work_member(db, star_id, current_user.id)
    assert_can_post(star, me)
    task_id = str(body.request_id or uuid4())

    async def existing() -> TaskOut | None:
        task = await db.get(StarTask, task_id)
        if not task:
            return None
        if task.star_id != star_id or task.created_by != current_user.id:
            raise HTTPException(409, "Не удалось создать задачу с таким идентификатором")
        return _out(task, await _thread_id(db, task))

    if cached := await existing():
        return cached
    thread_id = await _source(db, star_id, body.channel_id, body.source_message_id)
    task = await new_task(db, star, me, body, task_id)
    values = dict(
        id=task.id, star_id=task.star_id, created_by=task.created_by, title=task.title, status=task.status,
        channel_id=task.channel_id, source_message_id=task.source_message_id,
        assignee_id=task.assignee_id, due_on=task.due_on, remind_at=task.remind_at,
    )
    created = (await db.scalars(
        insert(StarTask).values(**values)
        .on_conflict_do_nothing(index_elements=[StarTask.id]).returning(StarTask)
    )).one_or_none()
    if created is None:
        cached = await existing()
        if cached is None:
            raise HTTPException(409, "Задача уже была создана. Повторите запрос")
        return cached
    activity = task_assignment(db, created, current_user.id)
    await db.commit()
    await inbox.publish(db, activity)
    await _broadcast(db, star_id, {"type": "star_tasks_changed"})
    return _out(created, thread_id)


@router.patch("/{task_id}", response_model=TaskOut)
async def update_task(star_id: str, task_id: str, body: UpdateTask, current_user: CurrentUser, db: Db):
    star, me = await _work_member(db, star_id, current_user.id)
    assert_can_post(star, me)
    task = await _task(db, star_id, task_id, lock=True)
    changes = body.model_dump(exclude_unset=True)
    can_manage = task.created_by == current_user.id or me.role in ("owner", "admin")
    if not can_manage and (task.assignee_id != current_user.id or changes.keys() - {"status"}):
        raise _forbid()
    changes = {field: value for field, value in changes.items() if getattr(task, field) != value}
    if not changes:
        return _out(task, await _thread_id(db, task))
    if "title" in changes:
        assert_clean_text(star, me, changes["title"])
    if "assignee_id" in changes:
        await _check_assignee(db, star_id, changes["assignee_id"])
    was_done = task.status == "done"
    for field, value in changes.items():
        setattr(task, field, value)
    if changes.keys() & {"assignee_id", "due_on"} or was_done != (task.status == "done"):
        task.remind_at = _remind_at(star, task)
    activity = task_assignment(db, task, current_user.id) if "assignee_id" in changes else []
    await db.commit()
    await inbox.publish(db, activity)
    await _broadcast(db, star_id, {"type": "star_tasks_changed"})
    return _out(task, await _thread_id(db, task))
