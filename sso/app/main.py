"""Шлюз входа Б24 → OIDC: Open WebUI входит «через Битрикс24», без аккаунта в Квазаре.

Путь (docs/B24-SSO.md):
OWUI → GET /authorize → портал Б24 (логин и пароль Б24) → GET /bitrix24/callback →
OWUI получает одноразовый код → POST /token (id_token RS256 + access_token) → GET /userinfo.

sub в токенах — ID сотрудника в Б24, тот же, что в привязке Квазара (user_identities, bitrix24):
так OWUI и Квазар понимают, что это один человек. Шлюз не заводит учётных записей и ничего не
хранит о людях, кроме кодов и токенов на минуты. Коды и токены — случайные 32 байта, в хранилище
только их SHA-256.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import html
import logging
import re
import secrets
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import parse_qs, unquote, urlencode, urlsplit, urlunsplit

import jwt
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response

from app import bitrix24
from app.config import settings
from app.keys import signing_key
from app.store import Store, make_store

log = logging.getLogger("sso")

# Сколько ждём возвращения человека с портала Б24.
REQUEST_TTL = 600
CODE_TTL = 120
ACCESS_TOKEN_TTL = 600
ID_TOKEN_TTL = 300
MAX_FORM_BYTES = 8192
SCOPES = ("openid", "email", "profile")

_CHALLENGE = re.compile(r"^[A-Za-z0-9_-]{43,128}$")
_VERIFIER = re.compile(r"^[A-Za-z0-9._~-]{43,128}$")

app = FastAPI(title="Quazar SSO (Битрикс24)", docs_url=None, redoc_url=None, openapi_url=None)
store: Store = make_store(settings.REDIS_URL)


@dataclass(frozen=True)
class Client:
    id: str
    secret: str
    redirect_uris: tuple[str, ...]


def clients() -> dict[str, Client]:
    """Клиенты из настроек. Пока один — Open WebUI; без id, секрета или адресов возврата — никого."""
    uris = tuple(u.strip() for u in settings.OWUI_REDIRECT_URIS.split(",") if u.strip())
    if not (settings.OWUI_CLIENT_ID and settings.OWUI_CLIENT_SECRET and uris):
        return {}
    return {settings.OWUI_CLIENT_ID: Client(settings.OWUI_CLIENT_ID, settings.OWUI_CLIENT_SECRET, uris)}


def issuer() -> str:
    return settings.ISSUER.rstrip("/")


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _page(title: str, text: str, status: int) -> HTMLResponse:
    body = f"""<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(title)}</title>
