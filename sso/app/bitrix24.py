"""Вход через облачный Битрикс24 (OAuth 2.0 локального приложения портала).

https://<портал>/oauth/authorize/ → наш /bitrix24/callback?code=… →
https://oauth.bitrix.info/oauth/token/ (секрет уходит только туда) → user.current на портале.
Документация: https://apidocs.bitrix24.com/settings/oauth/index.html,
https://apidocs.bitrix24.com/api-reference/user/user-current.html.

Пускаем только активных сотрудников своего портала (у экстранета нет отделов) — те же правила,
что у входа в Квазар (backend/app/core/bitrix24.py).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import urlencode, urlsplit

import httpx

from app.config import settings

TOKEN_URL = "https://oauth.bitrix.info/oauth/token/"
TIMEOUT = 10.0

# Подменяется в тестах.
transport: httpx.AsyncBaseTransport | None = None


class Bitrix24Error(Exception):
    """Б24 не ответил или ответил не так, как ждали."""


class NotEmployee(Bitrix24Error):
    """Учётная запись неактивна, экстранет или чужой портал."""


class NoEmail(Bitrix24Error):
    """В профиле нет почты, а без неё Open WebUI не заведёт пользователя."""


@dataclass(frozen=True)
class Employee:
    id: str
    email: str
    first_name: str | None
    last_name: str | None

    @property
    def name(self) -> str:
        return " ".join(part for part in (self.first_name, self.last_name) if part) or self.email


def portal() -> str:
    """Адрес портала без схемы и слэшей: company.bitrix24.ru."""
    value = re.sub(r"^https?://", "", settings.BITRIX24_PORTAL.strip().lower())
    return value.split("/", 1)[0]


def enabled() -> bool:
    return bool(portal() and settings.BITRIX24_CLIENT_ID and settings.BITRIX24_CLIENT_SECRET)


def redirect_uri() -> str:
    return f"{settings.ISSUER.rstrip('/')}/bitrix24/callback"


def authorize_url(state: str) -> str:
    params = {
        "client_id": settings.BITRIX24_CLIENT_ID,
        "response_type": "code",
        "redirect_uri": redirect_uri(),
        "state": state,
    }
    return f"https://{portal()}/oauth/authorize/?{urlencode(params)}"


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=TIMEOUT, transport=transport, follow_redirects=False)


def _str(value: object) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() else None


async def _exchange_code(code: str) -> dict:
    try:
        async with _client() as client:
            resp = await client.get(TOKEN_URL, params={
                "grant_type": "authorization_code",
                "client_id": settings.BITRIX24_CLIENT_ID,
                "client_secret": settings.BITRIX24_CLIENT_SECRET,
                "code": code,
            })
    except httpx.HTTPError as exc:
        raise Bitrix24Error(f"Б24 не ответил: {type(exc).__name__}") from None
    if resp.status_code != 200:
        raise Bitrix24Error(f"Б24 не выдал токен ({resp.status_code})")
    try:
        data = resp.json()
    except ValueError:
        raise Bitrix24Error("Б24 ответил не JSON") from None
    if not isinstance(data, dict) or not isinstance(data.get("access_token"), str) or not data["access_token"]:
        raise Bitrix24Error("В ответе Б24 нет токена")
    return data


def _endpoint(token: dict) -> str:
    """REST-адрес портала из ответа на токен — только если это наш портал."""
    endpoint = token.get("client_endpoint")
    if not isinstance(endpoint, str):
        raise Bitrix24Error("В ответе Б24 нет адреса портала")
    parts = urlsplit(endpoint)
    if parts.scheme != "https" or parts.username or parts.port or (parts.hostname or "") != portal():
        raise NotEmployee("Вход с чужого портала Битрикс24")
    return f"https://{portal()}/rest/"


async def employee_from_code(code: str) -> Employee:
    token = await _exchange_code(code)
    endpoint = _endpoint(token)
    try:
        async with _client() as client:
            resp = await client.post(f"{endpoint}user.current", json={"auth": token["access_token"]})
    except httpx.HTTPError as exc:
        raise Bitrix24Error(f"Б24 не ответил: {type(exc).__name__}") from None
    if resp.status_code != 200:
        raise Bitrix24Error(f"Б24 не отдал профиль ({resp.status_code})")
    try:
        body = resp.json()
    except ValueError:
        raise Bitrix24Error("Б24 ответил не JSON") from None
    data = body.get("result") if isinstance(body, dict) else None
    if not isinstance(data, dict):
        raise Bitrix24Error("В ответе Б24 нет профиля")
    subject = data.get("ID")
    if not isinstance(subject, (str, int)) or not str(subject).isdigit():
        raise Bitrix24Error("В профиле Б24 нет ID")
    if data.get("ACTIVE") not in (True, "Y", "1", 1):
        raise NotEmployee("Учётная запись Б24 отключена")
    departments = data.get("UF_DEPARTMENT")
    if not isinstance(departments, list) or not [d for d in departments if d not in (None, "", 0, "0")]:
        raise NotEmployee("Экстранет: нет отдела")
    email = _str(data.get("EMAIL"))
    if not email or "@" not in email:
        raise NoEmail("В профиле Б24 нет почты")
    return Employee(id=str(subject), email=email.lower(),
                    first_name=_str(data.get("NAME")), last_name=_str(data.get("LAST_NAME")))
