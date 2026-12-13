"""Настройки тестового «Телескопа» и контракт Open WebUI."""

import logging
import time
from datetime import datetime, timedelta, timezone
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

import httpx
import socketio
from fastapi import HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.star import Star
from app.models.telescope import TelescopeAccount, TelescopeSignInLock
from app.models.user import User

log = logging.getLogger(__name__)


# Вход OWUI живёт, пока Телескопом пользуются: 20 дней с последнего обращения.
IDLE_TTL = 20 * 24 * 3600
# Запомненный вход переписываем в базе не чаще раза в час, а не на каждый запрос.
TOUCH_INTERVAL = 3600


# Неверный пароль OWUI: три попытки без ожидания, дальше 10 минут, 30 минут и 3 часа на каждую.
FREE_SIGNIN_ATTEMPTS = 3
SIGNIN_PENALTIES = ((600, "10 минут"), (1800, "30 минут"), (3 * 3600, "3 часа"))
# Сутки без неверных попыток — счётчик начинается заново.
SIGNIN_FAILURES_RESET = timedelta(days=1)


class Account(BaseModel):
    # Предпочтительно id пользователя Квазара. Имя — для прежних записей: по нему учётка
    # один раз закрепляется за id (bind_accounts), дальше смена имени ни на что не влияет.
    quazar_user_id: str | None = Field(default=None, min_length=1)
    quazar_username: str | None = Field(default=None, min_length=1)
    owui_email: str = Field(min_length=1)
    owui_user_id: str | None = None

    @model_validator(mode="after")
    def _has_quazar_user(self):
        if not self.quazar_user_id and not self.quazar_username:
            raise ValueError("Нужен quazar_user_id или quazar_username")
        return self


class DemoModel(BaseModel):
    requested_label: str = Field(min_length=1)
    owui_model_id: str | None = None


class Config(BaseModel):
    owui_base_url: str
    accounts: list[Account] = Field(min_length=1, max_length=20)
    demo_model: DemoModel


@lru_cache(maxsize=1)
def pilot_config() -> Config | None:
    if not settings.TELESCOPE_STAR_ID or not settings.TELESCOPE_CONFIG_PATH:
        return None
    try:
        config = Config.model_validate_json(Path(settings.TELESCOPE_CONFIG_PATH).read_bytes())
        origin = urlsplit(config.owui_base_url)
        if (
            origin.scheme != "https"
            or not origin.hostname
            or origin.username is not None
            or origin.password is not None
            or origin.path not in ("", "/")
            or origin.query
            or origin.fragment
        ):
            raise ValueError
        for keys in (
            [account.quazar_user_id for account in config.accounts if account.quazar_user_id],
            [account.quazar_username.casefold() for account in config.accounts if account.quazar_username],
            [account.owui_email.casefold() for account in config.accounts],
            [account.owui_user_id for account in config.accounts if account.owui_user_id],
        ):
            if len(keys) != len(set(keys)):
                raise ValueError
        return config
    except (OSError, ValueError):
        log.warning("Невозможно прочитать настройки пилота «Телескоп»")
        return None


async def bind_accounts(db: AsyncSession) -> None:
    """Закрепить учётки из настроек за id пользователей Квазара.

    quazar_user_id в настройках главнее: привязка переписывается. Запись только с именем
    закрепляется один раз — за тем, у кого это имя сейчас; дальше имя не используется.
    """
    config = pilot_config()
    star_id = settings.TELESCOPE_STAR_ID
    if not config or not await db.get(Star, star_id):
        return
    bound = dict((await db.execute(
        select(TelescopeAccount.owui_email, TelescopeAccount.user_id).where(TelescopeAccount.star_id == star_id)
    )).all())
    changed = False
    for account in config.accounts:
        email = account.owui_email.casefold()
        if account.quazar_user_id:
            if bound.get(email) == account.quazar_user_id or not await db.get(User, account.quazar_user_id):
                continue
            user_id = account.quazar_user_id
        elif email in bound:
            continue
        else:
            user_id = await db.scalar(
                select(User.id).where(func.lower(User.username) == account.quazar_username.casefold())
            )
            if not user_id or user_id in bound.values():
                continue
        await db.execute(delete(TelescopeAccount).where(
            TelescopeAccount.star_id == star_id,
            (TelescopeAccount.owui_email == email) | (TelescopeAccount.user_id == user_id),
        ))
        await db.execute(insert(TelescopeAccount)
                         .values(star_id=star_id, owui_email=email, user_id=user_id)
                         .on_conflict_do_nothing())
        bound = {key: value for key, value in bound.items() if value != user_id}
        bound[email] = user_id
        changed = True
        log.info("Телескоп: учётка OWUI закреплена за пользователем %s", user_id)
    if changed:
        await db.commit()


