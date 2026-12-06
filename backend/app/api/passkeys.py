"""Ключи доступа (passkeys, WebAuthn): вход по Face ID, отпечатку или Windows Hello — без звонка и пароля.

Ключ доступа может ещё и хранить ключ переписки: браузер выдаёт секрет расширения PRF только после
биометрии, клиент шифрует им ключ аккаунта и кладёт сюда (key_backup). Сервер видит лишь шифротекст.
Так новый телефон открывает старую переписку одним касанием, без второго устройства и пароля.
"""

import base64
import hashlib
import json
import secrets
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url, generate_challenge
from webauthn.helpers.exceptions import InvalidAuthenticationResponse, InvalidRegistrationResponse
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from app.api.device_pairing import client_ip
from app.core.account_proof import AccountProof, require_account_proof
from app.core.config import settings
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.device_pairing import rate_limit
from app.core.security import create_access_token
from app.models.device import DeviceSession
from app.models.passkey import Passkey, PasskeyChallenge, PasskeyHandoff
from app.models.user import User


def no_cache(response: Response):
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/auth/passkeys", tags=["auth"], dependencies=[Depends(no_cache)])
Db = Annotated[AsyncSession, Depends(get_db)]
Me = Annotated[User, Depends(get_current_user)]

CHALLENGE_TTL = timedelta(minutes=5)
# Только что вошли звонком, кодом или через Яндекс — этот вход и есть подтверждение, второй звонок не просим.
FRESH_SESSION = timedelta(minutes=15)
MAX_PASSKEYS = 10
BACKUP_PREFIX = "PKB1:"
RP_NAME = "Quazar"


def now() -> datetime:
    return datetime.now(timezone.utc)


def rp_id() -> str:
    return settings.PASSKEY_RP_ID or (urlsplit(settings.PUBLIC_URL).hostname or "localhost")


def origins() -> list[str]:
    parts = urlsplit(settings.PUBLIC_URL)
    found = [f"{parts.scheme}://{parts.netloc}"]
    found += [o.strip().rstrip("/") for o in settings.PASSKEY_EXTRA_ORIGINS.split(",") if o.strip()]
    found += [android_origin(h) for h in settings.PASSKEY_ANDROID_CERT_SHA256.split(",") if h.strip()]
    return found


def android_origin(cert_sha256_hex: str) -> str:
    """Так Credential Manager подписывает ответы приложения: base64url SHA-256 сертификата подписи."""
    digest = bytes.fromhex(cert_sha256_hex.strip().replace(":", ""))
    return "android:apk-key-hash:" + base64.urlsafe_b64encode(digest).decode().rstrip("=")


class PasskeyOut(BaseModel):
    id: str
    credential_id: str
    name: str
    backed_up: bool
    key_backup: str | None
    created_at: datetime
    last_used_at: datetime | None


def out(row: Passkey) -> PasskeyOut:
    return PasskeyOut(id=row.id, credential_id=row.credential_id, name=row.name, backed_up=row.backed_up,
                      key_backup=row.key_backup, created_at=row.created_at, last_used_at=row.last_used_at)


class OptionsOut(BaseModel):
    challenge_id: str
    options: dict[str, Any]


class RegisterOptionsBody(AccountProof):
    pass


class RegisterBody(BaseModel):
    challenge_id: str = Field(max_length=36)
    credential: dict[str, Any]
    name: str = Field(default="", max_length=160)
    key_backup: str | None = Field(default=None, max_length=4096)


class LoginBody(BaseModel):
    challenge_id: str = Field(max_length=36)
    credential: dict[str, Any]


class LoginOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user_id: str
    passkey_id: str
    key_backup: str | None


class KeyBackupBody(BaseModel):
    key_backup: str | None = Field(default=None, max_length=4096)


def check_backup(value: str | None) -> None:
    if value is not None and not value.startswith(BACKUP_PREFIX):
        raise HTTPException(status_code=422, detail="Неверный формат копии ключа")


