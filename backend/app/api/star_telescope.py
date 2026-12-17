import asyncio
import json
import math
import re
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass, replace
from datetime import datetime
from time import time
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.device_pairing import client_ip
from app.core import cluster, secret_box, telescope, telescope_files, telescope_questions, telescope_results
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.device_pairing import rate_limit
from app.models.star import Star, StarMember
from app.models.telescope import TelescopeAccount, TelescopeChat, TelescopeFolder, TelescopeWaitPhrase
from app.models.user import User
from app.models.device import DeviceSession

FOLDER_ID = re.compile(r"[a-zA-Z0-9_-]{1,128}")
router = APIRouter(prefix="/stars/{star_id}/telescope", tags=["telescope"])
CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]
ChatId = Annotated[str, Path(pattern=r"^[a-zA-Z0-9_-]{1,128}$")]
_sessions: dict[tuple[str, str, str], telescope.Session] = {}


def _seal_shared(session: telescope.Session) -> dict:
    return {"sealed": secret_box.seal(json.dumps(asdict(session)))}


def _open_shared(data: dict) -> telescope.Session:
    return telescope.Session(**json.loads(secret_box.open_sealed(data["sealed"]) or "null"))


# Вход без «Запомнить меня» — общий для копий backend (токен OWUI зашифрован), ключ "звезда|человек|устройство".
# Запомненный вход и так поднимается из базы на каждом запросе.
_shared: cluster.Replicated[telescope.Session] = cluster.Replicated(
    "telescope_sessions", dump=_seal_shared, load=_open_shared
)


def _shared_key(key: tuple[str, str, str]) -> str:
    return "|".join(key)


def _cached(key: tuple[str, str, str]) -> telescope.Session | None:
    session = _sessions.get(key)
    if session is None:
        session = _shared.get(_shared_key(key))
        if session is not None:
            _sessions[key] = session
    return session


async def _share(key: tuple[str, str, str], session: telescope.Session | None) -> None:
    if cluster.enabled():
        await _shared.put(_shared_key(key), session)


@dataclass(frozen=True)
class Access:
    star_id: str
    user_id: str
    device_id: str
    account: telescope.Account
    expires_at: float = float("inf")

    @property
    def key(self) -> tuple[str, str, str]:
        return self.star_id, self.user_id, self.device_id


async def check_access(star_id: str, user: CurrentUser, request: Request, response: Response, db: Db):
    row = (
        await db.execute(
            select(Star.kind)
            .join(StarMember, StarMember.star_id == Star.id)
            .where(Star.id == star_id, StarMember.user_id == user.id)
        )
    ).scalar_one_or_none()
    account = await telescope.account_for(db, star_id, row or "", user.id)
    if not account:
        raise HTTPException(404, "Телескоп недоступен.")
    response.headers["Cache-Control"] = "no-store"
    device = await db.get(DeviceSession, request.state.device_session_id)
    if not device or device.user_id != user.id or device.revoked_at or device.expires_at.timestamp() <= time():
        raise HTTPException(401, "Сессия Квазара завершена.")
    access = Access(star_id, user.id, device.id, account, device.expires_at.timestamp())
    await restore_remembered(access, device, getattr(user, "sessions_revoked_at", None), db)
    try:
        yield access
    except telescope.SessionRejected:
        # OWUI отозвал или истёк токен раньше нашего срока: забываем вход, чтобы Телескоп
        # сразу показал форму входа, а не ошибку на каждом запросе.
        await db.rollback()
        await forget_session(access, db)
        raise


async def account_row(access: Access, db: AsyncSession) -> TelescopeAccount | None:
    row = await db.get(TelescopeAccount, (access.star_id, access.account.owui_email.casefold()))
    return row if row is not None and row.user_id == access.user_id else None


async def restore_remembered(access: Access, device: DeviceSession, revoked_at: datetime | None,
                             db: AsyncSession) -> None:
    """«Запомнить меня» общий для аккаунта: вход с одного устройства работает на всех устройствах Квазара."""
    row = await account_row(access, db)
    revoked = revoked_at.timestamp() if revoked_at else None
    data = restore_session(access, row.remembered_session if row else None, revoked)
    if data is None and device.telescope_session:
        # Вход, запомненный до привязки к аккаунту, лежит на устройстве: переносим его на аккаунт.
        data = restore_session(access, device.telescope_session, revoked, legacy=True)
        device.telescope_session = None
        if data is not None and row is not None:
            data["last_used"] = None
        else:
            await db.commit()
    if data is not None and row is not None:
        await touch_remembered(access, row, data, db)


