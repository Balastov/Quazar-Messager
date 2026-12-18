"""Вход и регистрация через Яндекс ID и Битрикс24, привязка к аккаунту, пароль для таких аккаунтов.

Провайдеры устроены одинаково (yandex — app/core/yandex.py, bitrix24 — app/core/bitrix24.py),
у каждого свои адреса /auth/<провайдер>/…; ниже — на примере Яндекса.

Путь: /auth/yandex/start → Яндекс → /auth/yandex/callback → клиент получает одноразовый код
в адресе (#code=…) и меняет его на сессию (/auth/yandex/exchange). Новичку вместо сессии
отдаём данные из Яндекса — он выбирает ник и телефон (/auth/yandex/complete).

Склеивать аккаунты по совпадению телефона или почты нельзя: номер в Яндексе подтверждён когда-то
давно (его могли уже передать другому человеку), так можно было бы войти в чужой аккаунт.
Привязать Яндекс к существующему аккаунту — только войдя в него (/auth/yandex/link).

Телефон новичка обязателен (защита от ботов). Номер из Яндекс ID Яндекс подтвердил кодом при
привязке — если новичок оставил именно его, повторно звонком не проверяем. Другой номер или
Яндекс номер не отдал — обычная проверка звонком / кодом в Telegram. Номер из Битрикс24 никто
кодом не подтверждал (его вписывают руками) — он только подставляется, проверка как обычно.
"""

import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field, ValidationInfo, field_validator, model_validator
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import bitrix24, telegram_gateway, yandex, zvonok
from app.core.oauth_common import Profile, ProviderError
from app.core.phone_verification import consume as consume_phone_verification
from app.core.account_proof import AccountProof, require_account_proof
from app.core.accounts import TAKEN, email_taken, phone_taken, username_taken
from app.core.avatars import detect_image, save_avatar
from app.core.config import settings
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.phone import normalize_phone
from app.core.profile import normalize_email, normalize_person_name, normalize_username
from app.core.security import create_access_token, hash_password, verify_password
from app.core import passwords, support
from app.models.user import OAuthFlow, User, UserIdentity
from app.schemas.user import NAME_LABELS, TokenResponse

router = APIRouter(prefix="/auth", tags=["auth"])
me_router = APIRouter(prefix="/users/me", tags=["users"])

CurrentUser = Annotated[User, Depends(get_current_user)]
Db = Annotated[AsyncSession, Depends(get_db)]

STATE_TTL = timedelta(minutes=10)
# Сколько ждём, пока новичок выберет ник и телефон.
REGISTER_TTL = timedelta(minutes=30)
# Подтверждение через Яндекс (аккаунт без пароля задаёт пароль) годится столько.
REAUTH_TTL = timedelta(minutes=5)
MOBILE_RETURN = "quazar://auth/{provider}"
DESKTOP_RETURN = "quazar-desktop://auth/{provider}"
Provider = Literal["yandex", "bitrix24"]
PROVIDERS = {"yandex": yandex, "bitrix24": bitrix24}
TITLES = {"yandex": "Яндекс", "bitrix24": "Битрикс24"}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _require_enabled(provider: Provider) -> None:
    if not PROVIDERS[provider].enabled():
        raise HTTPException(status_code=404, detail=f"Вход через {TITLES[provider]} не настроен")


def _return_url(client: str, provider: str, **fragment: str) -> str:
    base = {"mobile": MOBILE_RETURN, "desktop": DESKTOP_RETURN}.get(client, f"{settings.PUBLIC_URL.rstrip('/')}/auth/{{provider}}")
    return f"{base.format(provider=provider)}#{urlencode(fragment)}"


_CHALLENGE = re.compile(r"^[A-Za-z0-9_-]{43}$")


def _client_challenge(client: str, challenge: str | None) -> str | None:
    """Мобильному приложению обязателен хэш своего секрета (PKCE для возврата по quazar://)."""
    if client not in {"mobile", "desktop"}:
        return None
    if not challenge or not _CHALLENGE.fullmatch(challenge):
        raise HTTPException(status_code=422, detail="Нужен challenge приложения (sha256 секрета, base64url)")
    return challenge


