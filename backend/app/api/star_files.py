"""Файлы Спутников: загрузка (сырое тело запроса), раздел «Файлы» Звезды с поиском, скачивание."""

import hashlib
import hmac
import time
import uuid
from datetime import datetime
from typing import Annotated, Literal
from urllib.parse import unquote

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select, or_
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.stars import _chat, _load_membership, _load_viewer, _user_out, assert_can_post, remove_message
from app.core import meeting_privacy, room_chat, star_audit
from app.core import stars as rules
from app.core import star_files, pseudonyms
from app.core.config import settings
from app.core import premium, shares
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.star import Star, StarChannel, StarFile, StarMember, StarMessage
from app.models.user import User
from app.schemas.star import StarFileListItem, StarFileOut

router = APIRouter(prefix="/stars", tags=["stars"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]

def _quota(owner: User | None) -> int:
    return premium.star_files_quota_mb(owner) * 1024 * 1024


async def _used(db: AsyncSession, star_id: str) -> int:
    return int(
        (await db.execute(select(func.coalesce(func.sum(StarFile.size), 0)).where(StarFile.star_id == star_id))).scalar_one()
    )


async def store_upload(
    db: AsyncSession, star: Star, channel: StarChannel, request: Request, name: str, uploader: User | None
) -> StarFile:
    """Принимает файл из тела запроса. uploader=None — гость Комнаты без аккаунта (предел — как без Premium)."""
    # Файлы общего Спутника хранятся у Звезды-хозяина и занимают её место.
    owner_star_id = channel.star_id

    declared = request.headers.get("content-length")
    declared_size = int(declared) if declared and declared.isdigit() else 0
    # Предел одного файла — по Premium загружающего, место Звезды — по Premium её владельца.
    max_file = premium.file_bytes(uploader)
    if declared_size > max_file:
        raise HTTPException(status_code=413, detail=premium.file_limit_text(uploader))
    used = await _used(db, owner_star_id)
    owner = await db.get(User, star.owner_id)
    # Владельцу ресурса — без лимита места Звезды (лимит одного файла остаётся).
    unlimited = bool(uploader and uploader.is_superuser) or bool(owner and owner.is_superuser)
    quota = _quota(owner)
    if not unlimited and used + declared_size > quota:
        more = "" if premium.active(owner) else " С Quazar Premium владельца — до " + f"{premium.LIMITS['star_files_gb'][1]} ГБ."
        raise HTTPException(
            status_code=507,
            detail=f"В Звезде закончилось место под файлы ({quota // 1024 ** 3} ГБ) — удалите старые.{more}",
        )
    try:
        star_files.ensure_free_space()
    except star_files.StorageFull:
        raise HTTPException(status_code=507, detail="На сервере закончилось место") from None

    file_id = str(uuid.uuid4())
    try:
        size = await star_files.save_stream(
            file_id, request.stream(), limit=max_file if unlimited else min(max_file, quota - used)
        )
    except star_files.FileTooLarge:
        raise HTTPException(status_code=413, detail=premium.file_limit_text(uploader)) from None
    if size == 0:
        star_files.delete_file(file_id)
        raise HTTPException(status_code=422, detail="Пустой файл")

    file = StarFile(
        id=file_id,
        star_id=owner_star_id,
        channel_id=channel.id,
        uploader_id=uploader.id if uploader else None,
        name=star_files.clean_name(unquote(name)),
        mime=star_files.clean_mime(request.headers.get("content-type")),
        size=size,
    )
    db.add(file)
    await db.commit()
    return file


@router.post("/{star_id}/channels/{channel_id}/files", response_model=StarFileOut, status_code=201)
async def upload_file(
    star_id: str,
    channel_id: str,
    request: Request,
    current_user: CurrentUser,
    db: Db,
    name: str = Query(..., min_length=1, max_length=1024),
):
    """Тело — сам файл, Content-Type — его тип. Потом файл уходит в сообщении (file_id)."""
    star, me, channel = await _chat(db, star_id, channel_id, current_user.id)
    assert_can_post(star, me)
    file = await store_upload(db, star, channel, request, name, current_user)
    return StarFileOut.of(file)


@router.put("/{star_id}/files/{file_id}/video", response_model=StarFileOut)
async def set_video(
    star_id: str,
    file_id: str,
    request: Request,
    current_user: CurrentUser,
    db: Db,
    w: int = Query(..., ge=1, le=16384),
    h: int = Query(..., ge=1, le=16384),
    dur: float = Query(0, ge=0, le=7 * 24 * 3600),
):
    """Размеры, длительность и обложка (тело — JPEG, может быть пустым) своего видео — до отправки.

    Их достаёт браузер загрузившего: так в Спутнике сразу видны кадр и длина ролика.
    """
    file = await db.get(StarFile, file_id)
    if not file or file.uploader_id != current_user.id or file.message_id is not None:
        raise HTTPException(status_code=404, detail="Файл не найден")
    await _chat(db, star_id, file.channel_id, current_user.id)  # всё ещё участник этого Спутника

    body = b""
    async for chunk in request.stream():
        body += chunk
        if len(body) > star_files.MAX_THUMB_BYTES:
            raise HTTPException(status_code=413, detail="Обложка слишком большая")
    if body and not body.startswith(b"\xff\xd8\xff"):
        raise HTTPException(status_code=422, detail="Обложка должна быть JPEG")
    path = star_files.thumb_path(file.id)
    if body:
        tmp = path.with_suffix(".part")
        tmp.write_bytes(body)
        tmp.replace(path)
    else:
        path.unlink(missing_ok=True)
    file.video = {"w": w, "h": h, "dur": round(dur, 1), "thumb": bool(body)}
    await db.commit()
    return StarFileOut.of(file)


class StarFilesOut(BaseModel):
    files: list[StarFileListItem]
    used_bytes: int
    quota_bytes: int
    # Сколько файлов подходит под фильтр — для страниц.
    total: int = 0


FileSort = Literal["date", "size", "type"]
FileOrder = Literal["asc", "desc"]


async def _uploader_roles(db: AsyncSession, files: list[StarFile]) -> dict[tuple[str, str], str]:
    """Роль загрузившего в Звезде, где лежит файл: (star_id, user_id) → роль."""
    pairs = {(f.star_id, f.uploader_id) for f in files if f.uploader_id}
    if not pairs:
        return {}
    rows = await db.execute(
        select(StarMember.star_id, StarMember.user_id, StarMember.role).where(
            StarMember.star_id.in_({p[0] for p in pairs}), StarMember.user_id.in_({p[1] for p in pairs})
        )
    )
    return {(sid, uid): role for sid, uid, role in rows.all()}


def _can_delete(
    file: StarFile, kind: str | None, star: Star, me: StarMember, user_id: str, roles: dict[tuple[str, str], str]
) -> bool:
    """Те же права, что у удаления сообщения с этим файлом. Записи встреч удаляют на их карточке."""
    if kind == "recording":
        return False
    # Чужие файлы общего Спутника удаляют модераторы Звезды-хозяина, гости — только свои.
    home = file.star_id == me.star_id
    sender_role = roles.get((file.star_id, file.uploader_id)) if file.uploader_id else None
    return rules.can_delete_message(
        user_id, me.role if home else "member", file.uploader_id, sender_role, star.role_permissions
    )


@router.get("/{star_id}/files", response_model=StarFilesOut)
async def list_files(
    star_id: str,
    current_user: CurrentUser,
    db: Db,
    q: str = Query("", max_length=100),
    channel_id: str | None = None,
    kind: Literal["all", "images", "docs"] = "all",
    before: datetime | None = None,
    limit: int = Query(50, ge=1, le=100),
    sort: FileSort = "date",
    order: FileOrder = "desc",
    offset: int = 0,
):
    """Отправленные файлы Звезды. По умолчанию свежие первыми; sort — по дате, объёму или типу,
    order — порядок; offset и total — для страниц. q — часть названия."""
    star, me = await _load_membership(db, star_id, current_user.id)
    query = (
        select(StarFile, User, StarMessage.kind, StarMessage.bot_name)
        .outerjoin(User, User.id == StarFile.uploader_id)
        .outerjoin(StarMessage, StarMessage.id == StarFile.message_id)
        .where(
            or_(StarFile.star_id == star_id, StarFile.channel_id.in_(await shares.shared_channel_ids(db, star_id))),
            StarFile.message_id.is_not(None),
        )
    )
    # Файлы из чатов комнат, куда человек не может войти, не показываем.
    hidden = await room_chat.hidden_rooms(db, star, me)
    if hidden:
        query = query.where(StarFile.channel_id.not_in(hidden))
    # Видео и звук закрытых встреч — только участникам.
    if closed := await meeting_privacy.hidden_file_ids(db, star_id, current_user.id):
        query = query.where(StarFile.id.not_in(closed))
    words = q.split()
    for word in words:
        escaped = word.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        query = query.where(StarFile.name.ilike(f"%{escaped}%", escape="\\"))
    if channel_id:
        query = query.where(StarFile.channel_id == channel_id)
    if kind == "images":
        query = query.where(StarFile.mime.like("image/%"))
    elif kind == "docs":
        query = query.where(StarFile.mime.not_like("image/%"))
    if before:
        query = query.where(StarFile.created_at < before)
    total = int((await db.execute(select(func.count()).select_from(query.subquery()))).scalar_one())
    column = {"date": StarFile.created_at, "size": StarFile.size, "type": StarFile.mime}[sort]
    ordering = [column.asc() if order == "asc" else column.desc()]
    if sort == "type":
        ordering.append(StarFile.name.asc())
    if sort != "date":
        ordering.append(StarFile.created_at.desc())
    ordering.append(StarFile.id.asc())
    rows = (await db.execute(query.order_by(*ordering).offset(max(0, offset)).limit(limit))).all()
    roles = await _uploader_roles(db, [f for f, _, _, _ in rows])
    return await pseudonyms.in_star(db, star_id, StarFilesOut(
        files=[
            StarFileListItem(
                id=f.id,
                name=f.name,
                mime=f.mime,
                size=f.size,
                video=f.video or None,
                channel_id=f.channel_id,
                message_id=f.message_id,
                uploader=_user_out(u) if u else None,
                uploader_name=None if u else author,
                created_at=f.created_at,
                can_delete=_can_delete(f, message_kind, star, me, current_user.id, roles),
            )
            for f, u, message_kind, author in rows
        ],
        used_bytes=await _used(db, star_id),
        quota_bytes=_quota(await db.get(User, star.owner_id)),
        total=total,
    ))


class DeleteFilesIn(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=100)


class DeleteFilesOut(BaseModel):
    deleted: list[str]
    used_bytes: int


@router.post("/{star_id}/files/delete", response_model=DeleteFilesOut)
async def delete_files(star_id: str, body: DeleteFilesIn, current_user: CurrentUser, db: Db):
    """«Удалить» в разделе «Файлы»: файл уходит вместе с сообщением, в котором его отправили
    (и с ответами в его ветке) — как «Удалить» на самом сообщении.

    Удаляются только те из списка, на которые есть права; если прав нет ни на один — 403.
    """
    star, me = await _load_membership(db, star_id, current_user.id)
    closed = await meeting_privacy.hidden_file_ids(db, star_id, current_user.id)
    ids = [fid for fid in dict.fromkeys(body.ids) if fid not in closed]
    hidden = await room_chat.hidden_rooms(db, star, me)
    shared = await shares.shared_channel_ids(db, star_id)
    rows = (
        await db.execute(
            select(StarFile, StarMessage)
            .join(StarMessage, StarMessage.id == StarFile.message_id)
            .where(StarFile.id.in_(ids))
        )
    ).all()
    visible = [
        (f, m) for f, m in rows
        if (f.star_id == star_id or f.channel_id in shared) and f.channel_id not in hidden
    ]
    if not visible:
        raise HTTPException(status_code=404, detail="Файл не найден")
    roles = await _uploader_roles(db, [f for f, _ in visible])
    allowed = [(f, m) for f, m in visible if _can_delete(f, m.kind, star, me, current_user.id, roles)]
    if not allowed:
        raise HTTPException(status_code=403, detail="Недостаточно прав")

    deleted: list[str] = []
    for f, m in allowed:
        deleted.append(f.id)
        # Файл в ответе ветки, корень которой уже удалили этим же запросом, ушёл каскадом.
        if (await db.execute(select(StarMessage.id).where(StarMessage.id == m.id))).scalar_one_or_none() is None:
            continue
        if m.sender_id != current_user.id:
            await star_audit.record(db, star_id, current_user.id, "message_delete", m.sender_id,
                                    text=(m.text or f"📎 {f.name}")[:200])
        await remove_message(db, star_id, m)
    return DeleteFilesOut(deleted=deleted, used_bytes=await _used(db, star_id))


async def _room_ids(db: AsyncSession, star_id: str) -> set[str]:
    rows = await db.execute(select(StarChannel.id).where(StarChannel.star_id == star_id, StarChannel.kind == "planet"))
    return set(rows.scalars())


# Ссылка на файл для плеера и скачивания прямо на диск: <video> не умеет слать заголовок входа.
LINK_TTL_SEC = 3600


def _link_sig(file_id: str, expires: int) -> str:
    key = hashlib.sha256(f"quazar-star-file-link:{settings.JWT_SECRET}".encode()).digest()
    return hmac.new(key, f"{file_id}:{expires}".encode(), hashlib.sha256).hexdigest()


class StarFileLinkOut(BaseModel):
    url: str
    expires_at: int


async def _readable_file(db: AsyncSession, star_id: str, file_id: str, user_id: str) -> StarFile:
    """Файл, который этот человек может скачать (те же правила, что у самого скачивания)."""
    # Посетитель по гостевой ссылке скачивает файлы из чата своей Комнаты.
    star, me = await _load_viewer(db, star_id, user_id)
    file = (
        await db.execute(select(StarFile).where(StarFile.id == file_id))
    ).scalar_one_or_none()
    # Файл своей Звезды или общего Спутника, подключённого к ней.
    if file and file.star_id != star_id and not await shares.is_shared_into(db, file.channel_id, star_id):
        file = None
    if file and file.channel_id in await room_chat.hidden_rooms(db, star, me):
        file = None
    if file and file.id in await meeting_privacy.hidden_file_ids(db, file.star_id, user_id):
        file = None
    # Посетителю Спутники не видны.
    if file and me.role == "visitor" and file.channel_id not in await _room_ids(db, star_id):
        file = None
    # Не отправленный файл виден только тому, кто его загрузил.
    if not file or (file.message_id is None and file.uploader_id != user_id):
        raise HTTPException(status_code=404, detail="Файл не найден")
    return file


def file_url(star_id: str, file_id: str, ttl: int = LINK_TTL_SEC) -> StarFileLinkOut:
    expires = int(time.time()) + ttl
    return StarFileLinkOut(url=f"/stars/{star_id}/files/{file_id}/raw?e={expires}&s={_link_sig(file_id, expires)}",
                           expires_at=expires)


@router.get("/{star_id}/files/{file_id}/link", response_model=StarFileLinkOut)
async def file_link(star_id: str, file_id: str, current_user: CurrentUser, db: Db):
    """Ссылка на час: по ней файл открывается без входа (для <video> с перемоткой и скачивания)."""
    await _readable_file(db, star_id, file_id, current_user.id)
    return file_url(star_id, file_id)


@router.get("/{star_id}/files/{file_id}/raw")
async def download_by_link(star_id: str, file_id: str, db: Db, e: int = Query(...), s: str = Query(..., max_length=128)):
    if e < time.time() or not hmac.compare_digest(s, _link_sig(file_id, e)):
        raise HTTPException(status_code=403, detail="Ссылка устарела — откройте файл заново")
    file = await db.get(StarFile, file_id)
    if not file or file.star_id != star_id and not await shares.is_shared_into(db, file.channel_id, star_id):
        raise HTTPException(status_code=404, detail="Файл не найден")
    return _file_response(file)


@router.get("/{star_id}/files/{file_id}/thumb")
async def video_thumb(star_id: str, file_id: str, current_user: CurrentUser, db: Db):
    """Обложка видео — тем же, кому доступен сам файл."""
    file = await _readable_file(db, star_id, file_id, current_user.id)
    path = star_files.thumb_path(file.id)
    if not (file.video or {}).get("thumb") or not path.is_file():
        raise HTTPException(status_code=404, detail="Обложки нет")
    return FileResponse(
        path, media_type="image/jpeg",
        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400"},
    )


@router.get("/{star_id}/files/{file_id}")
async def download_file(star_id: str, file_id: str, current_user: CurrentUser, db: Db):
    return _file_response(await _readable_file(db, star_id, file_id, current_user.id))


def _file_response(file: StarFile) -> FileResponse:
    path = star_files.file_path(file.id)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Файл не найден")
    preview = file.mime in star_files.PREVIEW_MIMES
    media = file.mime in star_files.MEDIA_MIMES
    return FileResponse(
        path,
        # Чужой HTML или SVG с нашего адреса не должен открыться как страница.
        media_type=file.mime if preview or media else "application/octet-stream",
        filename=file.name,
        content_disposition_type="inline" if preview or media else "attachment",
        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400"},
    )