def restore_session(access: Access, sealed: str | None, revoked_after: float | None = None,
                    legacy: bool = False) -> dict | None:
    """Поднять запомненный вход из базы. Возвращает расшифрованные данные, если вход действителен."""
    cached = _sessions.get(access.key)
    if cached and cached.remembered:
        _sessions.pop(access.key, None)
    if not sealed:
        return None
    try:
        data = json.loads(secret_box.open_sealed(sealed) or "null")
        if not isinstance(data, dict) or data.get("scope") != session_scope(access, legacy):
            return None
        expiry = data["expires_at"]
        if not isinstance(expiry, (int, float)) or not math.isfinite(expiry) or expiry <= time():
            return None
        if not isinstance(data.get("token"), str) or not data["token"] or not isinstance(data.get("user_id"), str):
            return None
        if access.account.owui_user_id and data["user_id"] != access.account.owui_user_id:
            return None
        # «Завершить другие сеансы» в Квазаре закрывает и запомненный вход в OWUI. Старый вход с устройства
        # пережил такое завершение вместе со своим сеансом Квазара, поэтому для него проверка не нужна.
        signed_in_at = data.get("signed_in_at")
        if revoked_after is not None and not legacy and (
            not isinstance(signed_in_at, (int, float)) or signed_in_at < revoked_after
        ):
            return None
        # Входы, запомненные до появления срока неактивности, считаем использованными сейчас.
        last_used = data.get("last_used")
        if not isinstance(last_used, (int, float)) or not math.isfinite(last_used):
            last_used = time()
            data["last_used"] = None
        session = telescope.Session(data["user_id"], data["token"], expiry, True, min(last_used, time()),
                                    signed_in_at if isinstance(signed_in_at, (int, float)) else time())
        if session.deadline() <= time():
            return None
        _sessions[access.key] = session
        return data
    except (ValueError, KeyError, TypeError):
        return None


def session_scope(access: Access, legacy: bool = False) -> list[str]:
    config = telescope.pilot_config()
    holder = access.device_id if legacy else "account"
    return [access.star_id, access.user_id, holder, access.account.owui_email, config.owui_base_url]


def seal_session(access: Access, session: telescope.Session) -> str:
    return secret_box.seal(json.dumps({
        "scope": session_scope(access),
        "user_id": session.user_id, "token": session.token, "expires_at": session.expires_at,
        "last_used": session.last_used, "signed_in_at": session.signed_in_at,
    }))


async def touch_remembered(access: Access, row: TelescopeAccount, data: dict, db: AsyncSession) -> None:
    """Каждое обращение к Телескопу продлевает запомненный вход; в базу пишем не чаще раза в час."""
    now = time()
    last_used = data.get("last_used")
    if isinstance(last_used, (int, float)) and now - last_used < telescope.TOUCH_INTERVAL:
        return
    session = replace(_sessions[access.key], last_used=now)
    _sessions[access.key] = session
    row.remembered_session = seal_session(access, session)
    await db.commit()


async def forget_session(access: Access, db: AsyncSession) -> None:
    """Выход из OWUI в Телескопе завершает вход на всех устройствах аккаунта."""
    for key in [key for key in _sessions if key[:2] == access.key[:2]]:
        _sessions.pop(key, None)
    for shared in [k for k in _shared.keys() if k.startswith(_shared_key(access.key[:2]) + "|")]:
        await _shared.delete(shared)
    changed = False
    row = await account_row(access, db)
    if row is not None and row.remembered_session:
        row.remembered_session = None
        changed = True
    device = await db.get(DeviceSession, access.device_id)
    if device and device.user_id == access.user_id and device.telescope_session:
        device.telescope_session = None
        changed = True
    if changed:
        await db.commit()


PilotAccess = Annotated[Access, Depends(check_access)]