async def account_for(db: AsyncSession, star_id: str, kind: str, user_id: str) -> Account | None:
    if star_id != settings.TELESCOPE_STAR_ID or kind != "work":
        return None
    config = pilot_config()
    if not config:
        return None
    query = select(TelescopeAccount.owui_email).where(
        TelescopeAccount.star_id == star_id, TelescopeAccount.user_id == user_id,
    )
    email = await db.scalar(query)
    if email is None:
        # Пользователь мог зарегистрироваться после старта или его вписали в настройки позже.
        await bind_accounts(db)
        email = await db.scalar(query)
    if email is None:
        return None
    return next((entry for entry in config.accounts if entry.owui_email.casefold() == email), None)


@dataclass(frozen=True)
class Session:
    user_id: str
    token: str = field(repr=False)
    expires_at: float
    remembered: bool = False
    last_used: float = field(default_factory=time.time)
    signed_in_at: float = field(default_factory=time.time)

    def deadline(self) -> float:
        return min(self.expires_at, self.last_used + IDLE_TTL)


class SessionRejected(HTTPException):
    """OWUI больше не принимает токен (истёк или отозван): вход нужно пройти заново."""

    def __init__(self):
        super().__init__(409, "Вход в Open WebUI истёк. Войдите заново.")


def _penalty_detail(message: str, label: str, until: datetime) -> dict:
    # Срок штрафа фронт выделяет фирменным зелёным: отдаём его отдельно от текста.
    return {"message": f"{message} Повторить вход можно через {label}.", "text": message,
            "penalty": label, "retry_at": until.isoformat()}


def _penalty(failures: int) -> tuple[int, str]:
    return SIGNIN_PENALTIES[min(failures - FREE_SIGNIN_ATTEMPTS, len(SIGNIN_PENALTIES) - 1)]


async def check_signin_lock(db: AsyncSession, user_id: str) -> None:
    lock = await db.get(TelescopeSignInLock, user_id)
    now = datetime.now(timezone.utc)
    if lock and lock.locked_until and lock.locked_until > now:
        _, label = _penalty(lock.failures)
        await db.commit()
        raise HTTPException(429, _penalty_detail("Вход в Open WebUI временно закрыт после неверных паролей.",
                                                 label, lock.locked_until))
    await db.commit()


async def signin_failed(db: AsyncSession, user_id: str) -> HTTPException:
    now = datetime.now(timezone.utc)
    lock = await db.get(TelescopeSignInLock, user_id, with_for_update=True)
    if lock is None:
        lock = TelescopeSignInLock(user_id=user_id, failures=0, last_failed_at=now)
        db.add(lock)
    elif now - lock.last_failed_at > SIGNIN_FAILURES_RESET:
        lock.failures = 0
    lock.failures += 1
    lock.last_failed_at = now
    left = FREE_SIGNIN_ATTEMPTS - lock.failures
    if left > 0:
        lock.locked_until = None
        await db.commit()
        return HTTPException(403, f"Неверный пароль Open WebUI. Осталось попыток без ожидания: {left}.")
    seconds, label = _penalty(lock.failures)
    lock.locked_until = now + timedelta(seconds=seconds)
    await db.commit()
    return HTTPException(403, _penalty_detail("Неверный пароль Open WebUI.", label, lock.locked_until))


async def signin_succeeded(db: AsyncSession, user_id: str) -> None:
    await db.execute(delete(TelescopeSignInLock).where(TelescopeSignInLock.user_id == user_id))


class WrongPassword(HTTPException):
    def __init__(self):
        super().__init__(403, "Неверный пароль Open WebUI.")


def http_client(timeout: float) -> httpx.AsyncClient:
    config = pilot_config()
    if not config:
        raise HTTPException(503, "Тестовый Open WebUI не настроен.")
    return httpx.AsyncClient(
        base_url=config.owui_base_url,
        timeout=httpx.Timeout(timeout, connect=5),
        follow_redirects=False,
        trust_env=False,
    )