def _check_client(flow: OAuthFlow, verifier: str | None) -> None:
    if not flow.client_challenge:
        return
    if not verifier or not secrets.compare_digest(yandex.challenge(verifier), flow.client_challenge):
        raise HTTPException(status_code=410, detail="Время входа истекло — начните заново")


async def _new_flow(
    db: AsyncSession, provider: Provider, mode: str, client: str, user_id: str | None = None, challenge: str | None = None
) -> OAuthFlow:
    await db.execute(delete(OAuthFlow).where(OAuthFlow.expires_at < _now()))
    flow = OAuthFlow(
        state=secrets.token_urlsafe(32),
        provider=provider,
        verifier=yandex.new_verifier(),
        mode=mode,
        client=client,
        user_id=user_id,
        client_challenge=_client_challenge(client, challenge),
        expires_at=_now() + STATE_TTL,
    )
    db.add(flow)
    await db.commit()
    return flow


class ProvidersOut(BaseModel):
    yandex: bool
    bitrix24: bool = False
    phone_verification: bool
    # Номера не на +7 подтверждаются кодом в Telegram; false — пока звонком (Gateway не настроен).
    telegram_codes: bool = False


@router.get("/providers", response_model=ProvidersOut)
async def providers():
    """Какие внешние входы включены — клиент показывает кнопки только для них."""
    return _providers()


def _providers() -> ProvidersOut:
    return ProvidersOut(yandex=yandex.enabled(), bitrix24=bitrix24.enabled(), phone_verification=zvonok.required(),
                        telegram_codes=telegram_gateway.configured())


async def _start(provider: Provider, db: AsyncSession, client: str, challenge: str | None):
    _require_enabled(provider)
    flow = await _new_flow(db, provider, "login", client, challenge=challenge)
    return RedirectResponse(PROVIDERS[provider].authorize_url(flow.state, flow.verifier), status_code=status.HTTP_302_FOUND)


@router.get("/yandex/start")
async def yandex_start(
    db: Db,
    client: Literal["web", "mobile", "desktop"] = "web",
    challenge: str | None = Query(None, max_length=64),
):
    """Начать вход: уводим в Яндекс. Мобильное приложение передаёт challenge (см. OAuthFlow)."""
    return await _start("yandex", db, client, challenge)


@router.get("/bitrix24/start")
async def bitrix24_start(
    db: Db,
    client: Literal["web", "mobile", "desktop"] = "web",
    challenge: str | None = Query(None, max_length=64),
):
    """Начать вход через Битрикс24 компании: уводим на портал."""
    return await _start("bitrix24", db, client, challenge)


class LinkStartOut(BaseModel):
    url: str


@router.post("/yandex/link", response_model=LinkStartOut)
async def yandex_link_start(current_user: CurrentUser, db: Db, body: AccountProof, client: Literal["web", "mobile", "desktop"] = "web",
                            challenge: str | None = None):
    """Привязать Яндекс к своему аккаунту: адрес, куда перейти (переход — без заголовка авторизации)."""
    return await _link_start("yandex", current_user, db, body, client, challenge)


@router.post("/bitrix24/link", response_model=LinkStartOut)
async def bitrix24_link_start(current_user: CurrentUser, db: Db, body: AccountProof, client: Literal["web", "mobile", "desktop"] = "web",
                              challenge: str | None = None):
    """Привязать Битрикс24 к своему аккаунту."""
    return await _link_start("bitrix24", current_user, db, body, client, challenge)


async def _link_start(provider: Provider, current_user: User, db: AsyncSession, body: AccountProof, client: str,
                      challenge: str | None) -> LinkStartOut:
    _require_enabled(provider)
    if not current_user.phone_verified_at:
        raise HTTPException(status_code=403, detail="Сначала подтвердите телефон аккаунта")
    await require_account_proof(db, current_user, body)
    flow = await _new_flow(db, provider, "link_v2", client, current_user.id, challenge=challenge)
    return LinkStartOut(url=PROVIDERS[provider].authorize_url(flow.state, flow.verifier))


@router.get("/yandex/callback")
async def yandex_callback(
    db: Db,
    state: str = Query("", max_length=128),
    code: str = Query("", max_length=512),
    error: str = Query("", max_length=128),
):
    """Яндекс вернул человека. Сессию в адрес не кладём — только одноразовый код."""
    return await _callback("yandex", db, state, code, error)