async def session_for(access: Access) -> telescope.Session:
    session = _cached(access.key)
    now = time()
    if not session or min(session.deadline(), access.expires_at) <= now:
        _sessions.pop(access.key, None)
        if session and not session.remembered:
            await _share(access.key, None)
        raise HTTPException(409, "Войдите в Open WebUI заново.")
    if not session.remembered:
        shared = _shared.get(_shared_key(access.key))
        session = replace(session, last_used=now)
        _sessions[access.key] = session
        # Срок неактивности общий: другим копиям сообщаем не чаще раза в TOUCH_INTERVAL.
        if shared is not None and now - shared.last_used >= telescope.TOUCH_INTERVAL:
            await _share(access.key, session)
    return session


@router.post("/session")
async def sign_in(access: PilotAccess, request: Request, db: Db):
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 8192:
            raise HTTPException(413, "Слишком длинный запрос.")
        raw.extend(chunk)
    try:
        body = json.loads(raw)
    except ValueError:
        raise HTTPException(422, "Введите пароль Open WebUI.") from None
    password = body.get("password") if isinstance(body, dict) else None
    remember = body.get("remember", False) if isinstance(body, dict) else False
    if not isinstance(remember, bool):
        raise HTTPException(422, "Некорректное значение «Запомнить меня».")
    if not isinstance(password, str) or not 1 <= len(password) <= 1024:
        raise HTTPException(422, "Введите пароль Open WebUI.")
    # Пароль OWUI проходит через Квазар: не даём перебирать его через Телескоп.
    await rate_limit(db, "telescope-signin-ip", client_ip(request), limit=20)
    await telescope.check_signin_lock(db, access.user_id)

    signing_in = "telescope-signin:" + _shared_key(access.key)
    if not await cluster.claim(signing_in, 120):
        raise HTTPException(409, "Вход уже выполняется.")
    try:
        await db.commit()
        try:
            data = await telescope.call("/api/v1/auths/signin", method="POST",
                                        payload={"email": access.account.owui_email, "password": password})
        except telescope.WrongPassword:
            raise await telescope.signin_failed(db, access.user_id) from None
        token = data.get("token")
        user_id = data.get("id")
        email = data.get("email")
        if not isinstance(token, str) or not token or not isinstance(user_id, str) or not user_id:
            raise HTTPException(409, "Open WebUI не выдал сессию. Проверьте способ входа на стенде.")
        if not isinstance(email, str) or email.casefold() != access.account.owui_email.casefold() or (
            access.account.owui_user_id and user_id != access.account.owui_user_id
        ):
            raise HTTPException(403, "Аккаунт Open WebUI не совпадает с привязкой.")
        now = time()
        for key, old in list(_sessions.items()):
            if old.deadline() <= now:
                _sessions.pop(key, None)
        expiry = data.get("expires_at")
        if expiry is None:
            expiry = 253402300799.0
        if not isinstance(expiry, (int, float)) or not math.isfinite(expiry) or expiry <= now:
            raise HTTPException(409, "Open WebUI выдал истёкшую сессию. Войдите заново.")
        device = await db.get(DeviceSession, access.device_id)
        if not device or device.user_id != access.user_id or device.revoked_at or device.expires_at.timestamp() <= now:
            raise HTTPException(401, "Сессия Квазара завершена.")
        row = await account_row(access, db)
        if remember and row is None:
            raise HTTPException(409, "Привязка аккаунта Open WebUI не найдена. Обновите страницу.")
        session = telescope.Session(user_id, token, expiry, remember, now, now)
        device.telescope_session = None
        if row is not None:
            row.remembered_session = seal_session(access, session) if remember else None
        await telescope.signin_succeeded(db, access.user_id)
        await db.commit()
        _sessions[access.key] = session
        await _share(access.key, None if remember else session)
    finally:
        await cluster.release(signing_in)
    return {"connected": True}


@router.get("/session")
async def read_session(access: PilotAccess):
    session = _cached(access.key)
    config = telescope.pilot_config()
    return {"connected": bool(session and min(session.deadline(), access.expires_at) > time()),
            "model": config.demo_model.requested_label}


@router.delete("/session", status_code=204)
async def sign_out(access: PilotAccess, db: Db):
    await forget_session(access, db)