<style>body{{font-family:system-ui,sans-serif;background:#0b1020;color:#e8ecf5;display:flex;min-height:100vh;
margin:0;align-items:center;justify-content:center}}main{{max-width:28rem;padding:2rem;text-align:center}}
h1{{font-size:1.25rem}}p{{color:#aab3c5;line-height:1.5}}</style></head>
<body><main><h1>{html.escape(title)}</h1><p>{html.escape(text)}</p></main></body></html>"""
    return HTMLResponse(body, status_code=status, headers={"Cache-Control": "no-store"})


def _with_params(uri: str, params: dict[str, str]) -> str:
    parts = urlsplit(uri)
    query = parts.query + ("&" if parts.query else "") + urlencode(params)
    return urlunsplit((parts.scheme, parts.netloc, parts.path, query, parts.fragment))


def _back(uri: str, params: dict[str, str | None]) -> RedirectResponse:
    clean = {k: v for k, v in params.items() if v is not None}
    return RedirectResponse(_with_params(uri, clean), status_code=302, headers={"Cache-Control": "no-store"})


def _oauth_error(status: int, error: str, **headers: str) -> JSONResponse:
    return JSONResponse({"error": error}, status_code=status,
                        headers={"Cache-Control": "no-store", "Pragma": "no-cache", **headers})


@app.get("/healthz")
async def healthz():
    return {"ok": True}


@app.get("/.well-known/openid-configuration")
async def discovery():
    base = issuer()
    return {
        "issuer": base,
        "authorization_endpoint": f"{base}/authorize",
        "token_endpoint": f"{base}/token",
        "userinfo_endpoint": f"{base}/userinfo",
        "jwks_uri": f"{base}/jwks",
        "introspection_endpoint": f"{base}/introspect",
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code"],
        "subject_types_supported": ["public"],
        "id_token_signing_alg_values_supported": ["RS256"],
        "scopes_supported": list(SCOPES),
        "token_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
        "introspection_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
        "code_challenge_methods_supported": ["S256"],
        "claims_supported": ["sub", "iss", "aud", "exp", "iat", "auth_time", "nonce",
                             "email", "name", "given_name", "family_name"],
    }


@app.get("/jwks")
async def jwks():
    return JSONResponse({"keys": [signing_key().public_jwk]}, headers={"Cache-Control": "public, max-age=300"})


@app.get("/authorize")
async def authorize(request: Request):
    q = request.query_params
    known = clients()
    if not known or not bitrix24.enabled():
        return _page("Вход через Битрикс24 не настроен", "Обратитесь к администратору.", 404)
    client = known.get(q.get("client_id", ""))
    redirect_uri = q.get("redirect_uri", "")
    # Адрес возврата — точное совпадение строки, иначе это открытый редирект: ошибку показываем здесь.
    if not client or redirect_uri not in client.redirect_uris:
        return _page("Неизвестное приложение", "Адрес входа неверный. Начните вход заново из приложения.", 400)
    state = q.get("state")
    scopes = q.get("scope", "").split()
    if q.get("response_type") != "code":
        return _back(redirect_uri, {"error": "unsupported_response_type", "state": state})
    if "openid" not in scopes:
        return _back(redirect_uri, {"error": "invalid_scope", "state": state})
    challenge, method = q.get("code_challenge"), q.get("code_challenge_method")
    if challenge is not None and (method != "S256" or not _CHALLENGE.fullmatch(challenge)):
        return _back(redirect_uri, {"error": "invalid_request", "state": state})
    nonce = q.get("nonce")
    if nonce is not None and len(nonce) > 256:
        return _back(redirect_uri, {"error": "invalid_request", "state": state})

    ours = secrets.token_urlsafe(32)
    await store.put(f"req:{_hash(ours)}", {
        "client_id": client.id,
        "redirect_uri": redirect_uri,
        "state": state,
        "nonce": nonce,
        "challenge": challenge,
        "scope": " ".join(s for s in SCOPES if s in scopes),
    }, REQUEST_TTL)
    return RedirectResponse(bitrix24.authorize_url(ours), status_code=302, headers={"Cache-Control": "no-store"})


@app.get("/bitrix24/callback")
async def bitrix24_callback(request: Request):
    q = request.query_params
    ours = q.get("state", "")
    pending = await store.take(f"req:{_hash(ours)}") if ours else None
    if not pending:
        return _page("Ссылка входа устарела", "Вернитесь в приложение и нажмите «Войти через Битрикс24» ещё раз.", 400)
    client = clients().get(pending["client_id"])
    if not client or pending["redirect_uri"] not in client.redirect_uris:
        return _page("Неизвестное приложение", "Начните вход заново из приложения.", 400)
    back = pending["redirect_uri"]
    code = q.get("code")
    if q.get("error") or not code:
        return _back(back, {"error": "access_denied", "state": pending["state"]})
    try:
        employee = await bitrix24.employee_from_code(code)
    except bitrix24.NotEmployee as exc:
        log.info("Б24: отказ во входе: %s", exc)
        return _page("Вход только для сотрудников", "Через Битрикс24 входят только активные сотрудники компании.", 403)
    except bitrix24.NoEmail:
        return _page("В профиле Битрикс24 нет почты",
                     "Попросите администратора Битрикс24 указать вашу рабочую почту и войдите снова.", 403)
    except bitrix24.Bitrix24Error as exc:
        log.warning("Б24: вход не удался: %s", exc)
        return _page("Битрикс24 не ответил", "Попробуйте войти ещё раз через минуту.", 502)

    our_code = secrets.token_urlsafe(32)
    await store.put(f"code:{_hash(our_code)}", {
        **{k: pending[k] for k in ("client_id", "redirect_uri", "nonce", "challenge", "scope")},
        "sub": employee.id,
        "email": employee.email,
        "name": employee.name,
        "given_name": employee.first_name,
        "family_name": employee.last_name,
        "auth_time": int(time.time()),
    }, CODE_TTL)
    log.info("Б24: сотрудник %s вошёл в %s", employee.id, client.id)
    return _back(back, {"code": our_code, "state": pending["state"], "iss": issuer()})


async def _form(request: Request) -> dict[str, str | None] | None:
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/x-www-form-urlencoded":
        return None
    raw = await request.body()
    if len(raw) > MAX_FORM_BYTES:
        return None
    try:
        form = parse_qs(raw.decode(), keep_blank_values=True, max_num_fields=20)
    except (UnicodeDecodeError, ValueError):
        return None
    out: dict[str, str | None] = {}
    for name, values in form.items():
        if len(values) != 1:  # RFC 6749: параметр не повторяется
            return None
        out[name] = values[0]
    return out


def _authenticate(request: Request, form: dict[str, str | None]) -> Client | None:
    """client_secret_basic (id и секрет url-кодированы, RFC 6749 §2.3.1) или client_secret_post."""
    client_id = secret = None
    scheme, _, value = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() == "basic" and value:
        try:
            decoded = base64.b64decode(value.strip(), validate=True).decode()
        except (ValueError, UnicodeDecodeError):
            return None
        raw_id, sep, raw_secret = decoded.partition(":")
        if not sep:
            return None
        client_id, secret = unquote(raw_id), unquote(raw_secret)
    else:
        client_id, secret = form.get("client_id"), form.get("client_secret")
    client = clients().get(client_id or "")
    if not client or not secret or not hmac.compare_digest(client.secret.encode(), secret.encode()):
        return None
    return client


def _pkce_ok(verifier: str | None, challenge: str | None) -> bool:
    if challenge is None:
        return verifier is None
    if not verifier or not _VERIFIER.fullmatch(verifier):
        return False
    digest = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return hmac.compare_digest(digest, challenge)


def _profile_claims(record: dict[str, Any], scope: str) -> dict[str, Any]:
    claims: dict[str, Any] = {}
    scopes = scope.split()
    if "email" in scopes:
        claims["email"] = record["email"]
    if "profile" in scopes:
        claims["name"] = record["name"]
        for key in ("given_name", "family_name"):
            if record.get(key):
                claims[key] = record[key]
    return claims


@app.post("/token")
async def token(request: Request):
    if not clients():
        return _oauth_error(404, "invalid_client")
    form = await _form(request)
    if form is None:
        return _oauth_error(400, "invalid_request")
    client = _authenticate(request, form)
    if not client:
        return _oauth_error(401, "invalid_client", **{"WWW-Authenticate": 'Basic realm="sso"'})
    if form.get("grant_type") != "authorization_code":
        return _oauth_error(400, "unsupported_grant_type")
    code, redirect_uri = form.get("code"), form.get("redirect_uri")
    if not code or not redirect_uri:
        return _oauth_error(400, "invalid_request")

    code_hash = _hash(code)
    record = await store.take(f"code:{code_hash}")
    if record is None:
        # Код уже обменяли — значит, его перехватили: отзываем выданный по нему токен.
        issued = await store.take(f"codetok:{code_hash}")
        if issued:
            await store.delete(f"at:{issued['token_hash']}")
            log.warning("Повторный обмен кода: токен отозван")
        return _oauth_error(400, "invalid_grant")
    if (record["client_id"] != client.id or record["redirect_uri"] != redirect_uri
            or not _pkce_ok(form.get("code_verifier"), record.get("challenge"))):
        return _oauth_error(400, "invalid_grant")

    now = int(time.time())
    access_token = secrets.token_urlsafe(32)
    token_hash = _hash(access_token)
    await store.put(f"at:{token_hash}", {
        "client_id": client.id, "sub": record["sub"], "scope": record["scope"],
        "iat": now, "exp": now + ACCESS_TOKEN_TTL,
        **{k: record.get(k) for k in ("email", "name", "given_name", "family_name")},
    }, ACCESS_TOKEN_TTL)
    await store.put(f"codetok:{code_hash}", {"token_hash": token_hash}, ACCESS_TOKEN_TTL)

    key = signing_key()
    claims = {
        "iss": issuer(), "sub": record["sub"], "aud": client.id,
        "iat": now, "exp": now + ID_TOKEN_TTL, "auth_time": record["auth_time"],
        **_profile_claims(record, record["scope"]),
    }
    if record.get("nonce") is not None:
        claims["nonce"] = record["nonce"]
    id_token = jwt.encode(claims, key.private_key, algorithm="RS256", headers={"kid": key.kid})
    return JSONResponse({
        "access_token": access_token,
        "token_type": "Bearer",
        "expires_in": ACCESS_TOKEN_TTL,
        "id_token": id_token,
        "scope": record["scope"],
    }, headers={"Cache-Control": "no-store", "Pragma": "no-cache"})


async def _bearer(request: Request) -> dict[str, Any] | None:
    scheme, _, value = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not value.strip():
        return None
    record = await store.get(f"at:{_hash(value.strip())}")
    if not record or record["exp"] <= time.time() or record["client_id"] not in clients():
        return None
    return record


@app.api_route("/userinfo", methods=["GET", "POST"])
async def userinfo(request: Request):
    record = await _bearer(request)
    if not record:
        return _oauth_error(401, "invalid_token", **{"WWW-Authenticate": 'Bearer error="invalid_token"'})
    return JSONResponse({"sub": record["sub"], **_profile_claims(record, record["scope"])},
                        headers={"Cache-Control": "no-store"})


@app.post("/introspect")
async def introspect(request: Request):
    """RFC 7662: Open WebUI проверяет, какому клиенту выдан токен (token exchange)."""
    form = await _form(request)
    if form is None:
        return _oauth_error(400, "invalid_request")
    if not _authenticate(request, form):
        return _oauth_error(401, "invalid_client", **{"WWW-Authenticate": 'Basic realm="sso"'})
    value = form.get("token") or ""
    record = await store.get(f"at:{_hash(value)}") if value else None
    if not record or record["exp"] <= time.time() or record["client_id"] not in clients():
        return JSONResponse({"active": False}, headers={"Cache-Control": "no-store"})
    return JSONResponse({
        "active": True, "iss": issuer(), "client_id": record["client_id"], "sub": record["sub"],
        "scope": record["scope"], "token_type": "Bearer", "iat": record["iat"], "exp": record["exp"],
    }, headers={"Cache-Control": "no-store"})


@app.get("/", include_in_schema=False)
async def root() -> Response:
    return _page("Вход через Битрикс24", "Сервис входа для приложений компании. Откройте нужное приложение.", 200)
