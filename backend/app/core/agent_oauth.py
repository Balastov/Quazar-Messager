"""ИИ-агент как коннектор MCP (ChatGPT, Claude): вход по OAuth 2.1 вместо промпта с кодом.

1. Приложение регистрируется само (RFC 7591, POST /mcp/oauth/register): имя и адреса возврата.
   Регистрация ничего не разрешает.
2. Человек на странице /oauth/agent (веб) видит, какое приложение и куда вернёт, выбирает рабочие
   Звёзды и права — как при подключении по промпту — и нажимает «Разрешить» (POST /mcp/oauth/authorize).
3. Приложение меняет код на ключ (POST /mcp/oauth/token, PKCE S256). Ключ — тот же qza.…, что и у
   агента по промпту: подключение видно в Настройки → ИИ-агенты и отключается там же.
   Refresh-токен qzr.… меняет пару ключей; старая пара перестаёт действовать сразу.

Код, ключ и refresh-токен в базе — только SHA-256.
"""
from __future__ import annotations

import base64
import hashlib
import secrets
import time
from datetime import timedelta
from ipaddress import ip_address
from urllib.parse import urlencode, urlsplit

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import agents
from app.core.config import settings
from app.models.agent import AgentClient, AgentCode, AgentGrant
from app.models.user import User

CODE_TTL = timedelta(minutes=2)
MAX_REDIRECTS = 5
# Регистраций с одного адреса за час: регистрация бесплатна, но базу засорять не даём. Claude и ChatGPT
# регистрируются со своих серверов — с немногих адресов на всех людей, поэтому запас большой.
REGISTER_LIMIT = 120
REGISTER_WINDOW = 3600
_registrations: dict[str, list[float]] = {}


# Как приложение подтверждает себя при обмене кода: none — публичное (PKCE), остальные — ещё и секретом.
AUTH_METHODS = ("none", "client_secret_post", "client_secret_basic")


class OAuthError(Exception):
    """Ошибка эндпоинта токенов в формате OAuth: {"error": …, "error_description": …}."""

    def __init__(self, error: str, description: str, status: int = 400):
        super().__init__(description)
        self.error, self.description, self.status = error, description, status


def public_url() -> str:
    return settings.PUBLIC_URL.rstrip("/")


def mcp_url() -> str:
    return public_url() + "/api/mcp"


def metadata() -> dict:
    """RFC 8414: где регистрироваться, куда вести человека и где менять код на ключ."""
    base = public_url()
    return {
        "issuer": base,
        "authorization_endpoint": base + "/oauth/agent",
        "token_endpoint": base + "/api/mcp/oauth/token",
        "registration_endpoint": base + "/api/mcp/oauth/register",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": list(AUTH_METHODS),
        "scopes_supported": list(agents.SCOPES),
        "service_documentation": base + "/help/agents",
    }


def resource_metadata() -> dict:
    """RFC 9728: MCP-сервер Quazar и его сервер авторизации."""
    return {
        "resource": mcp_url(),
        "authorization_servers": [public_url()],
        "scopes_supported": list(agents.SCOPES),
        "bearer_methods_supported": ["header"],
        "resource_name": "Quazar",
        "resource_documentation": public_url() + "/help/agents",
    }


def resource_metadata_url() -> str:
    return public_url() + "/.well-known/oauth-protected-resource/api/mcp"


def valid_redirect(uri: str) -> bool:
    """https на любой адрес или http только на этот компьютер (localhost) — для настольных клиентов."""
    if not isinstance(uri, str) or len(uri) > 512 or any(ch.isspace() for ch in uri):
        return False
    try:
        parts = urlsplit(uri)
    except ValueError:
        return False
    if parts.fragment or not parts.hostname or parts.username or parts.password:
        return False
    if parts.scheme == "https":
        return True
    if parts.scheme != "http":
        return False
    if parts.hostname == "localhost":
        return True
    try:
        return ip_address(parts.hostname).is_loopback
    except ValueError:
        return False


def _limited(ip: str) -> bool:
    moment = time.monotonic()
    recent = [t for t in _registrations.get(ip, []) if moment - t < REGISTER_WINDOW]
    if len(_registrations) > 10_000:
        for key in [k for k, v in _registrations.items() if not v]:
            del _registrations[key]
    if len(recent) >= REGISTER_LIMIT:
        _registrations[ip] = recent
        return True
    _registrations[ip] = recent + [moment]
    return False