@router.get("/bitrix24/callback")
async def bitrix24_callback(
    db: Db,
    state: str = Query("", max_length=128),
    code: str = Query("", max_length=512),
    error: str = Query("", max_length=128),
):
    """Портал Битрикс24 вернул человека (к коду Б24 добавляет domain, member_id и т.п. — не нужны)."""
    return await _callback("bitrix24", db, state, code, error)


async def _callback(provider: Provider, db: AsyncSession, state: str, code: str, error: str):
    def back(client: str, **fragment: str) -> RedirectResponse:
        return RedirectResponse(_return_url(client, provider, **fragment), status_code=status.HTTP_302_FOUND)

    flow = await db.get(OAuthFlow, state) if state else None
    if not flow or flow.handoff or flow.expires_at < _now() or flow.provider != provider:
        return back("web", error="expired")
    client = flow.client
    if flow.mode == "link":
        # Заявки старой версии были созданы без нового подтверждения личности.
        await db.delete(flow)
        await db.commit()
        return back(client, error="expired")
    if error or not code:
        await db.delete(flow)
        await db.commit()
        return back(client, error="denied")
    try:
        profile = await PROVIDERS[provider].profile_from_code(code, flow.verifier)
    except ProviderError as exc:
        await db.delete(flow)
        await db.commit()
        return back(client, error=exc.code or provider)

    identity = (
        await db.execute(
            select(UserIdentity).where(UserIdentity.provider == provider, UserIdentity.subject == profile.id)
        )
    ).scalar_one_or_none()

    if flow.mode == "reauth":
        # Подтвердить можно только тем входом, что привязан к этому аккаунту.
        if not identity or identity.user_id != flow.user_id:
            await db.delete(flow)
            await db.commit()
            return back(client, error="mismatch")
        flow.handoff = secrets.token_urlsafe(32)
        flow.expires_at = _now() + REAUTH_TTL
        await db.commit()
        return back(client, reauth=flow.handoff)

    if flow.mode == "link_v2":
        result = await _link(db, flow, identity, profile)
        await db.delete(flow)
        await db.commit()
        return back(client, linked=result)

    flow.handoff = secrets.token_urlsafe(32)
    if identity:
        flow.user_id = identity.user_id
        flow.expires_at = _now() + STATE_TTL
    else:
        flow.profile = profile.__dict__
        flow.expires_at = _now() + REGISTER_TTL
    await db.commit()
    return back(client, code=flow.handoff)


async def _link(db: AsyncSession, flow: OAuthFlow, identity: UserIdentity | None, profile: Profile) -> str:
    user = (await db.execute(select(User).where(User.id == flow.user_id).with_for_update()
        .execution_options(populate_existing=True))).scalar_one_or_none()
    if not user or not user.phone_verified_at or user.blocked_at or not user.is_active:
        return "unavailable"
    if identity:
        return "ok" if identity.user_id == flow.user_id else "taken"
    existing = (
        await db.execute(
            select(UserIdentity).where(UserIdentity.user_id == flow.user_id, UserIdentity.provider == flow.provider)
        )
    ).scalar_one_or_none()
    if existing:
        return "other"
    db.add(
        UserIdentity(user_id=flow.user_id, provider=flow.provider, subject=profile.id, email=profile.email, login=profile.login)
    )
    return "ok"


@router.post("/yandex/reauth", response_model=LinkStartOut)
async def yandex_reauth_start(current_user: CurrentUser, db: Db, client: Literal["web", "mobile", "desktop"] = "web",
                              challenge: str | None = None):
    """Подтвердить себя через Яндекс — для аккаунтов без пароля перед важными действиями
    (задать пароль): одной украденной сессии для них мало."""
    return await _reauth_start("yandex", current_user, db, client, challenge)


@router.post("/bitrix24/reauth", response_model=LinkStartOut)
async def bitrix24_reauth_start(current_user: CurrentUser, db: Db, client: Literal["web", "mobile", "desktop"] = "web",
                                challenge: str | None = None):
    """Подтвердить себя через привязанный Битрикс24."""
    return await _reauth_start("bitrix24", current_user, db, client, challenge)