async def new_challenge(db: AsyncSession, purpose: str, user_id: str | None) -> tuple[PasskeyChallenge, bytes]:
    await db.execute(delete(PasskeyChallenge).where(PasskeyChallenge.expires_at < now()))
    challenge = generate_challenge()
    row = PasskeyChallenge(purpose=purpose, user_id=user_id, challenge=bytes_to_base64url(challenge),
                           expires_at=now() + CHALLENGE_TTL)
    db.add(row)
    await db.flush()
    return row, challenge


async def take_challenge(db: AsyncSession, challenge_id: str, purpose: str, user_id: str | None) -> bytes:
    """Вызов годится один раз: удаляем его, даже если ответ потом не пройдёт проверку."""
    row = (await db.execute(select(PasskeyChallenge).where(PasskeyChallenge.id == challenge_id)
                            .with_for_update())).scalar_one_or_none()
    if row is None or row.purpose != purpose or (user_id and row.user_id != user_id):
        raise HTTPException(status_code=400, detail="Запрос устарел. Попробуйте ещё раз")
    await db.delete(row)
    await db.commit()
    if row.expires_at <= now():
        raise HTTPException(status_code=400, detail="Время вышло. Попробуйте ещё раз")
    return base64url_to_bytes(row.challenge)


async def session_is_fresh(db: AsyncSession, request: Request) -> bool:
    session_id = getattr(request.state, "device_session_id", None)
    if not session_id:
        return False
    created = (await db.execute(select(DeviceSession.created_at).where(DeviceSession.id == session_id))).scalar_one_or_none()
    return bool(created and now() - created <= FRESH_SESSION)


@router.get("", response_model=list[PasskeyOut])
async def list_passkeys(me: Me, db: Db):
    rows = (await db.execute(select(Passkey).where(Passkey.user_id == me.id).order_by(Passkey.created_at))).scalars()
    return [out(row) for row in rows]


@router.post("/register/options", response_model=OptionsOut)
async def register_options(body: RegisterOptionsBody, request: Request, me: Me, db: Db):
    """Новый ключ доступа — это постоянный вход в аккаунт. Одной украденной сессии для него мало:
    нужен свежий вход (не старше 15 минут) или подтверждение звонком / Яндекс ID / паролем."""
    await rate_limit(db, "passkey-register", me.id, limit=10)
    if not await session_is_fresh(db, request):
        await require_account_proof(db, me, body)
    existing = list((await db.execute(select(Passkey).where(Passkey.user_id == me.id))).scalars())
    if len(existing) >= MAX_PASSKEYS:
        raise HTTPException(status_code=400, detail=f"Не больше {MAX_PASSKEYS} ключей доступа. Удалите ненужный")
    row, challenge = await new_challenge(db, "register", me.id)
    options = generate_registration_options(
        rp_id=rp_id(), rp_name=RP_NAME, user_id=me.id.encode(), user_name=me.username,
        user_display_name=me.display_name or me.username, challenge=challenge, timeout=120_000,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED, user_verification=UserVerificationRequirement.REQUIRED),
        exclude_credentials=[PublicKeyCredentialDescriptor(id=base64url_to_bytes(p.credential_id)) for p in existing],
    )
    await db.commit()
    return OptionsOut(challenge_id=row.id, options=json.loads(options_to_json(options)))


@router.post("/register", response_model=PasskeyOut, status_code=201)
async def register(body: RegisterBody, me: Me, db: Db):
    check_backup(body.key_backup)
    challenge = await take_challenge(db, body.challenge_id, "register", me.id)
    try:
        verified = verify_registration_response(
            credential=body.credential, expected_challenge=challenge, expected_rp_id=rp_id(),
            expected_origin=origins(), require_user_verification=True)
    except InvalidRegistrationResponse as exc:
        raise HTTPException(status_code=400, detail="Ключ доступа не прошёл проверку") from exc
    credential_id = bytes_to_base64url(verified.credential_id)
    if (await db.execute(select(Passkey.id).where(Passkey.credential_id == credential_id))).scalar_one_or_none():
        raise HTTPException(status_code=409, detail="Этот ключ доступа уже добавлен")
    transports = body.credential.get("response", {}).get("transports") or []
    row = Passkey(
        user_id=me.id, credential_id=credential_id, public_key=bytes_to_base64url(verified.credential_public_key),
        sign_count=verified.sign_count, name=body.name.strip() or "Ключ доступа",
        transports=",".join(str(t) for t in transports if isinstance(t, str))[:160],
        backed_up=bool(verified.credential_backed_up), key_backup=body.key_backup, created_at=now(),
    )
    db.add(row)
    await db.commit()
    return out(row)