async def register(db: AsyncSession, body: dict, ip: str) -> dict:
    """RFC 7591. Ответ — данные приложения; client_secret — только здесь, один раз."""
    if _limited(ip):
        raise OAuthError("invalid_client_metadata", "Too many registrations, try again later", 429)
    uris = body.get("redirect_uris")
    if not isinstance(uris, list) or not uris or len(uris) > MAX_REDIRECTS or not all(valid_redirect(u) for u in uris):
        raise OAuthError("invalid_redirect_uri", "redirect_uris: 1–5 https URLs (or http://localhost)")
    method = body.get("token_endpoint_auth_method", "none")
    if method not in AUTH_METHODS:
        raise OAuthError("invalid_client_metadata", f"token_endpoint_auth_method: one of {', '.join(AUTH_METHODS)}")
    for key, allowed in (("grant_types", {"authorization_code", "refresh_token"}), ("response_types", {"code"})):
        value = body.get(key)
        if value is not None and (not isinstance(value, list) or not set(value) <= allowed):
            raise OAuthError("invalid_client_metadata", f"Unsupported {key}")
    raw_name = body.get("client_name")
    name = " ".join(raw_name.split())[:48] if isinstance(raw_name, str) else ""
    secret = secrets.token_urlsafe(32) if method != "none" else None
    client = AgentClient(name=name or "ИИ-приложение", redirect_uris=list(dict.fromkeys(uris)), created_at=agents.now(),
                         secret_hash=agents.digest(secret) if secret else None)
    db.add(client)
    await db.commit()
    info = {
        "client_id": client.id, "client_name": client.name, "redirect_uris": client.redirect_uris,
        "client_id_issued_at": int(client.created_at.timestamp()), "token_endpoint_auth_method": method,
        "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"],
    }
    if secret:
        info.update(client_secret=secret, client_secret_expires_at=0)
    return info


def _authenticate(client: AgentClient, form: dict[str, str]) -> None:
    """Приложению с секретом без верного секрета ключ не выдаём (секрет — из формы или Basic)."""
    if client.secret_hash and not secrets.compare_digest(client.secret_hash, agents.digest(form.get("client_secret", ""))):
        raise OAuthError("invalid_client", "Client authentication failed", 401)


async def client_for(db: AsyncSession, client_id: str, redirect_uri: str) -> AgentClient:
    """Приложение и его адрес возврата — точное совпадение строки (иначе — открытый редирект)."""
    client = await db.get(AgentClient, client_id) if client_id and len(client_id) <= 36 else None
    if not client or redirect_uri not in client.redirect_uris:
        raise HTTPException(status_code=400, detail="Неизвестное приложение или адрес возврата. "
                                                    "Начните подключение в приложении заново")
    return client


def redirect_host(uri: str) -> str:
    return urlsplit(uri).hostname or uri


async def authorize(db: AsyncSession, user: User, client_id: str, redirect_uri: str, state: str | None,
                    code_challenge: str, star_ids: list[str], scopes: list[str]) -> str:
    """Человек нажал «Разрешить»: одноразовый код на 2 минуты и адрес, куда вернуть браузер."""
    client = await client_for(db, client_id, redirect_uri)
    if user.blocked_at or user.is_official:
        raise HTTPException(status_code=403, detail="Этот аккаунт не может подключать ИИ-агентов")
    allowed = {s.id for s in await agents.work_stars(db, user.id)}
    chosen = [s for s in dict.fromkeys(star_ids) if s in allowed]
    if not chosen:
        raise HTTPException(status_code=422, detail="Выберите хотя бы одну рабочую Звезду")
    code = secrets.token_urlsafe(32)
    db.add(AgentCode(user_id=user.id, code_hash=agents.digest(code), scopes=agents.clean_scopes(scopes),
                     star_ids=chosen, created_at=agents.now(), expires_at=agents.now() + CODE_TTL,
                     client_id=client.id, redirect_uri=redirect_uri, code_challenge=code_challenge))
    await db.commit()
    params = {"code": code, **({"state": state} if state else {}), "iss": public_url()}
    separator = "&" if urlsplit(redirect_uri).query else "?"
    return f"{redirect_uri}{separator}{urlencode(params)}"


def denied_redirect(redirect_uri: str, state: str | None) -> str:
    params = {"error": "access_denied", **({"state": state} if state else {}), "iss": public_url()}
    separator = "&" if urlsplit(redirect_uri).query else "?"
    return f"{redirect_uri}{separator}{urlencode(params)}"


