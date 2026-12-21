"""Доверенные номера: настройка в «Вход в аккаунт» и вход через доверенный номер на экране входа."""

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.device_pairing import client_ip
from app.api.passkeys import session_is_fresh
from app.core import device_sessions as sessions, trusted_phones as trusted
from app.core.account_proof import AccountProof, require_account_proof
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.device_pairing import rate_limit
from app.core.phone import normalize_phone
from app.models.trusted_phone import TrustedPhone
from app.models.user import User


def no_cache(response: Response):
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(tags=["trusted phones"], dependencies=[Depends(no_cache)])
Db = Annotated[AsyncSession, Depends(get_db)]
Me = Annotated[User, Depends(get_current_user)]
Method = Literal["bot", "call", "telegram"]


def phone_field(value: str) -> str:
    return normalize_phone(value)


class PhoneBody(BaseModel):
    phone: str = Field(max_length=64)
    _phone = field_validator("phone")(classmethod(lambda cls, value: phone_field(value)))


class AddStartBody(AccountProof):
    phone: str = Field(max_length=64)
    method: Method | None = None
    _phone = field_validator("phone")(classmethod(lambda cls, value: phone_field(value)))


class LoginBody(BaseModel):
    phone: str = Field(max_length=64)
    trusted_phone: str = Field(max_length=64)
    _phones = field_validator("phone", "trusted_phone")(classmethod(lambda cls, value: phone_field(value)))


class LoginStartBody(LoginBody):
    method: Method | None = None


class CheckBody(BaseModel):
    token: str = Field(min_length=32, max_length=128)
    code: str | None = Field(default=None, max_length=16)


class OptionsOut(BaseModel):
    # bot — код владельцу номера от Quazar_Admin_bot; call — звонок с номера; telegram — код в Telegram номера.
    methods: list[str]


class StartOut(BaseModel):
    method: str
    token: str
    phone: str
    call_phone: str | None
    expires_at: datetime
    resend_at: datetime


class TrustedOut(BaseModel):
    id: str
    phone: str
    method: str
    created_at: datetime
    last_used_at: datetime | None
    # До этого момента номер не пускает в аккаунт («карантин» 24 часа).
    active_from: datetime


class AddCheckOut(BaseModel):
    state: str
    trusted_phone: TrustedOut | None = None


class LoginCheckOut(BaseModel):
    state: str
    access_token: str | None = None


def out(row: TrustedPhone) -> TrustedOut:
    return TrustedOut(id=row.id, phone=row.phone, method=row.method, created_at=row.created_at, last_used_at=row.last_used_at,
                      active_from=trusted.active_from(row))


def device(request: Request) -> str:
    return sessions.device_name(request.headers.get("user-agent", "")[:1024])


@router.get("/users/me/trusted-phones", response_model=list[TrustedOut])
async def list_trusted(me: Me, db: Db):
    rows = (await db.execute(select(TrustedPhone).where(TrustedPhone.user_id == me.id).order_by(TrustedPhone.created_at))).scalars()
    return [out(row) for row in rows]


@router.post("/users/me/trusted-phones/options", response_model=OptionsOut)
async def add_options(body: PhoneBody, me: Me, db: Db):
    await rate_limit(db, "trusted-options", me.id, limit=10)
    await trusted.check_can_add(db, me, body.phone)
    return OptionsOut(methods=await trusted.methods(db, body.phone))


@router.post("/users/me/trusted-phones/start", response_model=StartOut)
async def add_start(body: AddStartBody, request: Request, me: Me, db: Db):
    """Доверенный номер — это ещё один способ войти в аккаунт. Одной украденной сессии для него мало:
    нужен свежий вход (не старше 15 минут) или подтверждение звонком / Яндекс ID / паролем."""
    await rate_limit(db, "trusted-start", me.id, limit=5)
    await trusted.check_can_add(db, me, body.phone)
    if not await session_is_fresh(db, request):
        await require_account_proof(db, me, body)
    return StartOut(**await trusted.start(db, me, body.phone, "add", body.method, client_ip(request), device(request)))


@router.post("/users/me/trusted-phones/check", response_model=AddCheckOut)
async def add_check(body: CheckBody, me: Me, db: Db):
    await rate_limit(db, "trusted-check", me.id, limit=30)
    state, row = await trusted.confirm_add(db, me, body.token, body.code)
    return AddCheckOut(state=state, trusted_phone=out(row) if row else None)


@router.delete("/users/me/trusted-phones/{trusted_id}", status_code=204)
async def remove_trusted(trusted_id: str, me: Me, db: Db):
    row = await db.get(TrustedPhone, trusted_id)
    if not row or row.user_id != me.id:
        raise HTTPException(status_code=404, detail="Доверенный номер не найден")
    await db.delete(row)
    await db.commit()


@router.post("/auth/trusted-login/options", response_model=OptionsOut)
async def login_options(body: LoginBody, request: Request, db: Db):
    await rate_limit(db, "trusted-login-options", client_ip(request), limit=10)
    await trusted.login_account(db, body.phone, body.trusted_phone)
    return OptionsOut(methods=await trusted.methods(db, body.trusted_phone))


@router.post("/auth/trusted-login/start", response_model=StartOut)
async def login_start(body: LoginStartBody, request: Request, db: Db):
    await rate_limit(db, "trusted-login-start", client_ip(request), limit=5)
    account = await trusted.login_account(db, body.phone, body.trusted_phone)
    return StartOut(**await trusted.start(db, account, body.trusted_phone, "login", body.method, client_ip(request), device(request)))


@router.post("/auth/trusted-login/check", response_model=LoginCheckOut)
async def login_check(body: CheckBody, request: Request, db: Db):
    await rate_limit(db, "trusted-login-check", client_ip(request), limit=30)
    state, token = await trusted.confirm_login(db, body.token, body.code, device(request))
    return LoginCheckOut(state=state, access_token=token)