@router.post("/login/options", response_model=OptionsOut)
async def login_options(request: Request, db: Db):
    await rate_limit(db, "passkey-login", client_ip(request), limit=30)
    row, challenge = await new_challenge(db, "login", None)
    options = generate_authentication_options(
        rp_id=rp_id(), challenge=challenge, timeout=120_000, user_verification=UserVerificationRequirement.REQUIRED)
    await db.commit()
    return OptionsOut(challenge_id=row.id, options=json.loads(options_to_json(options)))


async def verify_login(db: AsyncSession, body: LoginBody) -> tuple[Passkey, User]:
    """Проверить ответ ключа доступа на вызов входа; обновляет счётчик, не коммитит."""
    challenge = await take_challenge(db, body.challenge_id, "login", None)
    credential_id = str(body.credential.get("rawId") or body.credential.get("id") or "")[:1400]
    passkey = (await db.execute(select(Passkey).where(Passkey.credential_id == credential_id)
                                .with_for_update())).scalar_one_or_none()
    if passkey is None:
        raise HTTPException(status_code=401, detail="Этот ключ доступа не привязан к аккаунту Quazar. Войдите по номеру")
    try:
        verified = verify_authentication_response(
            credential=body.credential, expected_challenge=challenge, expected_rp_id=rp_id(),
            expected_origin=origins(), credential_public_key=base64url_to_bytes(passkey.public_key),
            credential_current_sign_count=passkey.sign_count, require_user_verification=True)
    except InvalidAuthenticationResponse as exc:
        raise HTTPException(status_code=401, detail="Ключ доступа не прошёл проверку") from exc
    user = await db.get(User, passkey.user_id)
    if not user or not user.is_active or user.blocked_at or user.is_official:
        raise HTTPException(status_code=403, detail="Вход недоступен")
    passkey.sign_count = verified.new_sign_count
    passkey.backed_up = bool(verified.credential_backed_up)
    passkey.last_used_at = now()
    return passkey, user


@router.post("/login", response_model=LoginOut)
async def login(body: LoginBody, request: Request, db: Db):
    await rate_limit(db, "passkey-login-finish", client_ip(request), limit=30)
    passkey, user = await verify_login(db, body)
    await db.commit()
    return LoginOut(access_token=create_access_token(user.id, method="passkey"), user_id=user.id, passkey_id=passkey.id,
                    key_backup=passkey.key_backup)


# --- Приложение для компьютера: его страница не на quazar-msg.ru, WebAuthn там не работает. ---
# Приложение открывает /passkey-desktop в системном браузере с challenge = SHA-256(verifier) и своим
# временным открытым ключом box_key. Браузер подтверждает вход ключом доступа и получает одноразовый
# код; если ключ доступа хранит ключ переписки, браузер запечатывает его на box_key. Код возвращается
# в приложение ссылкой quazar-desktop://auth/passkey — но без verifier (он только в приложении) код
# бесполезен, а запечатанный ключ откроет только приложение.

HANDOFF_TTL = timedelta(minutes=5)
B64U_43 = r"^[A-Za-z0-9_-]{43}$"


class DesktopApproveBody(LoginBody):
    challenge: str = Field(pattern=B64U_43)
    box_key: str = Field(min_length=44, max_length=44)


class DesktopApproveOut(BaseModel):
    code: str
    user_id: str
    key_backup: str | None


class DesktopSeedBody(BaseModel):
    code: str = Field(max_length=64)
    sealed_seed: str = Field(max_length=512)


class DesktopExchangeBody(BaseModel):
    code: str = Field(max_length=64)
    verifier: str = Field(pattern=B64U_43)


class DesktopExchangeOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user_id: str
    sealed_seed: str | None


def code_hash(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


async def live_handoff(db: AsyncSession, code: str) -> PasskeyHandoff:
    row = (await db.execute(select(PasskeyHandoff).where(PasskeyHandoff.code_hash == code_hash(code))
                            .with_for_update())).scalar_one_or_none()
    if row is None or row.used_at is not None or row.expires_at <= now():
        raise HTTPException(status_code=400, detail="Код входа устарел. Начните вход в приложении заново")
    return row


@router.post("/desktop/approve", response_model=DesktopApproveOut)
async def desktop_approve(body: DesktopApproveBody, request: Request, db: Db):
    await rate_limit(db, "passkey-login-finish", client_ip(request), limit=30)
    try:
        if len(base64.b64decode(body.box_key, validate=True)) != 32:
            raise ValueError
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Неверный ключ приложения") from exc
    passkey, user = await verify_login(db, body)
    await db.execute(delete(PasskeyHandoff).where(PasskeyHandoff.expires_at < now()))
    code = secrets.token_urlsafe(24)
    db.add(PasskeyHandoff(code_hash=code_hash(code), challenge=body.challenge, box_key=body.box_key,
                          user_id=user.id, created_at=now(), expires_at=now() + HANDOFF_TTL))
    await db.commit()
    return DesktopApproveOut(code=code, user_id=user.id, key_backup=passkey.key_backup)


@router.post("/desktop/seed", status_code=204)
async def desktop_seed(body: DesktopSeedBody, db: Db):
    """Ключ переписки, запечатанный браузером на временный ключ приложения. Один раз."""
    row = await live_handoff(db, body.code)
    if row.sealed_seed is not None:
        raise HTTPException(status_code=409, detail="Ключ уже передан")
    row.sealed_seed = body.sealed_seed
    await db.commit()


@router.post("/desktop/exchange", response_model=DesktopExchangeOut)
async def desktop_exchange(body: DesktopExchangeBody, request: Request, db: Db):
    await rate_limit(db, "passkey-desktop-exchange", client_ip(request), limit=30)
    row = await live_handoff(db, body.code)
    expected = base64.urlsafe_b64encode(hashlib.sha256(body.verifier.encode()).digest()).decode().rstrip("=")
    if not secrets.compare_digest(expected, row.challenge):
        raise HTTPException(status_code=400, detail="Код входа не от этого приложения")
    row.used_at = now()
    user = await db.get(User, row.user_id)
    if not user or not user.is_active or user.blocked_at or user.is_official:
        await db.commit()
        raise HTTPException(status_code=403, detail="Вход недоступен")
    await db.commit()
    return DesktopExchangeOut(access_token=create_access_token(user.id, method="passkey"), user_id=user.id,
                              sealed_seed=row.sealed_seed)


@router.put("/{passkey_id}/key-backup", response_model=PasskeyOut)
async def save_key_backup(passkey_id: str, body: KeyBackupBody, me: Me, db: Db):
    """Клиент кладёт сюда ключ переписки, зашифрованный секретом PRF этого ключа доступа."""
    check_backup(body.key_backup)
    row = (await db.execute(select(Passkey).where(Passkey.id == passkey_id, Passkey.user_id == me.id))).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Ключ доступа не найден")
    row.key_backup = body.key_backup
    await db.commit()
    return out(row)


@router.delete("/{passkey_id}", status_code=204)
async def remove(passkey_id: str, me: Me, db: Db):
    result = await db.execute(delete(Passkey).where(Passkey.id == passkey_id, Passkey.user_id == me.id))
    if not result.rowcount:
        raise HTTPException(status_code=404, detail="Ключ доступа не найден")
    await db.commit()


async def forget_key_backups(db: AsyncSession, user_id: str) -> None:
    """Ключ аккаунта сменился — старые копии в ключах доступа больше ничего не откроют."""
    rows = (await db.execute(select(Passkey).where(Passkey.user_id == user_id, Passkey.key_backup.is_not(None)))).scalars()
    for row in rows:
        row.key_backup = None