@router.get("/models")
async def list_models(access: PilotAccess):
    session = await session_for(access)
    data = await telescope.call("/api/models", token=session.token)
    models = data.get("data") if isinstance(data, dict) else None
    if not isinstance(models, list):
        raise HTTPException(502, "Open WebUI вернул список моделей в неподдерживаемом формате.")
    return [
        {"id": model["id"], "name": model.get("name") or model["id"], "owned_by": model.get("owned_by")}
        for model in models
        if isinstance(model, dict) and isinstance(model.get("id"), str) and model["id"]
    ]


@router.get("/phrases")
async def wait_phrases(access: PilotAccess, db: Db) -> list[str]:
    """Фразы, которые сменяют друг друга, пока ИИ готовит ответ (справочник «Чёрной дыры»)."""
    return list(await db.scalars(select(TelescopeWaitPhrase.text).order_by(TelescopeWaitPhrase.id)))


def link_key(access: Access, session: telescope.Session, chat_id: str) -> dict[str, str]:
    return dict(star_id=access.star_id, user_id=access.user_id, owui_user_id=session.user_id, chat_id=chat_id)


async def owned_chat(chat_id: str, session: telescope.Session) -> dict:
    try:
        data = await telescope.call(f"/api/v1/chats/{chat_id}", token=session.token)
    except HTTPException as exc:
        if exc.status_code in (403, 404):
            raise HTTPException(404, "Переписка недоступна. При необходимости войдите в OWUI заново.") from None
        raise
    if not isinstance(data, dict) or data.get("user_id") != session.user_id:
        raise HTTPException(404, "Переписка недоступна.")
    return data


@router.get("/chats")
async def list_chats(
    access: PilotAccess, db: Db, page: Annotated[int, Query(ge=1)] = 1, browse: bool = False,
    folder_id: Annotated[str | None, Query(pattern=r"^[a-zA-Z0-9_-]{1,128}$")] = None,
):
    session = await session_for(access)
    query = select(TelescopeChat.chat_id).where(
        TelescopeChat.star_id == access.star_id,
        TelescopeChat.user_id == access.user_id,
        TelescopeChat.owui_user_id == session.user_id,
    )
    if not browse:
        page_size = 12
        ids = (await db.scalars(query.order_by(TelescopeChat.chat_id).offset((page - 1) * page_size)
                                .limit(page_size + 1))).all()
        await db.commit()
        async def summary(chat_id: str) -> dict | None:
            try:
                data = await owned_chat(chat_id, session)
            except HTTPException as exc:
                if exc.status_code != 404:
                    raise
                return None
            return {"id": chat_id, "title": data["title"], "linked": True, "folder_id": data.get("folder_id")}

        rows = await asyncio.gather(*(summary(chat_id) for chat_id in ids[:page_size]))
        return {"chats": [row for row in rows if row], "has_more": len(ids) > page_size}

    linked_ids = set(await db.scalars(query))
    await db.commit()
    if folder_id:
        if not any(folder["id"] == folder_id for folder in await own_folders(session)):
            raise HTTPException(404, "Папка недоступна.")
        data = await telescope.call(f"/api/v1/chats/folder/{folder_id}/list", token=session.token, params={"page": page})
        page_size = 10
    else:
        data = await telescope.call("/api/v1/chats/list", token=session.token,
                                    params={"page": page, "include_pinned": True, "include_folders": True})
        page_size = 60
    return {"chats": [{"id": item["id"], "title": item["title"], "linked": item["id"] in linked_ids,
                       "folder_id": folder_id} for item in data], "has_more": len(data) == page_size}


async def own_folders(session: telescope.Session) -> list[dict]:
    try:
        data = await telescope.call("/api/v1/folders/", token=session.token)
    except HTTPException as exc:
        # У некоторых аккаунтов OWUI выключены папки. Их чаты остаются доступны.
        if exc.status_code in (403, 404):
            return []
        raise
    if not isinstance(data, list):
        raise HTTPException(502, "Open WebUI вернул список папок в неподдерживаемом формате.")
    return [
        {"id": folder["id"], "name": folder["name"], "parent_id": folder.get("parent_id")}
        for folder in data
        if folder.get("user_id") == session.user_id
    ]


def folder_link_key(access: Access, session: telescope.Session, folder_id: str) -> dict[str, str]:
    return dict(star_id=access.star_id, user_id=access.user_id, owui_user_id=session.user_id, folder_id=folder_id)