async def _reauth_start(provider: Provider, current_user: User, db: AsyncSession, client: str, challenge: str | None) -> LinkStartOut:
    _require_enabled(provider)
    flow = await _new_flow(db, provider, "reauth", client, current_user.id, challenge=challenge)
    return LinkStartOut(url=PROVIDERS[provider].authorize_url(flow.state, flow.verifier))


async def consume_reauth(db: AsyncSession, user_id: str, code: str | None) -> bool:
    """Одноразовый код подтверждения через Яндекс для этого человека (и сразу погасить)."""
    if not code:
        return False
    handoff, _, verifier = code.partition(".")
    flow = (
        await db.execute(select(OAuthFlow).where(OAuthFlow.handoff == handoff, OAuthFlow.mode == "reauth")
                         .with_for_update().execution_options(populate_existing=True))
    ).scalar_one_or_none()
    if not flow or flow.user_id != user_id or flow.expires_at < _now():
        return False
    try:
        _check_client(flow, verifier or None)
    except HTTPException:
        return False
    await db.delete(flow)
    return True


class ExchangeBody(BaseModel):
    code: str = Field(min_length=1, max_length=128)
    # Мобильное приложение: секрет, хэш которого был в /start.
    verifier: str | None = Field(default=None, max_length=128)


class SuggestedProfile(BaseModel):
    username: str | None
    phone: str | None
    # Номер подтверждён Яндексом: если оставить его, проверка звонком не нужна.
    phone_confirmed: bool = False
    # Номер из Яндекса уже у аккаунта Quazar: войти в него и привязать Яндекс в настройках.
    phone_taken: bool = False
    email: str | None
    first_name: str | None
    last_name: str | None
    has_avatar: bool


class ExchangeOut(BaseModel):
    # login — вот сессия; register — новичок, покажите шаг «Почти готово».
    status: Literal["login", "register"]
    access_token: str | None = None
    profile: SuggestedProfile | None = None


async def _flow_by_handoff(db: AsyncSession, provider: Provider, code: str) -> OAuthFlow:
    flow = (
        await db.execute(select(OAuthFlow).where(OAuthFlow.handoff == code, OAuthFlow.mode == "login",
                                                 OAuthFlow.provider == provider))
    ).scalar_one_or_none()
    if not flow or flow.expires_at < _now():
        raise HTTPException(status_code=410, detail="Время входа истекло — начните заново")
    return flow


_LOGIN_JUNK = re.compile(r"[^a-z0-9_]+")


async def _suggest_username(db: AsyncSession, login: str | None) -> str | None:
    """Ник из логина у провайдера: латиница, цифры, «_»; занят — с цифрой в конце; не годится — None."""
    if not login:
        return None
    base = _LOGIN_JUNK.sub("_", login.lower()).strip("_")[:28]
    for suffix in ("", *map(str, range(2, 30))):
        candidate = f"{base}{suffix}"
        try:
            candidate = normalize_username(candidate)
        except ValueError:
            return None
        if not await username_taken(db, candidate):
            return candidate
    return None


def _clean(fn, value: str | None, *args) -> str | None:
    """Значение из Яндекса, если оно проходит наши правила (формат, цензура); иначе — пусто."""
    try:
        return fn(value, *args) if value else None
    except ValueError:
        return None


def _provider_phone(profile: dict) -> str | None:
    """Номер у провайдера в нашем формате (подставить новичку)."""
    return _clean(normalize_phone, profile.get("phone"))


def _confirmed_phone(flow: OAuthFlow) -> str | None:
    """Номер, который провайдер подтвердил кодом, — звонок не нужен. Так только у Яндекс ID: он отдаёт
    лишь привязанный номер и только с правом «Номер телефона» (login:default_phone). Заявки,
    начатые до появления флажка phone_confirmed, — от Яндекса."""
    p = flow.profile or {}
    return _provider_phone(p) if p.get("phone_confirmed", flow.provider == "yandex") else None


@router.post("/yandex/exchange", response_model=ExchangeOut)
async def yandex_exchange(body: ExchangeBody, db: Db):
    return await _exchange("yandex", body, db)


@router.post("/bitrix24/exchange", response_model=ExchangeOut)
async def bitrix24_exchange(body: ExchangeBody, db: Db):
    return await _exchange("bitrix24", body, db)


