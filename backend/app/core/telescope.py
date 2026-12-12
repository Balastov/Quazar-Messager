"""Настройки тестового «Телескопа» и контракт Open WebUI."""

import logging
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

import httpx
import socketio
from fastapi import HTTPException
from pydantic import BaseModel, Field

from app.core.config import settings

log = logging.getLogger(__name__)


class Account(BaseModel):
    quazar_username: str = Field(min_length=1)
    owui_email: str = Field(min_length=1)
    owui_user_id: str | None = None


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
            [account.quazar_username.casefold() for account in config.accounts],
            [account.owui_email.casefold() for account in config.accounts],
            [account.owui_user_id for account in config.accounts if account.owui_user_id],
        ):
            if len(keys) != len(set(keys)):
                raise ValueError
        return config
    except (OSError, ValueError):
        log.warning("Невозможно прочитать настройки пилота «Телескоп»")
        return None


def account_for(star_id: str, kind: str, username: str) -> Account | None:
    if star_id != settings.TELESCOPE_STAR_ID or kind != "work":
        return None
    config = pilot_config()
    if config:
        return next((entry for entry in config.accounts if entry.quazar_username.casefold() == username.casefold()), None)
    return None


@dataclass(frozen=True)
class Session:
    user_id: str
    token: str = field(repr=False)
    expires_at: float
    remembered: bool = False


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