@router.get("/folders")
async def list_folders(access: PilotAccess, db: Db):
    session = await session_for(access)
    linked = set(await db.scalars(select(TelescopeFolder.folder_id).where(
        TelescopeFolder.star_id == access.star_id,
        TelescopeFolder.user_id == access.user_id,
        TelescopeFolder.owui_user_id == session.user_id,
    )))
    await db.commit()
    # linked — папку создали в Телескопе: её видно, даже пока в ней нет подключённых чатов.
    return [{**folder, "linked": folder["id"] in linked} for folder in await own_folders(session)]


FolderId = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")]


class CreateFolder(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    parent_id: FolderId | None = None


@router.post("/folders", status_code=201)
async def create_folder(body: CreateFolder, access: PilotAccess, db: Db):
    session = await session_for(access)
    await db.commit()
    name = " ".join(body.name.split())
    if not name:
        raise HTTPException(422, "Введите название папки.")
    folders = await own_folders(session)
    if body.parent_id and not any(folder["id"] == body.parent_id for folder in folders):
        raise HTTPException(404, "Папка недоступна.")
    if any(folder["name"].casefold() == name.casefold() and folder.get("parent_id") == body.parent_id
           for folder in folders):
        raise HTTPException(409, "Папка с таким названием уже есть.")
    try:
        data = await telescope.call("/api/v1/folders/", method="POST", token=session.token,
                                    payload={"name": name, "parent_id": body.parent_id})
    except HTTPException as exc:
        if exc.status_code == 403:
            raise HTTPException(403, "В вашем Open WebUI нельзя создавать папки.") from None
        raise
    folder_id = data.get("id") if isinstance(data, dict) else None
    if not isinstance(folder_id, str) or not FOLDER_ID.fullmatch(folder_id) or data.get("user_id") != session.user_id:
        raise HTTPException(502, "Open WebUI не подтвердил создание папки.")
    await db.execute(insert(TelescopeFolder).values(**folder_link_key(access, session, folder_id))
                     .on_conflict_do_nothing())
    await db.commit()
    return {"id": folder_id, "name": data.get("name") or name, "parent_id": data.get("parent_id"), "linked": True}


@router.put("/chats/{chat_id}/link", status_code=204)
async def link_chat(chat_id: ChatId, access: PilotAccess, db: Db):
    session = await session_for(access)
    await db.commit()
    await owned_chat(chat_id, session)
    await db.execute(insert(TelescopeChat).values(**link_key(access, session, chat_id)).on_conflict_do_nothing())
    await db.commit()


async def require_link(chat_id: str, access: Access, session: telescope.Session, db: AsyncSession) -> None:
    if not await db.get(TelescopeChat, link_key(access, session, chat_id)):
        raise HTTPException(404, "Подключите переписку к Телескопу.")
    await db.commit()


def display_chat(data: dict) -> dict:
    chain = telescope.active_history(data["chat"])
    messages = []
    for message in chain:
        if message.get("role") not in ("user", "assistant"):
            continue
        results = telescope_results.word_results(message)
        text = message.get("content")
        if not isinstance(text, str) and not results:
            continue
        names = {result["name"] for result in results}
        messages.append({
            "id": message["id"], "role": message["role"], "text": text if isinstance(text, str) else "",
            "model": message.get("model") if message["role"] == "assistant"
                     and isinstance(message.get("model"), str) else None,
            "files": [file["name"] for file in (message.get("files") or [])
                      if isinstance(file, dict) and isinstance(file.get("name"), str) and file["name"] not in names],
            "results": results,
        })
    last = chain[-1] if chain else {}
    pending = telescope.pending_tool_calls(last)
    waiting_for_answer = any(
        call.get("name") == "ask_user" and call.get("status") != "in_progress"
        for message in chain if message.get("role") == "assistant"
        for call in telescope.pending_tool_calls(message)
    )
    question = telescope_questions.pending_question(chain) if waiting_for_answer else None
    waiting_for_approval = any(call.get("status") in {"pending", "requires_approval"} for call in pending)
    generating = bool(last.get("role") == "assistant" and last.get("done") is False
                      and not last.get("error") and not waiting_for_approval and not waiting_for_answer)
    return {"id": data["id"], "title": data["title"], "folder_id": data.get("folder_id"),
            "messages": messages, "parent_id": last.get("id"),
            "question": question, "generating": generating, "generation_failed": bool(last.get("error")),
            "can_send": bool(data.get("write_access") and last.get("role") == "assistant"
                             and last.get("done") is not False and not pending and not waiting_for_answer)}


@router.get("/chats/{chat_id}")
async def read_chat(chat_id: ChatId, access: PilotAccess, db: Db):
    session = await session_for(access)
    await require_link(chat_id, access, session, db)
    return display_chat(await owned_chat(chat_id, session))


@router.get("/chats/{chat_id}/messages/{message_id}/results/{file_id}/download")
async def download_result(chat_id: ChatId, message_id: ChatId, file_id: ChatId, access: PilotAccess, db: Db):
    session = await session_for(access)
    await require_link(chat_id, access, session, db)
    data = await owned_chat(chat_id, session)
    message = next((item for item in telescope.active_history(data["chat"]) if item["id"] == message_id), {})
    if not any(result["id"] == file_id for result in telescope_results.word_results(message)):
        raise HTTPException(404, "Документ недоступен.")
    return await telescope_results.download(file_id, session)


@router.post("/chats/{chat_id}/files", status_code=201)
async def upload_file(
    chat_id: ChatId, access: PilotAccess, db: Db, request: Request,
    x_quazar_filename: Annotated[str, Header(min_length=1, max_length=4096)],
):
    session = await session_for(access)
    await require_link(chat_id, access, session, db)
    if not (await owned_chat(chat_id, session)).get("write_access"):
        raise HTTPException(403, "В этой переписке нельзя добавлять вложения.")
    scope = telescope_files.FileScope(**link_key(access, session, chat_id))
    return await telescope_files.upload(request, x_quazar_filename, scope, session.token)


ReceiptToken = Annotated[str, Field(min_length=1, max_length=8192)]


class FileStatusRequest(BaseModel):
    receipt: ReceiptToken


@router.post("/chats/{chat_id}/files/status")
async def file_status(chat_id: ChatId, body: FileStatusRequest, access: PilotAccess, db: Db):
    session = await session_for(access)
    await require_link(chat_id, access, session, db)
    scope = telescope_files.FileScope(**link_key(access, session, chat_id))
    receipt = telescope_files.read_receipt(body.receipt, scope)
    return {"status": await telescope_files.status(receipt, session.token)}


class SendMessage(BaseModel):
    text: str = Field(min_length=1, max_length=16000)
    parent_id: str = Field(min_length=1, max_length=128)
    model_id: str | None = Field(default=None, min_length=1, max_length=512)
    attachments: list[ReceiptToken] = Field(default_factory=list, max_length=telescope_files.MAX_ATTACHMENTS)


async def resolve_model(session: telescope.Session, model_id: str | None) -> str:
    models = await telescope.call("/api/models", token=session.token)
    available_models = models.get("data") if isinstance(models, dict) else None
    if not isinstance(available_models, list):
        raise HTTPException(502, "Open WebUI вернул список моделей в неподдерживаемом формате.")
    if model_id:
        return telescope.user_selected_model(available_models, model_id)
    return telescope.selected_model(available_models, telescope.pilot_config().demo_model)


@asynccontextmanager
async def chat_mutation(session: telescope.Session, chat_id: str):
    key = f"telescope-send:{session.user_id}:{chat_id}"
    if not await cluster.claim(key, 120):
        raise HTTPException(409, "В этой переписке уже готовится ответ.")
    try:
        async with asyncio.timeout(52):
            yield
    except TimeoutError:
        raise HTTPException(504, "Open WebUI ещё не подтвердил ответ. Обновите переписку перед повтором.") from None
    finally:
        await cluster.release(key)


@router.post("/chats/{chat_id}/messages")
async def send_message(chat_id: ChatId, body: SendMessage, access: PilotAccess, db: Db):
    session = await session_for(access)
    await require_link(chat_id, access, session, db)
    async with chat_mutation(session, chat_id):
        data = await owned_chat(chat_id, session)
        current = display_chat(data)
        if current["question"]:
            raise HTTPException(409, "Сначала ответьте на вопрос модели в карточке.")
        if not current["can_send"] or current["parent_id"] != body.parent_id:
            raise HTTPException(409, "Переписка изменилась или ответ ещё готовится. Откройте её заново.")
        text = body.text.strip()
        if not text:
            raise HTTPException(422, "Введите сообщение.")
        scope = telescope_files.FileScope(**link_key(access, session, chat_id))
        receipts = [telescope_files.read_receipt(token, scope) for token in body.attachments]
        if len({receipt.file_id for receipt in receipts}) != len(receipts):
            raise HTTPException(422, "Уберите повторяющиеся вложения.")
        statuses = await asyncio.gather(*(telescope_files.status(receipt, session.token) for receipt in receipts))
        if any(status != "ready" for status in statuses):
            raise HTTPException(409, "Не все вложения готовы. Дождитесь обработки или уберите файл с ошибкой.")
        files = [receipt.reference() for receipt in receipts]
        model = await resolve_model(session, body.model_id)
        response_id = str(uuid4())
        message = {"id": str(uuid4()), "parentId": body.parent_id, "role": "user",
                   "content": text, "timestamp": int(time())}
        if files:
            message["files"] = files
        async with telescope.chat_session(session) as session_id:
            result = await telescope.call("/api/chat/completions", method="POST", token=session.token, payload={
                "stream": True,
                "session_id": session_id,
                "params": {"function_calling": "native"},
                "model": model,
                "chat_id": chat_id,
                "parent_id": body.parent_id,
                "id": response_id,
                "user_message": message,
                **({"files": files} if files else {}),
                "messages": [{"role": item["role"], "content": item["text"]} for item in current["messages"]]
                            + [{"role": "user", "content": text}],
            })
        updated = display_chat(await owned_chat(chat_id, session))
        if (isinstance(result, dict) and result.get("error")) or updated["parent_id"] != response_id:
            raise HTTPException(502, "Ответ не подтверждён Open WebUI. Проверьте переписку перед повтором.")
        return updated


# Как в меню «Перегенерировать» OWUI: просто ещё раз, подробнее или короче.
REGENERATE_PROMPTS = {
    "retry": None,
    "details": "Перепиши свой предыдущий ответ подробнее: добавь деталей, пояснений и примеров.",
    "concise": "Перепиши свой предыдущий ответ короче: оставь главное, без лишних подробностей.",
}


class Regenerate(BaseModel):
    message_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")
    mode: Literal["retry", "details", "concise"] = "retry"
    model_id: str | None = Field(default=None, min_length=1, max_length=512)


@router.post("/chats/{chat_id}/regenerate")
async def regenerate(chat_id: ChatId, body: Regenerate, access: PilotAccess, db: Db):
    """Новый вариант последнего ответа: OWUI добавляет его рядом со старым (ветка) и делает текущим."""
    session = await session_for(access)
    await require_link(chat_id, access, session, db)
    async with chat_mutation(session, chat_id):
        data = await owned_chat(chat_id, session)
        chain = telescope.active_history(data["chat"])
        current = display_chat(data)
        last = chain[-1] if chain else {}
        if current["question"]:
            raise HTTPException(409, "Сначала ответьте на вопрос модели в карточке.")
        if (not data.get("write_access") or last.get("id") != body.message_id or last.get("role") != "assistant"
                or current["generating"] or telescope.pending_tool_calls(last)):
            raise HTTPException(409, "Перегенерировать можно только последний готовый ответ. Обновите переписку.")
        question = chain[-2] if len(chain) > 1 else {}
        if question.get("role") != "user" or question.get("id") != last.get("parentId"):
            raise HTTPException(409, "Не найден вопрос к этому ответу. Обновите переписку.")
        model = await resolve_model(session, body.model_id or last.get("model"))
        prompt = REGENERATE_PROMPTS[body.mode]
        earlier = [{"role": item["role"], "content": item["text"]} for item in current["messages"][:-1]]
        if prompt:
            earlier.append({"role": "assistant", "content": last.get("content") or ""})
        response_id = str(uuid4())
        user_message = {key: question[key] for key in ("id", "parentId", "role", "content", "files", "timestamp")
                        if key in question}
        async with telescope.chat_session(session) as session_id:
            result = await telescope.call("/api/chat/completions", method="POST", token=session.token, payload={
                "stream": True,
                "session_id": session_id,
                "params": {"function_calling": "native"},
                "model": model,
                "chat_id": chat_id,
                "parent_id": question.get("parentId"),
                "id": response_id,
                "user_message": user_message,
                # Свежий OWUI сам берёт переписку из базы и дописывает просьбу после старого ответа.
                **({"regeneration_prompt": prompt, "regeneration_message_id": body.message_id} if prompt else {}),
                "messages": earlier,
            })
        updated = display_chat(await owned_chat(chat_id, session))
        if (isinstance(result, dict) and result.get("error")) or updated["parent_id"] != response_id:
            raise HTTPException(502, "Новый ответ не подтверждён Open WebUI. Обновите переписку перед повтором.")
        return updated


class AnswerQuestion(BaseModel):
    message_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")
    call_id: str = Field(min_length=1, max_length=256)
    answers: dict[str, telescope_questions.Answer] = Field(min_length=1, max_length=3)


@router.post("/chats/{chat_id}/questions/answer")
async def answer_question(chat_id: ChatId, body: AnswerQuestion, access: PilotAccess, db: Db):
    session = await session_for(access)
    await require_link(chat_id, access, session, db)
    async with chat_mutation(session, chat_id):
        data = await owned_chat(chat_id, session)
        if not data.get("write_access"):
            raise HTTPException(403, "В этой переписке нельзя ответить на вопрос.")
        prompt = telescope_questions.pending_question(telescope.active_history(data["chat"]))
        if not prompt or (prompt.message_id, prompt.call_id) != (body.message_id, body.call_id):
            raise HTTPException(409, "Вопрос уже закрыт или изменился. Обновите переписку.")
        answers = telescope_questions.resolve_answers(prompt, body.answers)
        await telescope.call(
            f"/api/v1/chats/{chat_id}/messages/{body.message_id}/resolve",
            method="POST", token=session.token,
            payload={"action": "answer", "call_id": body.call_id, "answers": answers},
        )
        return display_chat(await owned_chat(chat_id, session))


class CreateChat(BaseModel):
    text: str = Field(min_length=1, max_length=16000)
    model_id: str | None = Field(default=None, min_length=1, max_length=512)
    folder_id: FolderId | None = None


@router.post("/chats", status_code=201)
async def create_chat(body: CreateChat, access: PilotAccess, db: Db):
    """Новый чат: OWUI сам создаёт переписку по первому сообщению (parent_id: null) и придумывает название."""
    session = await session_for(access)
    await db.commit()
    text = body.text.strip()
    if not text:
        raise HTTPException(422, "Введите сообщение.")
    async with chat_mutation(session, "new"):
        if body.folder_id and not any(folder["id"] == body.folder_id for folder in await own_folders(session)):
            raise HTTPException(404, "Папка недоступна.")
        model = await resolve_model(session, body.model_id)
        response_id = str(uuid4())
        message = {"id": str(uuid4()), "parentId": None, "role": "user", "content": text, "timestamp": int(time())}
        async with telescope.chat_session(session) as session_id:
            result = await telescope.call("/api/chat/completions", method="POST", token=session.token, payload={
                "stream": True,
                "session_id": session_id,
                "params": {"function_calling": "native"},
                "model": model,
                "parent_id": None,
                "id": response_id,
                "user_message": message,
                "folder_id": body.folder_id,
                "background_tasks": {"title_generation": True},
                "messages": [{"role": "user", "content": text}],
            })
        chat_id = result.get("chat_id") if isinstance(result, dict) else None
        if not isinstance(chat_id, str) or not FOLDER_ID.fullmatch(chat_id) or result.get("error"):
            raise HTTPException(502, "Open WebUI не создал переписку. Проверьте список чатов в OWUI перед повтором.")
        created = display_chat(await owned_chat(chat_id, session))
        if created["parent_id"] != response_id:
            raise HTTPException(502, "Ответ не подтверждён Open WebUI. Проверьте переписку перед повтором.")
        await db.execute(insert(TelescopeChat).values(**link_key(access, session, chat_id)).on_conflict_do_nothing())
        await db.commit()
        return created