async def _exchange(provider: Provider, body: ExchangeBody, db: AsyncSession) -> ExchangeOut:
    flow = await _flow_by_handoff(db, provider, body.code)
    _check_client(flow, body.verifier)
    if flow.user_id:
        user = await db.get(User, flow.user_id)
        await db.delete(flow)
        await db.commit()
        if not user:
            raise HTTPException(status_code=410, detail="Аккаунт не найден")
        if user.blocked_at:
            raise HTTPException(status_code=403, detail="Аккаунт заблокирован администрацией")
        return ExchangeOut(status="login", access_token=create_access_token(user.id, method=provider))
    p = flow.profile or {}
    phone = _provider_phone(p)
    taken = bool(phone and await phone_taken(db, phone))
    email = _clean(normalize_email, p.get("email"))
    return ExchangeOut(
        status="register",
        profile=SuggestedProfile(
            username=await _suggest_username(db, p.get("login")),
            phone=None if taken else phone,
            phone_confirmed=bool(phone) and not taken and phone == _confirmed_phone(flow),
            phone_taken=taken,
            email=email if email and not await email_taken(db, email) else None,
            first_name=_clean(normalize_person_name, p.get("first_name"), NAME_LABELS["first_name"]),
            last_name=_clean(normalize_person_name, p.get("last_name"), NAME_LABELS["last_name"]),
            has_avatar=bool(p.get("avatar_id")),
        ),
    )


class CompleteBody(BaseModel):
    code: str = Field(min_length=1, max_length=128)
    verifier: str | None = Field(default=None, max_length=128)
    username: str
    phone: str
    phone_discoverable: bool
    phone_verification_token: str | None = Field(default=None, max_length=128)
    first_name: str | None = None
    last_name: str | None = None

    @field_validator("username")
    @classmethod
    def _username(cls, v: str) -> str:
        return normalize_username(v)

    @field_validator("phone")
    @classmethod
    def _phone(cls, v: str) -> str:
        return normalize_phone(v)

    @field_validator("first_name", "last_name")
    @classmethod
    def _name(cls, v: str | None, info: ValidationInfo) -> str | None:
        return normalize_person_name(v, NAME_LABELS[info.field_name])