def _s256(verifier: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()


def _tokens(grant: AgentGrant, key: str, refresh: str) -> dict:
    seconds = max(60, int((grant.expires_at - agents.now()).total_seconds()))
    return {"access_token": key, "token_type": "Bearer", "expires_in": seconds, "refresh_token": refresh,
            "scope": " ".join(grant.scopes)}


async def token(db: AsyncSession, form: dict[str, str]) -> dict:
    kind = form.get("grant_type")
    if kind == "authorization_code":
        return await _by_code(db, form)
    if kind == "refresh_token":
        return await _by_refresh(db, form)
    raise OAuthError("unsupported_grant_type", "grant_type: authorization_code or refresh_token")


async def _by_code(db: AsyncSession, form: dict[str, str]) -> dict:
    code, verifier = form.get("code", ""), form.get("code_verifier", "")
    if not code or not (43 <= len(verifier) <= 128):
        raise OAuthError("invalid_request", "code and code_verifier are required")
    row = (await db.execute(
        update(AgentCode)
        .where(AgentCode.code_hash == agents.digest(code), AgentCode.client_id.is_not(None),
               AgentCode.used_at.is_(None), AgentCode.expires_at > agents.now())
        .values(used_at=agents.now())
        .returning(AgentCode.user_id, AgentCode.scopes, AgentCode.star_ids, AgentCode.client_id,
                   AgentCode.redirect_uri, AgentCode.code_challenge)
    )).first()
    if not row:
        await db.rollback()
        raise OAuthError("invalid_grant", "The code is expired, already used or unknown")
    user_id, scopes, star_ids, client_id, redirect_uri, challenge = row
    if (form.get("client_id") and form["client_id"] != client_id) or form.get("redirect_uri", redirect_uri) != redirect_uri \
            or not secrets.compare_digest(_s256(verifier), challenge or ""):
        await db.commit()  # код сгорает и при неверном verifier: подбирать его бессмысленно
        raise OAuthError("invalid_grant", "client_id, redirect_uri or code_verifier does not match")
    user = await db.get(User, user_id)
    client = await db.get(AgentClient, client_id)
    if not user or user.blocked_at or not client:
        await db.rollback()
        raise OAuthError("invalid_grant", "The account is not available")
    try:
        _authenticate(client, form)
    except OAuthError:
        await db.commit()  # код уже сгорел
        raise
    client.last_used_at = agents.now()
    grant, key, refresh = await agents.issue(db, user_id, client.name, scopes, star_ids, client_id=client.id,
                                             via=redirect_host(redirect_uri))
    return _tokens(grant, key, refresh or "")


async def _by_refresh(db: AsyncSession, form: dict[str, str]) -> dict:
    parts = form.get("refresh_token", "").split(".")
    bad = OAuthError("invalid_grant", "The refresh token is not valid: connect Quazar again")
    if len(parts) != 3 or parts[0] != agents.REFRESH_PREFIX:
        raise bad
    grant = await db.get(AgentGrant, parts[1]) if len(parts[1]) <= 36 else None
    if not grant or not grant.refresh_hash or not secrets.compare_digest(grant.refresh_hash, agents.digest(parts[2])):
        raise bad
    if form.get("client_id") and form["client_id"] != grant.client_id:
        raise bad
    client = await db.get(AgentClient, grant.client_id) if grant.client_id else None
    if client:
        _authenticate(client, form)
    moment = agents.now()
    if not agents.alive(grant, await db.get(User, grant.user_id), moment):
        raise bad
    secret, refresh = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    grant.token_hash, grant.refresh_hash = agents.digest(secret), agents.digest(refresh)
    grant.last_used_at = moment
    grant.expires_at = moment + timedelta(days=agents.AGENT_IDLE_DAYS)
    await db.commit()
    return _tokens(grant, f"{agents.TOKEN_PREFIX}.{grant.id}.{secret}", f"{agents.REFRESH_PREFIX}.{grant.id}.{refresh}")


async def pending_clients(db: AsyncSession, ids: set[str]) -> dict[str, AgentClient]:
    if not ids:
        return {}
    return {c.id: c for c in (await db.execute(select(AgentClient).where(AgentClient.id.in_(ids)))).scalars()}


def reset_for_tests() -> None:
    _registrations.clear()