async def call(path: str, *, method: str = "GET", token: str | None = None, payload=None, params=None, files=None):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    try:
        async with http_client(45 if path == "/api/chat/completions" else 15) as client:
            response = await client.request(method, path, headers=headers, json=payload, params=params, files=files)
    except httpx.RequestError:
        raise HTTPException(502, "Тестовый Open WebUI не ответил.") from None
    if response.status_code == 401 and token:
        raise SessionRejected()
    if path == "/api/v1/auths/signin" and response.status_code in (400, 401, 403):
        raise WrongPassword()
    if response.status_code in (401, 403):
        raise HTTPException(403, "Вход в Open WebUI не подтверждён или доступ закрыт.")
    if response.status_code == 404:
        detail = "Файл не найден в Open WebUI." if path.startswith("/api/v1/files/") else "Переписка не найдена в Open WebUI."
        raise HTTPException(404, detail)
    if response.status_code == 429:
        raise HTTPException(429, "Слишком много запросов в Open WebUI. Попробуйте позже.")
    if response.status_code == 409:
        raise HTTPException(409, "Состояние переписки в Open WebUI изменилось. Обновите её.")
    if files and response.status_code in (400, 413, 415, 422):
        raise HTTPException(422, "Open WebUI не принял файл. Проверьте его формат и размер.")
    if not response.is_success:
        raise HTTPException(502, "Open WebUI не смог выполнить запрос.")
    try:
        return response.json()
    except ValueError:
        raise HTTPException(502, "Open WebUI вернул ответ в неподдерживаемом формате.") from None


def selected_model(models: list[dict], config: DemoModel) -> str:
    def normalize(label: str) -> str:
        return "".join(label.casefold().split())
    if config.owui_model_id:
        matches = {model["id"] for model in models if model.get("id") == config.owui_model_id}
    else:
        expected = normalize(config.requested_label)
        matches = {
            model["id"] for model in models
            if isinstance(model.get("id"), str) and any(
                isinstance(label, str) and normalize(label) == expected
                for label in (model.get("id"), model.get("name"))
            )
        }
    if len(matches) != 1:
        raise HTTPException(409, "Модель демо не найдена однозначно среди ваших моделей Open WebUI.")
    return next(iter(matches))


def user_selected_model(models: list[dict], model_id: str) -> str:
    matches = {
        model["id"] for model in models
        if isinstance(model, dict) and model.get("id") == model_id
    }
    if len(matches) != 1:
        raise HTTPException(422, "Выбранная модель недоступна в вашем Open WebUI.")
    return next(iter(matches))


def active_history(chat: dict) -> list[dict]:
    history = chat.get("history") or {}
    nodes = history.get("messages") or {}
    result = []
    visited = set()
    message_id = history.get("currentId")
    while isinstance(message_id, str) and message_id not in visited and isinstance(nodes.get(message_id), dict):
        visited.add(message_id)
        message = nodes[message_id]
        result.append({**message, "id": message_id})
        message_id = message.get("parentId")
    return result[::-1]


def pending_tool_calls(message: dict) -> list[dict]:
    output = [item for item in (message.get("output") or []) if isinstance(item, dict)]
    resolved = {item.get("call_id") for item in output if item.get("type") == "function_call_output"}
    return [
        item for item in output
        if item.get("type") == "function_call"
        and (item.get("call_id") or item.get("id")) not in resolved
        and item.get("status") in {"pending", "queued", "requires_approval", "in_progress"}
    ]


@asynccontextmanager
async def chat_session(session: Session):
    """Авторизованный Socket.IO ID включает штатные инструменты сохранённого чата OWUI."""
    config = pilot_config()
    if not config:
        raise HTTPException(503, "Тестовый Open WebUI не настроен.")
    socket = socketio.AsyncClient(reconnection=False)
    auth = {"token": session.token}
    try:
        try:
            await socket.connect(
                config.owui_base_url, auth=auth, socketio_path="ws/socket.io",
                transports=["websocket"], wait_timeout=5,
            )
            identity = await socket.call("user-join", {"auth": auth}, timeout=5)
        except socketio.exceptions.SocketIOError:
            raise HTTPException(502, "Не удалось открыть сессию чата Open WebUI.") from None
        sid = socket.get_sid()
        if not sid or not isinstance(identity, dict) or identity.get("id") != session.user_id:
            raise HTTPException(409, "Open WebUI не подтвердил сессию чата. Войдите заново.")
        yield sid
    finally:
        if socket.connected:
            await socket.disconnect()