@router.post("/yandex/complete", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
async def yandex_complete(body: CompleteBody, db: Db):
    """Новичок выбрал ник и телефон — создаём аккаунт без пароля, с привязанным Яндексом."""
    return await _complete("yandex", body, db)


@router.post("/bitrix24/complete", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
async def bitrix24_complete(body: CompleteBody, db: Db):
    """Сотрудник впервые вошёл через Битрикс24 — аккаунт без пароля, с привязанным Б24."""
    return await _complete("bitrix24", body, db)


async def _complete(provider: Provider, body: CompleteBody, db: AsyncSession) -> TokenResponse:
    flow = await _flow_by_handoff(db, provider, body.code)
    _check_client(flow, body.verifier)
    if flow.user_id or not flow.profile:
        raise HTTPException(status_code=410, detail="Время входа истекло — начните заново")
    p = flow.profile
    if await phone_taken(db, body.phone):
        raise HTTPException(status_code=400, detail=TAKEN["phone"])
    if await username_taken(db, body.username):
        raise HTTPException(status_code=400, detail=TAKEN["username"])
    if body.phone == _confirmed_phone(flow):
        # Номер подтвердил Яндекс — берём его из ответа Яндекса на сервере, не со слов клиента.
        verified_at = _now()
    else:
        verified_at = await consume_phone_verification(db, body.phone, body.phone_verification_token)
    email = _clean(normalize_email, p.get("email"))
    if email and await email_taken(db, email):
        email = None
    user = User(
        username=body.username,
        phone=body.phone,
        email=email,
        first_name=body.first_name,
        last_name=body.last_name,
        phone_discoverable=body.phone_discoverable,
        password_hash=None,
        phone_verified_at=verified_at,
        sessions_revoked_at=verified_at,
    )
    db.add(user)
    try:
        await db.flush()
        db.add(
            UserIdentity(
                user_id=user.id, provider=provider, subject=p["id"], email=p.get("email"), login=p.get("login")
            )
        )
        await db.delete(flow)
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Номер, никнейм или этот {TITLES[provider]} уже заняты") from None
    if p.get("avatar_id"):
        data = await PROVIDERS[provider].fetch_avatar(p["avatar_id"])
        detected = detect_image(data) if data else None
        if detected:
            user.avatar_url = save_avatar(user.id, data, detected[1])
            await db.commit()
    return TokenResponse(access_token=create_access_token(user.id, method=f"{provider}_register"))


# --- Мои входы и пароль -------------------------------------------------------------


class IdentityOut(BaseModel):
    provider: str
    email: str | None
    login: str | None
    created_at: datetime


class SignInOut(BaseModel):
    has_password: bool
    phone_verified_at: datetime | None
    password_login_allowed: bool
    identities: list[IdentityOut]
    providers: ProvidersOut


@me_router.get("/sign-in", response_model=SignInOut)
async def my_sign_in(current_user: CurrentUser, db: Db):
    """Как можно войти в аккаунт: пароль и привязанные внешние входы."""
    rows = await db.execute(select(UserIdentity).where(UserIdentity.user_id == current_user.id))
    user = await db.get(User, current_user.id)
    return SignInOut(
        has_password=bool(user.password_hash),
        phone_verified_at=user.phone_verified_at,
        password_login_allowed=user.password_login_allowed,
        identities=[
            IdentityOut(provider=i.provider, email=i.email, login=i.login, created_at=i.created_at)
            for i in rows.scalars()
        ],
        providers=_providers(),
    )


@me_router.delete("/identities/{provider}", status_code=status.HTTP_204_NO_CONTENT)
async def unlink_identity(provider: str, current_user: CurrentUser, db: Db, body: AccountProof):
    """Отвязать внешний вход — только если останется другой способ войти."""
    identities = (
        await db.execute(select(UserIdentity).where(UserIdentity.user_id == current_user.id))
    ).scalars().all()
    target = next((i for i in identities if i.provider == provider), None)
    if not target:
        raise HTTPException(status_code=404, detail="Этот вход не привязан")
    user = await db.get(User, current_user.id)
    if not user.phone_verified_at and not user.password_hash and len(identities) == 1:
        raise HTTPException(status_code=409, detail="Сначала задайте пароль — иначе войти будет нечем")
    await require_account_proof(db, user, body)
    await db.delete(target)
    await db.commit()


class PasswordBody(BaseModel):
    # Нужен, если пароль уже есть.
    current_password: str | None = None
    # Пароля ещё нет (аккаунт через Яндекс) — код подтверждения через Яндекс (/auth/yandex/reauth).
    reauth_code: str | None = None
    new_password: str = Field(min_length=8, max_length=128)
    confirm_password: str | None = None

    @field_validator("new_password")
    @classmethod
    def valid_password(cls, value: str) -> str:
        return passwords.validate_password(value)

    @model_validator(mode="after")
    def matching_confirmation(self):
        if self.confirm_password is not None and self.new_password != self.confirm_password:
            raise ValueError("Новые пароли не совпадают")
        return self


@me_router.put("/password", response_model=TokenResponse)
async def set_password(body: PasswordBody, current_user: CurrentUser, db: Db):
    """Задать пароль (аккаунт через Яндекс) или сменить его (нужен текущий)."""
    user = (await db.execute(select(User).where(User.id == current_user.id).with_for_update()
                             .execution_options(populate_existing=True))).scalar_one()
    if user.phone_verified_at:
        raise HTTPException(status_code=403, detail="Телефон подтверждён: работа с паролем отключена")
    if user.password_hash:
        if not verify_password(body.current_password or "", user.password_hash):
            raise HTTPException(status_code=400, detail="Неверный текущий пароль")
    elif not await consume_reauth(db, user.id, body.reauth_code):
        raise HTTPException(status_code=403, detail="Подтвердите, что это вы, через привязанный Яндекс ID или Битрикс24")
    passwords.assign_password(user, body.new_password)
    tickets = await passwords.complete_recoveries(db, user)
    await db.commit()
    token = create_access_token(user.id, method="password_changed")
    await passwords.close_sessions(user.id)
    for ticket in tickets:
        await support.notify_team(db, ticket)
    return TokenResponse(access_token=token)
