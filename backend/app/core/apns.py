"""Уведомления приложения Quazar для iPhone и iPad через Apple Push Notification service (HTTP/2).

Ключ из кабинета разработчика Apple с его номером и номером команды лежит в файле (APNS_KEY_FILE); им сервер
подписывает короткий пропуск (JWT ES256). Нет файла — модуль молчит, как web push без VAPID-ключей.

Заголовок, текст и данные те же, что у Android (app/core/fcm.py). Текста личных сообщений сервер не знает:
его забирает и расшифровывает само приложение (mutable-content). Звонок идёт отдельным адресом PushKit:
он будит приложение, и система показывает экран звонка поверх блокировки.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import time
from dataclasses import dataclass
from typing import Any

import httpx
from jose import jwt

from app.core import fcm
from app.core.config import settings
from app.core.fcm import Outcome

logger = logging.getLogger(__name__)

HOST = "https://api.push.apple.com"
SANDBOX_HOST = "https://api.sandbox.push.apple.com"
# Apple принимает пропуск не старше часа и просит менять его не чаще раза в 20 минут.
PASS_SECONDS = 2400



@dataclass(frozen=True)
class Key:
    private_key: str
    key_id: str
    team_id: str


_key: tuple[str, float, Key | None] | None = None  # (путь, время файла, ключ)
_pass: tuple[Key, float, str] | None = None  # (чей, когда выписан, пропуск)


@dataclass(frozen=True)
class Device:
    """Установленное приложение: адрес уведомлений, адрес звонков и откуда сборка (Xcode — sandbox)."""

    token: str
    voip_token: str | None = None
    sandbox: bool = False


def key() -> Key | None:
    """Ключ из файла; перечитывается, если файл поменяли."""
    global _key
    path = settings.APNS_KEY_FILE.strip()
    if not path:
        return None
    try:
        mtime = os.stat(path).st_mtime
    except OSError:
        return None
    if _key and _key[0] == path and _key[1] == mtime:
        return _key[2]
    parsed: Key | None = None
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        parsed = Key(str(data["key"]), str(data["key_id"]), str(data["team_id"]))
    except (OSError, ValueError, KeyError, TypeError):
        logger.warning("APNS_KEY_FILE is not an Apple push key")
    _key = (path, mtime, parsed)
    return parsed


def configured() -> bool:
    return key() is not None


def reset() -> None:
    """Для тестов: забыть ключ и пропуск."""
    global _key, _pass
    _key = _pass = None


def _provider_pass(mine: Key) -> str:
    global _pass
    now = time.time()
    if _pass and _pass[0] == mine and now - _pass[1] < PASS_SECONDS:
        return _pass[2]
    made = jwt.encode({"iss": mine.team_id, "iat": int(now)}, mine.private_key, algorithm="ES256", headers={"kid": mine.key_id})
    _pass = (mine, now, made)
    return made


def _voip(payload: dict[str, Any]) -> tuple[dict[str, str], dict[str, Any]] | None:
    """Звонок адресом PushKit. Об отмене так не говорим: каждое такое уведомление обязано показать звонок,
    а проснувшееся приложение узнаёт об отмене по живому соединению или по сроку."""
    if payload.get("type") != "incoming_call" or not payload.get("call_id"):
        return None
    data = {"callId": payload.get("call_id"), "chatId": payload.get("chat_id"), "callerId": payload.get("caller_id"),
            "callerName": payload.get("caller_name") or "Собеседник", "video": bool((payload.get("media") or {}).get("video")),
            "endsAt": payload.get("ends_at_ms"), "declineToken": payload.get("decline_token")}
    headers = {"apns-push-type": "voip", "apns-topic": f"{settings.APNS_TOPIC}.voip", "apns-priority": "10",
               "apns-expiration": str(int(time.time()) + fcm._ttl(payload))}
    return headers, {"aps": {}, **{k: v for k, v in data.items() if v is not None}}


def _alert(payload: dict[str, Any]) -> tuple[dict[str, str], dict[str, Any]] | None:
    base = None if payload.get("type") == "call_cancel" else fcm.message_for(payload)
    if not base:
        return None
    data = dict(base["data"])
    aps: dict[str, Any] = {"alert": base["notification"], "sound": "default"}
    headers = {"apns-push-type": "alert", "apns-topic": settings.APNS_TOPIC, "apns-priority": "10",
               "apns-expiration": str(int(time.time()) + fcm._ttl(payload))}
    tag = base["android"]["notification"]["tag"]
    if payload.get("type") in ("chat_message", "star_message") and not payload.get("queue"):
        # Сообщения одной переписки система складывает в стопку.
        aps["thread-id"] = tag
        if payload.get("type") == "chat_message" and payload.get("message_id"):
            data["messageId"] = str(payload["message_id"])
            aps["mutable-content"] = 1
    else:
        # Новое заменяет прежнее. Длиннее 64 байт Apple не принимает.
        headers["apns-collapse-id"] = tag if len(tag.encode()) <= 64 else hashlib.sha256(tag.encode()).hexdigest()
    return headers, {"aps": aps, **data}


def request_for(payload: dict[str, Any], device: Device) -> tuple[str, dict[str, str], dict[str, Any]] | None:
    """(адрес, заголовки, тело) для события сервера. None — не слать."""
    made = _voip(payload) if device.voip_token else None
    token = device.voip_token if made else device.token
    made = made or _alert(payload)
    return (token or device.token, *made) if made else None


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(http2=True, timeout=10)


def _outcome(response: httpx.Response) -> Outcome:
    code = response.status_code
    if code == 200:
        return Outcome(ok=True, status=200)
    try:
        reason = str(response.json().get("reason") or "")
    except (ValueError, AttributeError):
        reason = ""
    if code == 410 or reason in ("BadDeviceToken", "Unregistered", "ExpiredToken"):
        return Outcome(False, code, "Apple больше не знает это устройство: приложение удалили или переустановили", stale=True)
    if code == 403:
        return Outcome(False, code, f"Apple не приняла ключ сервера ({reason})")
    if code in (429, 500, 502, 503, 504):
        return Outcome(False, code, f"Apple временно недоступна ({code}) — попробуйте позже")
    return Outcome(False, code, f"Apple отклонила уведомление ({code} {reason})".replace(" )", ")"))


async def deliver(devices: list[Device], payload: dict[str, Any]) -> list[tuple[str, Outcome]]:
    """Отправить уведомление на устройства; по каждому — адрес, куда слали, и чем кончилось."""
    global _pass
    if not devices:
        return []
    mine = key()
    if not mine:
        return [(d.token, Outcome(False, None, "На сервере нет ключа Apple")) for d in devices]
    requests = [request_for(payload, d) for d in devices]
    if not any(requests):
        return [(d.token, Outcome(False, None, "Это уведомление в приложение не отправляется")) for d in devices]
    try:
        entry = _provider_pass(mine)
    except Exception as exc:  # noqa: BLE001 — например, ключ не читается
        logger.warning("apns key rejected: %s", type(exc).__name__)
        reason = f"Не удалось подписать запрос ключом Apple: {type(exc).__name__}"
        return [(d.token, Outcome(False, None, reason)) for d in devices]
    async with _client() as client:

        async def one(device: Device, request: tuple[str, dict[str, str], dict[str, Any]] | None) -> tuple[str, Outcome]:
            global _pass
            if request is None:
                return device.token, Outcome(False, None, "Это уведомление в приложение не отправляется")
            token, headers, body = request
            try:
                response = await client.post(f"{SANDBOX_HOST if device.sandbox else HOST}/3/device/{token}", json=body,
                                             headers={**headers, "authorization": f"bearer {entry}"})
            except httpx.HTTPError as exc:
                logger.warning("apns send failed: %s", type(exc).__name__)
                return token, Outcome(False, None, f"Нет связи с Apple: {type(exc).__name__}")
            outcome = _outcome(response)
            if response.status_code == 403:
                _pass = None
            if not outcome.ok and not outcome.stale:
                logger.warning("apns rejected: %s", outcome.reason)
            return token, outcome

        return list(await asyncio.gather(*(one(d, r) for d, r in zip(devices, requests))))
