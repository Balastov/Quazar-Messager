"""Вход через облачный Битрикс24 компании (OAuth 2.0 локального приложения портала).

Путь: https://<портал>/oauth/authorize/ → наш /api/auth/bitrix24/callback?code=… →
https://oauth.bitrix.info/oauth/token/ (client_secret уходит только туда) → user.current на портале.
Документация: https://apidocs.bitrix24.com/settings/oauth/index.html,
https://apidocs.bitrix24.com/api-reference/user/user-current.html. Права приложения: «Пользователи» (user).

Пускаем только сотрудников своего портала: адрес REST из ответа на токен должен быть нашим
порталом, учётная запись активна и состоит хотя бы в одном отделе (у экстранета отделов нет).
PKCE Битрикс24 не поддерживает — от подмены защищает state и одноразовый код (живёт 30 секунд).
"""

from __future__ import annotations

import re
from urllib.parse import urlencode, urlsplit

import httpx

from app.core.config import settings
from app.core.oauth_common import Profile, ProviderError

TOKEN_URL = "https://oauth.bitrix.info/oauth/token/"
TIMEOUT = 10.0
MAX_AVATAR = 3 * 1024 * 1024
# Фото сотрудников облачного Б24 лежат на CDN вида cdn-ru.bitrix24.ru или на самом портале.
_CDN_HOST = re.compile(r"^([a-z0-9-]+\.)*bitrix24\.[a-z]{2,6}$")

# Подменяется в тестах.
transport: httpx.AsyncBaseTransport | None = None


class Bitrix24Error(ProviderError):
    """Битрикс24 не ответил или ответил не так, как ждали."""


class NotEmployee(Bitrix24Error):
    """Учётная запись неактивна, экстранет или чужой портал — в Квазар через Б24 не пускаем."""

    code = "not_employee"


def portal() -> str:
    """Адрес портала без схемы и слэшей: company.bitrix24.ru."""
    value = settings.BITRIX24_PORTAL.strip().lower()
    value = re.sub(r"^https?://", "", value)
    return value.split("/", 1)[0]


def enabled() -> bool:
    return bool(portal() and settings.BITRIX24_CLIENT_ID and settings.BITRIX24_CLIENT_SECRET)


def redirect_uri() -> str:
    return f"{settings.PUBLIC_URL.rstrip('/')}/api/auth/bitrix24/callback"


def authorize_url(state: str, verifier: str) -> str:
    del verifier  # PKCE у Б24 нет.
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


def _endpoint(token: dict) -> str:
    """REST-адрес портала из ответа на токен — только если это наш портал."""
    endpoint = token.get("client_endpoint")
    if not isinstance(endpoint, str):
        raise Bitrix24Error("В ответе Б24 нет адреса портала")
    parts = urlsplit(endpoint)
    if parts.scheme != "https" or parts.username or parts.port or (parts.hostname or "") != portal():
        raise NotEmployee("Вход с чужого портала Битрикс24")
    return f"https://{portal()}/rest/"


async def exchange_code(code: str) -> dict:
    try:
        async with _client() as client:
            resp = await client.get(
                TOKEN_URL,
                params={
                    "grant_type": "authorization_code",
                    "client_id": settings.BITRIX24_CLIENT_ID,
                    "client_secret": settings.BITRIX24_CLIENT_SECRET,
                    "code": code,
                },
            )
    except httpx.HTTPError as exc:
        raise Bitrix24Error(f"Б24 не ответил: {type(exc).__name__}") from None
    if resp.status_code != 200:
        raise Bitrix24Error(f"Б24 не выдал токен ({resp.status_code})")
    data = resp.json()
    if not isinstance(data, dict) or not isinstance(data.get("access_token"), str) or not data["access_token"]:
        raise Bitrix24Error("В ответе Б24 нет токена")
    return data


def _phone(data: dict) -> str | None:
    for key in ("PERSONAL_MOBILE", "WORK_PHONE", "PERSONAL_PHONE"):
        if value := _str(data.get(key)):
            return value
    return None


async def fetch_profile(token: dict) -> Profile:
    endpoint = _endpoint(token)
    try:
        async with _client() as client:
            resp = await client.post(f"{endpoint}user.current", json={"auth": token["access_token"]})
    except httpx.HTTPError as exc:
        raise Bitrix24Error(f"Б24 не ответил: {type(exc).__name__}") from None
    if resp.status_code != 200:
        raise Bitrix24Error(f"Б24 не отдал профиль ({resp.status_code})")
    data = resp.json().get("result") if isinstance(resp.json(), dict) else None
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
    return Profile(
        id=str(subject),
        # Логина у Б24 в профиле нет: ник предложим из почты, в настройках подпишем почтой.
        login=email.split("@", 1)[0] if email else None,
        email=email,
        first_name=_str(data.get("NAME")),
        last_name=_str(data.get("LAST_NAME")),
        phone=_phone(data),
        # Номер в Б24 вписывает сам сотрудник или администратор, кодом его никто не подтверждал.
        phone_confirmed=False,
        avatar_id=_str(data.get("PERSONAL_PHOTO")),
    )


async def profile_from_code(code: str, verifier: str) -> Profile:
    del verifier
    return await fetch_profile(await exchange_code(code))


def _avatar_allowed(url: str) -> bool:
    parts = urlsplit(url)
    host = parts.hostname or ""
    return (parts.scheme == "https" and not parts.username and not parts.port
            and (host == portal() or bool(_CDN_HOST.fullmatch(host))))


async def fetch_avatar(url: str) -> bytes | None:
    """Фото сотрудника (до 3 МБ) или None. Качаем только с портала и CDN Битрикс24."""
    if not _avatar_allowed(url):
        return None
    try:
        async with _client() as client:
            resp = await client.get(url)
    except httpx.HTTPError:
        return None
    if resp.status_code != 200 or len(resp.content) > MAX_AVATAR:
        return None
    return resp.content
