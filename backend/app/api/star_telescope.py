import asyncio
import json
from dataclasses import dataclass
from time import time
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import telescope
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.star import Star, StarMember
from app.models.telescope import TelescopeChat
from app.models.user import User

router = APIRouter(prefix="/stars/{star_id}/telescope", tags=["telescope"])
CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]
ChatId = Annotated[str, Path(pattern=r"^[a-zA-Z0-9_-]{1,128}$")]
_sessions: dict[tuple[str, str, str], telescope.Session] = {}
_sending: set[tuple[str, str]] = set()
_signing_in: set[tuple[str, str, str]] = set()


@dataclass(frozen=True)
class Access:
    star_id: str
    user_id: str
    device_id: str
    account: telescope.Account

    @property
    def key(self) -> tuple[str, str, str]:
        return self.star_id, self.user_id, self.device_id


async def check_access(star_id: str, user: CurrentUser, request: Request, response: Response, db: Db) -> Access:
    row = (
        await db.execute(
            select(Star.kind)
            .join(StarMember, StarMember.star_id == Star.id)
            .where(Star.id == star_id, StarMember.user_id == user.id)
        )
    ).scalar_one_or_none()
    account = telescope.account_for(star_id, row or "", user.username)
    if not account:
        raise HTTPException(404, "Телескоп недоступен.")
    response.headers["Cache-Control"] = "no-store"
    return Access(star_id, user.id, request.state.device_session_id, account)


PilotAccess = Annotated[Access, Depends(check_access)]


def session_for(access: Access) -> telescope.Session:
    session = _sessions.get(access.key)
    if not session or session.expires_at <= time():
        _sessions.pop(access.key, None)
        raise HTTPException(409, "Войдите в Open WebUI заново.")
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
    if not isinstance(password, str) or not 1 <= len(password) <= 1024:
        raise HTTPException(422, "Введите пароль Open WebUI.")
    if access.key in _signing_in:
        raise HTTPException(409, "Вход уже выполняется.")

    _signing_in.add(access.key)
    try:
        await db.commit()
        data = await telescope.call("/api/v1/auths/signin", method="POST",
                                    payload={"email": access.account.owui_email, "password": password})
        token = data.get("token")
        user_id = data.get("id")
        email = data.get("email")
        if not token or not user_id:
            raise HTTPException(409, "Open WebUI не выдал сессию. Проверьте способ входа на стенде.")
        if not isinstance(email, str) or email.casefold() != access.account.owui_email.casefold() or (
            access.account.owui_user_id and user_id != access.account.owui_user_id
        ):
            raise HTTPException(403, "Аккаунт Open WebUI не совпадает с привязкой.")
        now = time()
        for key, old in list(_sessions.items()):
            if old.expires_at <= now:
                _sessions.pop(key, None)
        expiry = data.get("expires_at")
        _sessions[access.key] = telescope.Session(user_id, token, min(now + 4 * 3600, expiry or float("inf")))
    finally:
        _signing_in.discard(access.key)
    return {"connected": True}


@router.get("/session")
async def read_session(access: PilotAccess):
    session = _sessions.get(access.key)
    config = telescope.pilot_config()
    return {"connected": bool(session and session.expires_at > time()), "model": config.demo_model.requested_label}


@router.delete("/session", status_code=204)
async def sign_out(access: PilotAccess):
    _sessions.pop(access.key, None)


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
async def list_chats(access: PilotAccess, db: Db, page: Annotated[int, Query(ge=1)] = 1, browse: bool = False):
    session = session_for(access)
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
            return {"id": chat_id, "title": data["title"], "linked": True}

        rows = await asyncio.gather(*(summary(chat_id) for chat_id in ids[:page_size]))
        return {"chats": [row for row in rows if row], "has_more": len(ids) > page_size}

    linked_ids = set(await db.scalars(query))
    await db.commit()
    data = await telescope.call("/api/v1/chats/list", token=session.token,
                                params={"page": page, "include_pinned": True, "include_folders": True})
    return {"chats": [{"id": item["id"], "title": item["title"], "linked": item["id"] in linked_ids}
                      for item in data], "has_more": len(data) == 60}


@router.put("/chats/{chat_id}/link", status_code=204)
async def link_chat(chat_id: ChatId, access: PilotAccess, db: Db):
    session = session_for(access)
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
    messages = [
        {"id": message["id"], "role": message["role"], "text": message["content"]}
        for message in chain
        if message.get("role") in ("user", "assistant") and isinstance(message.get("content"), str)
    ]
    last = chain[-1] if chain else {}
    return {"id": data["id"], "title": data["title"], "messages": messages, "parent_id": last.get("id"),
            "can_send": bool(data.get("write_access") and last.get("role") == "assistant"
                             and last.get("done") is not False and not telescope.has_pending_tool(last))}


@router.get("/chats/{chat_id}")
async def read_chat(chat_id: ChatId, access: PilotAccess, db: Db):
    session = session_for(access)
    await require_link(chat_id, access, session, db)
    return display_chat(await owned_chat(chat_id, session))


class SendMessage(BaseModel):
    text: str = Field(min_length=1, max_length=16000)
    parent_id: str = Field(min_length=1, max_length=128)


@router.post("/chats/{chat_id}/messages")
async def send_message(chat_id: ChatId, body: SendMessage, access: PilotAccess, db: Db):
    session = session_for(access)
    await require_link(chat_id, access, session, db)
    key = session.user_id, chat_id
    if key in _sending:
        raise HTTPException(409, "В этой переписке уже готовится ответ.")
    _sending.add(key)
    try:
        async with asyncio.timeout(52):
            data = await owned_chat(chat_id, session)
            current = display_chat(data)
            if not current["can_send"] or current["parent_id"] != body.parent_id:
                raise HTTPException(409, "Переписка изменилась или ответ ещё готовится. Откройте её заново.")
            text = body.text.strip()
            if not text:
                raise HTTPException(422, "Введите сообщение.")
            config = telescope.pilot_config()
            models = await telescope.call("/api/models", token=session.token)
            model = telescope.selected_model(models["data"], config.demo_model)
            response_id = str(uuid4())
            message = {"id": str(uuid4()), "parentId": body.parent_id, "role": "user",
                       "content": text, "timestamp": int(time())}
            result = await telescope.call("/api/chat/completions", method="POST", token=session.token, payload={
                "stream": False,
                "model": model,
                "chat_id": chat_id,
                "parent_id": body.parent_id,
                "id": response_id,
                "user_message": message,
                "messages": [{"role": item["role"], "content": item["text"]} for item in current["messages"]]
                            + [{"role": "user", "content": text}],
            })
            updated = display_chat(await owned_chat(chat_id, session))
            if result.get("error") or not any(item["id"] == response_id and item["text"] for item in updated["messages"]):
                raise HTTPException(502, "Ответ не подтверждён Open WebUI. Проверьте переписку перед повтором.")
            return updated
    except TimeoutError:
        raise HTTPException(504, "Open WebUI ещё не подтвердил ответ. Обновите переписку перед повтором.") from None
    finally:
        _sending.discard(key)
