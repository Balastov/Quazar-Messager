"""«Чёрная дыра»: администрирование ресурса для его владельцев (users.is_superuser).

Всем остальным каждый адрес здесь отвечает тем же 404, что и несуществующий: о разделе не узнать.
Роль владельца ресурса видят и назначают только сами владельцы.
"""

import uuid
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status
from pydantic import BaseModel, Field, SecretStr, StrictBool
from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import ai_providers, auth_log, news, premium, presence, recording_tracks, room_visits, session_history, support, voice
from app.core import secret_box, star_assets, stargazer_providers
from app.core.config import settings
from app.core.database import get_db
from app.core.deps import get_superuser
from app.models.auth_event import AuthEvent
from app.models.board_sound import BoardSound
from app.models.chat import Chat
from app.models.message import Message
from app.models.moderation import UserReport
from app.models.news import NewsDelivery, NewsRelease
from app.models.room_visit import RoomVisit
from app.models.server_settings import ServerSettings
from app.models.star import Star, StarMember, StarMessage
from app.models.telescope import TelescopeWaitPhrase
from app.models.user import User
from app.ws.hub import manager

router = APIRouter(prefix="/admin", tags=["admin"], include_in_schema=False)

Super = Annotated[User, Depends(get_superuser)]
Db = Annotated[AsyncSession, Depends(get_db)]


class RecordingTracksSettingsIn(BaseModel):
    enabled: StrictBool


class RecordingTracksSettingsOut(BaseModel):
    enabled: bool
    capture_unavailable_reason: str | None
    transcription_unavailable_reason: str | None


class AiModelOption(BaseModel):
    provider: str
    model: str
    label: str


class AiChoiceOut(BaseModel):
    provider: str
    model: str
    # Ключ есть и модель из списка — можно пользоваться.
    ready: bool
    options: list[AiModelOption]


class CloudflareOut(BaseModel):
    account_id: str
    # Последние 4 символа ключа («…a1b2»); сам ключ наружу не уходит никогда.
    token_hint: str | None
    # Ключ сохранён, но не расшифровывается: сменили JWT_SECRET — введите заново.
    token_unreadable: bool


class AiSettingsOut(BaseModel):
    # server — настроено здесь; env — пока берётся из переменных окружения сервера.
    source: Literal["server", "env"]
    cloudflare: CloudflareOut
    speech: AiChoiceOut
    chat: AiChoiceOut


StargazerProvider = Literal["brovibe", "openai", "openrouter", "deepseek"]


class StargazerProviderOut(BaseModel):
    id: StargazerProvider
    label: str
    model: str
    key_saved: bool


class StargazerSettingsOut(BaseModel):
    revision: int
    primary: StargazerProvider | None
    backup: StargazerProvider | None
    providers: list[StargazerProviderOut]


class ServerSettingsOut(BaseModel):
    recording_tracks: RecordingTracksSettingsOut
    ai: AiSettingsOut
    stargazer: StargazerSettingsOut


def _recording_tracks_settings(enabled: bool) -> RecordingTracksSettingsOut:
    return RecordingTracksSettingsOut(
        enabled=enabled,
        capture_unavailable_reason=recording_tracks.capture_unavailable_reason(),
        transcription_unavailable_reason=recording_tracks.transcription_unavailable_reason(),
    )


def _options(models: dict[str, dict[str, str]]) -> list[AiModelOption]:
    return [AiModelOption(provider=provider, model=model, label=f"{ai_providers.provider_name(provider)} · {label}")
            for provider, items in models.items() for model, label in items.items()]


def _ai_settings() -> AiSettingsOut:
    token = ai_providers.cloudflare_token()
    speech, chat = ai_providers.speech_choice(), ai_providers.chat_choice()
    return AiSettingsOut(
        source=ai_providers.source(),
        cloudflare=CloudflareOut(account_id=ai_providers.cloudflare_account(),
                                 token_hint=f"…{token[-4:]}" if token else None,
                                 token_unreadable=ai_providers.cloudflare_token_unreadable()),
        speech=AiChoiceOut(provider=speech.provider, model=speech.model, ready=ai_providers.speech() is not None,
                           options=_options(ai_providers.SPEECH_MODELS)),
        chat=AiChoiceOut(provider=chat.provider, model=chat.model, ready=ai_providers.chat() is not None,
                         options=_options(ai_providers.CHAT_MODELS)),
    )


@router.get("/settings", response_model=ServerSettingsOut)
async def get_server_settings(me: Super, db: Db):
    return ServerSettingsOut(recording_tracks=_recording_tracks_settings(await recording_tracks.capture_requested(db)),
                             ai=_ai_settings(), stargazer=_stargazer_settings(await stargazer_providers.load(db)))


def _stargazer_settings(stored: dict | None) -> StargazerSettingsOut:
    config = stargazer_providers.legacy_settings() if stored is None else stored
    return StargazerSettingsOut(
        revision=config.get("revision", 0),
        primary=config.get("primary") if config.get("primary") in stargazer_providers.PROVIDERS else None,
        backup=config.get("backup"),
        providers=[
            StargazerProviderOut(id=provider_id, label=provider.name, model=model, key_saved=bool(key))
            for provider_id, provider in stargazer_providers.PROVIDERS.items()
            for model, key in [stargazer_providers.credentials(provider_id, stored)]
        ],
    )


class StargazerProviderIn(BaseModel):
    model: str = Field(max_length=180)
    api_key: SecretStr | None = None
    remove_key: StrictBool = False


class StargazerSettingsIn(BaseModel):
    revision: int = Field(ge=0)
    primary: StargazerProvider | None
    backup: StargazerProvider | None
    providers: dict[StargazerProvider, StargazerProviderIn]


@router.put("/settings/stargazer", response_model=StargazerSettingsOut)
async def update_stargazer_settings(body: StargazerSettingsIn, me: Super, db: Db):
    if body.backup and (not body.primary or body.primary == body.backup):
        raise HTTPException(422, "Выберите разных основного и резервного провайдеров")
    await db.execute(insert(ServerSettings).values(
        id=1, recording_tracks_enabled=settings.RECORDING_TRACKS_ENABLED,
    ).on_conflict_do_nothing(index_elements=[ServerSettings.id]))
    previous = await stargazer_providers.load(db, lock=True)
    if body.revision != (previous or {}).get("revision", 0):
        raise HTTPException(409, "Настройки уже изменились. Обновите страницу")
    providers = dict((previous or {}).get("providers", {}))
    if previous is None:
        for provider_id in stargazer_providers.PROVIDERS:
            model, key = stargazer_providers.credentials(provider_id, None)
            if model or key:
                providers[provider_id] = {"model": model, "api_key": secret_box.seal(key) if key else None}
    for provider_id, item in body.providers.items():
        key = item.api_key.get_secret_value().strip() if item.api_key else ""
        if len(key) > 2048 or any(ord(char) < 33 or ord(char) > 126 for char in key):
            raise HTTPException(422, "API-ключ должен содержать только видимые латинские символы")
        sealed = (providers.get(provider_id) or {}).get("api_key")
        providers[provider_id] = {"model": item.model.strip(), "api_key": (
            None if item.remove_key else secret_box.seal(key) if key else sealed
        )}
    value = {"primary": body.primary, "backup": body.backup, "providers": providers, "revision": body.revision + 1}
    for provider_id in filter(None, (body.primary, body.backup)):
        if not all(stargazer_providers.credentials(provider_id, value)):
            name = stargazer_providers.PROVIDERS[provider_id].name
            raise HTTPException(422, f"Укажите модель и API-ключ для {name}")
    await db.execute(update(ServerSettings).where(ServerSettings.id == 1).values(stargazer=value))
    await db.commit()
    return _stargazer_settings(value)


@router.post("/settings/stargazer/{provider_id}/check")
async def check_stargazer_provider(provider_id: StargazerProvider, me: Super, db: Db):
    stored = await stargazer_providers.load(db)
    await db.rollback()
    await stargazer_providers.complete(provider_id, stored, [
        {"role": "system", "content": "Это проверка подключения. Ответь одним словом."},
        {"role": "user", "content": "Напиши «готово»."},
    ], max_tokens=256)
    return {"ok": True}


class CloudflareIn(BaseModel):
    account_id: str = Field(default="", max_length=32)
    # Пусто — оставить сохранённый ключ (или взять из окружения, если здесь его ещё не сохраняли).
    api_token: str | None = Field(default=None, max_length=200)


class AiChoiceIn(BaseModel):
    provider: str = Field(max_length=32)
    model: str = Field(max_length=100)


class AiSettingsIn(BaseModel):
    cloudflare: CloudflareIn
    speech: AiChoiceIn
    chat: AiChoiceIn


def _checked_choice(choice: AiChoiceIn, models: dict[str, dict[str, str]], what: str) -> dict:
    if choice.model not in models.get(choice.provider, {}):
        raise HTTPException(422, f"{what}: такой модели нет в списке")
    return {"provider": choice.provider, "model": choice.model}


@router.put("/settings/ai", response_model=AiSettingsOut)
async def update_ai_settings(body: AiSettingsIn, me: Super, db: Db):
    """Выбрать модели распознавания речи и итогов и сохранить ключи (ключ — зашифрованным)."""
    account = body.cloudflare.account_id.strip()
    if account and not ai_providers.CLOUDFLARE_ACCOUNT.fullmatch(account):
        raise HTTPException(422, "Account ID Cloudflare — 32 символа: цифры и буквы a–f")
    token = (body.cloudflare.api_token or "").strip()
    if token:
        if not ai_providers.CLOUDFLARE_TOKEN.fullmatch(token):
            raise HTTPException(422, "Похоже, это не ключ API Cloudflare: латинские буквы, цифры, «-» и «_»")
        sealed = secret_box.seal(token)
    else:
        # Ключ не меняли: прежний из панели, а при первом сохранении — тот, что был в окружении.
        stored = ai_providers.stored()
        if stored is not None:
            sealed = (stored.get("cloudflare") or {}).get("api_token")
        else:
            env = settings.CLOUDFLARE_API_TOKEN.strip()
            sealed = secret_box.seal(env) if env else None
    value = {
        "cloudflare": {"account_id": account, "api_token": sealed},
        "speech": _checked_choice(body.speech, ai_providers.SPEECH_MODELS, "Распознавание речи"),
        "chat": _checked_choice(body.chat, ai_providers.CHAT_MODELS, "Итоги встречи"),
    }
    await db.execute(insert(ServerSettings).values(
        id=1, recording_tracks_enabled=settings.RECORDING_TRACKS_ENABLED, ai=value,
    ).on_conflict_do_update(index_elements=[ServerSettings.id], set_={"ai": value}))
    await db.commit()
    await ai_providers.saved(value)
    return _ai_settings()


class AiCheckIn(BaseModel):
    kind: Literal["speech", "chat"]


class AiCheckOut(BaseModel):
    seconds: float
    # Начало ответа модели (для языковой модели).
    reply: str | None = None


@router.post("/settings/ai/check", response_model=AiCheckOut)
async def check_ai_settings(body: AiCheckIn, me: Super):
    """Проверить сохранённое: распознать секунду тишины или задать модели короткий вопрос."""
    if body.kind == "speech":
        return AiCheckOut(seconds=await ai_providers.check_speech())
    seconds, reply = await ai_providers.check_chat()
    return AiCheckOut(seconds=seconds, reply=reply)


@router.put("/settings/recording-tracks", response_model=RecordingTracksSettingsOut)
async def update_recording_tracks_settings(body: RecordingTracksSettingsIn, me: Super, db: Db):
    result = _recording_tracks_settings(body.enabled)
    if body.enabled and result.capture_unavailable_reason:
        raise HTTPException(409, result.capture_unavailable_reason)
    await db.execute(insert(ServerSettings).values(id=1, recording_tracks_enabled=body.enabled).on_conflict_do_update(
        index_elements=[ServerSettings.id], set_={"recording_tracks_enabled": body.enabled},
    ))
    await db.commit()
    return result


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _like(q: str) -> str:
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


class AdminUserOut(BaseModel):
    id: str
    username: str
    first_name: str | None = None
    last_name: str | None = None
    # Старые аккаунты (времён входа по почте) могут быть без номера — одна такая строка не должна ронять весь список.
    phone: str | None = None
    created_at: datetime | None = None
    last_seen_at: datetime | None = None
    is_superuser: bool
    blocked_at: datetime | None
    blocked_reason: str | None
    online: bool = False
    # Присутствие сейчас: online — в сети, away — отошёл (приложение открыто, но давно не трогали), offline.
    presence: Literal["online", "away", "offline"] = "offline"
    # Quazar Premium: trial / purchase / gift / superuser; None — нет. premium_until None при активном — бессрочный.
    premium_kind: str | None = None
    premium_until: datetime | None = None
    # Подписка «Бизнес» (с ней создают «Путеводные») — в том же виде.
    business_kind: str | None = None
    business_until: datetime | None = None

    model_config = {"from_attributes": True}


def _user_out(u: User) -> AdminUserOut:
    out = AdminUserOut.model_validate(u)
    out.online = presence.is_online(u.id)
    out.presence = presence.status_of(u.id)
    current = premium.state(u)
    out.premium_kind, out.premium_until = current.kind, current.until
    current = premium.business(u)
    out.business_kind, out.business_until = current.kind, current.until
    return out


class StatsOut(BaseModel):
    users: int
    online: int
    blocked: int
    stars: int
    chats: int
    messages_today: int
    open_reports: int
    # Обращения в поддержку, которые ещё никто не взял.
    queued_tickets: int = 0
    # Новости об обновлениях, которые ждут одобрения.
    news_drafts: int = 0
    # Сообщения людей в обращениях, которые команда ещё не открывала.
    unread_tickets: int = 0


@router.get("/me", response_model=StatsOut)
async def admin_me(me: Super, db: Db):
    """Есть ли доступ (иначе 404) и общая сводка по ресурсу."""
    day_ago = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    count = lambda q: db.execute(q)  # noqa: E731
    users = (await count(select(func.count()).select_from(User).where(User.is_official.is_(False)))).scalar_one()
    blocked = (await count(select(func.count()).select_from(User).where(User.blocked_at.is_not(None)))).scalar_one()
    stars = (await count(select(func.count()).select_from(Star))).scalar_one()
    chats = (await count(select(func.count()).select_from(Chat))).scalar_one()
    messages = (await count(select(func.count()).select_from(Message).where(Message.created_at >= day_ago))).scalar_one()
    star_messages = (
        await count(select(func.count()).select_from(StarMessage).where(StarMessage.created_at >= day_ago))
    ).scalar_one()
    reports = (
        await count(select(func.count()).select_from(UserReport).where(UserReport.resolved_at.is_(None)))
    ).scalar_one()
    return StatsOut(
        users=users,
        online=await manager.online_count(),
        blocked=blocked,
        stars=stars,
        chats=chats,
        messages_today=messages + star_messages,
        open_reports=reports,
        queued_tickets=await support.queued_count(db),
        unread_tickets=await support.unread_count(db),
        news_drafts=(await count(select(func.count()).select_from(NewsRelease).where(NewsRelease.status == "draft"))).scalar_one(),
    )


# --- Пользователи ----------------------------------------------------------------------


@router.get("/users", response_model=list[AdminUserOut])
async def list_users(
    me: Super,
    db: Db,
    q: str = Query("", max_length=100),
    filter: Literal["all", "blocked", "superusers"] = "all",
    offset: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=200),
):
    """Постранично, новые сверху; клиент догружает страницы, пока не получит весь список."""
    # Quazar_Admin_bot — не человек: ни блокировать, ни давать роль.
    query = select(User).where(User.is_official.is_(False))
    if q.strip():
        pattern = _like(q.strip())
        query = query.where(
            or_(
                User.username.ilike(pattern, escape="\\"),
                User.first_name.ilike(pattern, escape="\\"),
                User.last_name.ilike(pattern, escape="\\"),
                User.phone.ilike(pattern, escape="\\"),
            )
        )
    if filter == "blocked":
        query = query.where(User.blocked_at.is_not(None))
    elif filter == "superusers":
        query = query.where(User.is_superuser.is_(True))
    rows = await db.execute(query.order_by(User.created_at.desc(), User.id).offset(offset).limit(limit))
    return [_user_out(u) for u in rows.scalars()]


class AuthEventOut(BaseModel):
    id: str
    at: datetime
    event: str
    reason: str | None
    # Подписи по-русски: что произошло и почему.
    label: str
    detail: str | None
    session_id: str | None
    ip: str | None
    user_agent: str | None
    client: str | None
    path: str | None


def _event_out(row: AuthEvent) -> AuthEventOut:
    return AuthEventOut(id=row.id, at=row.at, event=row.event, reason=row.reason, label=auth_log.label(row.event, row.reason),
                        detail=row.detail, session_id=row.session_id, ip=row.ip, user_agent=row.user_agent,
                        client=row.client, path=row.path)


@router.get("/users/{user_id}/auth-events", response_model=list[AuthEventOut])
async def user_auth_events(user_id: str, me: Super, db: Db, limit: int = Query(200, ge=1, le=500)):
    """Журнал входов человека, новые сверху: входы, выходы, отзывы и отказы сервера с причинами."""
    rows = await db.execute(select(AuthEvent).where(AuthEvent.user_id == user_id)
                            .order_by(AuthEvent.at.desc(), AuthEvent.id).limit(limit))
    return [_event_out(r) for r in rows.scalars()]


class SessionOut(BaseModel):
    id: str
    device: str
    method: str | None
    client: str | None
    ip: str | None
    user_agent: str | None
    started_at: datetime | None
    last_seen_at: datetime | None
    # active — действует, ended — завершён, lost — вероятно, потерян браузером.
    state: str
    ended_at: datetime | None
    # logout / revoked / cutoff / expired / lost
    end_kind: str | None
    end_label: str
    notes: list["SessionNoteOut"]


class SessionNoteOut(BaseModel):
    at: datetime | None
    text: str


@router.get("/users/{user_id}/sessions", response_model=list[SessionOut])
async def user_sessions(user_id: str, me: Super, db: Db):
    """Сеансы человека, новые сверху: устройство, способ входа, начало, последний заход, когда и почему закончился."""
    user = await _target(db, user_id)
    return [SessionOut(**{**vars(s), "notes": [vars(n) for n in s.notes]}) for s in await session_history.history(db, user)]


class RoomVisitOut(BaseModel):
    id: str
    star_id: str
    star_name: str
    star_kind: str
    channel_id: str
    channel_name: str
    joined_at: datetime
    # None — человек всё ещё в комнате.
    left_at: datetime | None
    end_reason: str | None
    # Чем закончился визит, по-русски; end_detail — причина от голосового сервера как есть.
    end_label: str
    end_detail: str | None
    visitor: bool


@router.get("/users/{user_id}/room-visits", response_model=list[RoomVisitOut])
async def user_room_visits(user_id: str, me: Super, db: Db, limit: int = Query(200, ge=1, le=500)):
    """Посещения комнат человеком, новые сверху: когда вошёл, вышел и чем закончился визит."""
    rows = await db.execute(select(RoomVisit, Star.name, Star.kind).join(Star, Star.id == RoomVisit.star_id)
                            .where(RoomVisit.user_id == user_id)
                            .order_by(RoomVisit.joined_at.desc(), RoomVisit.id).limit(limit))
    return [RoomVisitOut(id=v.id, star_id=v.star_id, star_name=name, star_kind=kind, channel_id=v.channel_id,
                         channel_name=v.channel_name, joined_at=v.joined_at, left_at=v.left_at,
                         end_reason=v.end_reason, end_label=room_visits.label(v.end_reason),
                         end_detail=v.end_detail, visitor=v.visitor)
            for v, name, kind in rows]


class AuthCount(BaseModel):
    event: str
    reason: str | None
    label: str
    events: int
    users: int


class AuthSummaryOut(BaseModel):
    days: int
    keep_days: int
    counts: list[AuthCount]
    # Входы, при которых на похожем устройстве ещё действовал прежний вход: устройство потеряло его само.
    lost_on_device: int
    lost_on_device_users: int


@router.get("/auth-summary", response_model=AuthSummaryOut)
async def auth_summary(me: Super, db: Db, days: int = Query(30, ge=1, le=365)):
    """Почему выходят из аккаунта: сколько отказов, выходов и входов каждого вида за последние дни."""
    since = _now() - timedelta(days=days)
    rows = await db.execute(select(AuthEvent.event, AuthEvent.reason, func.count(), func.count(AuthEvent.user_id.distinct()))
                            .where(AuthEvent.at >= since).group_by(AuthEvent.event, AuthEvent.reason))
    counts = sorted((AuthCount(event=e, reason=r, label=auth_log.label(e, r), events=n, users=u) for e, r, n, u in rows),
                    key=lambda c: (c.event, -c.events))
    lost, lost_users = (await db.execute(select(func.count(), func.count(AuthEvent.user_id.distinct())).where(
        AuthEvent.at >= since, AuthEvent.event == "login", AuthEvent.detail.like(auth_log.LOST_ON_DEVICE + "%")))).one()
    return AuthSummaryOut(days=days, keep_days=settings.AUTH_LOG_DAYS, counts=counts,
                          lost_on_device=lost, lost_on_device_users=lost_users)


async def _target(db: AsyncSession, user_id: str) -> User:
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Пользователь не найден")
    return user


class BlockBody(BaseModel):
    reason: str = Field(default="", max_length=200)


@router.post("/users/{user_id}/block", response_model=AdminUserOut)
async def block_user(user_id: str, body: BlockBody, me: Super, db: Db):
    """Заблокировать на всём ресурсе: войти нельзя, открытые сессии закрываются, с Планет выводит."""
    user = await _target(db, user_id)
    if user.id == me.id:
        raise HTTPException(status_code=400, detail="Себя заблокировать нельзя")
    if user.is_superuser:
        raise HTTPException(status_code=400, detail="Сначала снимите с него роль владельца ресурса")
    user.blocked_at = _now()
    user.blocked_reason = " ".join(body.reason.split()) or None
    await db.commit()
    # Сессии: закрываем соединения; HTTP-запросы с его токеном дальше получают 401.
    await manager.close_user(user.id, 4001)
    star_ids = (await db.execute(select(StarMember.star_id).where(StarMember.user_id == user.id))).scalars().all()
    for star_id in star_ids:
        await voice.evict_user(star_id, user.id)
    return _user_out(user)


@router.delete("/users/{user_id}/block", response_model=AdminUserOut)
async def unblock_user(user_id: str, me: Super, db: Db):
    user = await _target(db, user_id)
    user.blocked_at = None
    user.blocked_reason = None
    await db.commit()
    return _user_out(user)


class PremiumGrantBody(BaseModel):
    # Календарных месяцев (12 — ровно год); None — бессрочный.
    months: int | None = Field(default=None, ge=1, le=120)


@router.put("/users/{user_id}/premium", response_model=AdminUserOut)
async def grant_premium(user_id: str, body: PremiumGrantBody, me: Super, db: Db):
    """Выдать Quazar Premium (подарок или проверка): на N месяцев или бессрочно."""
    user = await _target(db, user_id)
    if user.is_official:
        raise HTTPException(status_code=400, detail="Служебным аккаунтам Premium не нужен")
    await premium.grant(db, user, body.months, me)
    await premium.announce(db, user)
    return _user_out(user)


@router.delete("/users/{user_id}/premium", response_model=AdminUserOut)
async def revoke_premium(user_id: str, me: Super, db: Db):
    user = await _target(db, user_id)
    await premium.revoke(db, user, me)
    await premium.announce(db, user)
    return _user_out(user)


@router.put("/users/{user_id}/business", response_model=AdminUserOut)
async def grant_business(user_id: str, body: PremiumGrantBody, me: Super, db: Db):
    """Выдать подписку «Бизнес»: на N месяцев или бессрочно."""
    user = await _target(db, user_id)
    if user.is_official:
        raise HTTPException(status_code=400, detail="Служебным аккаунтам «Бизнес» не нужен")
    await premium.grant(db, user, body.months, me, plan="business")
    await premium.announce(db, user)
    return _user_out(user)


@router.delete("/users/{user_id}/business", response_model=AdminUserOut)
async def revoke_business(user_id: str, me: Super, db: Db):
    """Новых «Путеводных» не создать; уже созданные работают."""
    user = await _target(db, user_id)
    await premium.revoke(db, user, me, plan="business")
    await premium.announce(db, user)
    return _user_out(user)


@router.put("/users/{user_id}/superuser", response_model=AdminUserOut)
async def grant_superuser(user_id: str, me: Super, db: Db):
    user = await _target(db, user_id)
    if user.blocked_at:
        raise HTTPException(status_code=400, detail="Сначала разблокируйте пользователя")
    user.is_superuser = True
    await db.commit()
    # У суперпользователя Premium бессрочный.
    await premium.announce(db, user)
    return _user_out(user)


@router.delete("/users/{user_id}/superuser", response_model=AdminUserOut)
async def revoke_superuser(user_id: str, me: Super, db: Db):
    user = await _target(db, user_id)
    if user.is_superuser:
        others = (
            await db.execute(
                select(func.count()).select_from(User).where(User.is_superuser.is_(True), User.id != user.id)
            )
        ).scalar_one()
        if not others:
            raise HTTPException(status_code=400, detail="Это последний владелец ресурса — роль снять нельзя")
    user.is_superuser = False
    await db.commit()
    await premium.announce(db, user)
    return _user_out(user)


# --- Звёзды ---------------------------------------------------------------------------


class AdminStarOut(BaseModel):
    id: str
    name: str
    kind: str
    owner_id: str
    owner_name: str | None
    member_count: int
    created_at: datetime
    i_am_member: bool


@router.get("/stars", response_model=list[AdminStarOut])
async def list_stars(
    me: Super,
    db: Db,
    q: str = Query("", max_length=100),
    limit: int = Query(100, ge=1, le=200),
):
    members = (
        select(StarMember.star_id, func.count().label("n")).group_by(StarMember.star_id).subquery()
    )
    mine = select(StarMember.star_id).where(StarMember.user_id == me.id)
    query = (
        select(Star, User.username, func.coalesce(members.c.n, 0))
        .outerjoin(User, User.id == Star.owner_id)
        .outerjoin(members, members.c.star_id == Star.id)
    )
    if q.strip():
        query = query.where(Star.name.ilike(_like(q.strip()), escape="\\"))
    my_ids = set((await db.execute(mine)).scalars().all())
    rows = await db.execute(query.order_by(Star.created_at.desc()).limit(limit))
    return [
        AdminStarOut(
            id=s.id, name=s.name, kind=s.kind, owner_id=s.owner_id, owner_name=owner, member_count=n,
            created_at=s.created_at, i_am_member=s.id in my_ids,
        )
        for s, owner, n in rows.all()
    ]


# --- Жалобы ---------------------------------------------------------------------------


class AdminReportOut(BaseModel):
    id: str
    reporter: AdminUserOut | None
    target: AdminUserOut | None
    reason: str
    comment: str | None
    evidence: list
    created_at: datetime
    resolved_at: datetime | None


@router.get("/reports", response_model=list[AdminReportOut])
async def list_reports(
    me: Super,
    db: Db,
    status_filter: Literal["open", "all"] = Query("open", alias="status"),
    limit: int = Query(100, ge=1, le=200),
):
    query = select(UserReport)
    if status_filter == "open":
        query = query.where(UserReport.resolved_at.is_(None))
    reports = (await db.execute(query.order_by(UserReport.created_at.desc()).limit(limit))).scalars().all()
    ids = {r.reporter_id for r in reports} | {r.target_id for r in reports}
    users = {u.id: _user_out(u) for u in (await db.execute(select(User).where(User.id.in_(ids - {None})))).scalars()}
    return [
        AdminReportOut(
            id=r.id, reporter=users.get(r.reporter_id), target=users.get(r.target_id), reason=r.reason,
            comment=r.comment, evidence=r.evidence or [], created_at=r.created_at, resolved_at=r.resolved_at,
        )
        for r in reports
    ]


@router.post("/reports/{report_id}/resolve", status_code=status.HTTP_204_NO_CONTENT)
async def resolve_report(report_id: str, me: Super, db: Db):
    result = await db.execute(
        update(UserReport)
        .where(UserReport.id == report_id, UserReport.resolved_at.is_(None))
        .values(resolved_at=_now(), resolved_by=me.id)
    )
    await db.commit()
    if not result.rowcount:
        raise HTTPException(status_code=404, detail="Жалоба не найдена или уже разобрана")


# --- Новости об обновлениях ------------------------------------------------------------


class AdminNewsOut(BaseModel):
    version: str
    status: str
    title: str | None
    changes: list[str] | None
    versions: list[str]
    payload: str
    revision: int
    created_at: datetime | None
    updated_at: datetime | None
    updated_by: str | None
    published_at: datetime | None
    published_by: str | None
    merged_into: str | None
    sent: int
    total: int


class AdminNewsList(BaseModel):
    items: list[AdminNewsOut]
    # Сколько человек получит новость, если опубликовать её сейчас.
    recipients: int


class NewsEditBody(BaseModel):
    title: str = Field(max_length=news.MAX_TITLE * 2)
    changes: list[str] = Field(max_length=news.MAX_CHANGES * 2)
    revision: int


class NewsRevisionBody(BaseModel):
    revision: int


async def _news_out(db: AsyncSession, rows: list[NewsRelease]) -> list[AdminNewsOut]:
    versions = [r.version for r in rows]
    counts = dict.fromkeys(versions, (0, 0))
    if versions:
        query = (select(NewsDelivery.version, func.count(), func.count(NewsDelivery.published_at))
                 .where(NewsDelivery.version.in_(versions)).group_by(NewsDelivery.version))
        counts.update({v: (sent, total) for v, total, sent in (await db.execute(query)).all()})
    people = {r.updated_by_id for r in rows} | {r.published_by_id for r in rows}
    names = {u.id: u.username for u in (await db.execute(select(User).where(User.id.in_(people - {None})))).scalars()}
    return [
        AdminNewsOut(
            version=r.version, status=r.status, title=r.title, changes=r.changes, versions=r.versions or [r.version],
            payload=r.payload, revision=r.revision, created_at=r.created_at, updated_at=r.updated_at,
            updated_by=names.get(r.updated_by_id), published_at=r.published_at, published_by=names.get(r.published_by_id),
            merged_into=r.merged_into, sent=counts[r.version][0], total=counts[r.version][1],
        )
        for r in rows
    ]


@router.get("/news", response_model=AdminNewsList)
async def list_news(me: Super, db: Db, limit: int = Query(30, ge=1, le=100)):
    rows = (await db.execute(select(NewsRelease).order_by(NewsRelease.created_at.desc()).limit(limit))).scalars().all()
    return AdminNewsList(items=await _news_out(db, list(rows)), recipients=await news.recipients(db))


async def _one(db: AsyncSession, version: str) -> AdminNewsOut:
    return (await _news_out(db, [await db.get(NewsRelease, version)]))[0]


@router.put("/news/{version}", response_model=AdminNewsOut)
async def edit_news(version: str, body: NewsEditBody, me: Super, db: Db):
    await news.edit_draft(db, version, body.title, body.changes, body.revision, me.id)
    return await _one(db, version)


@router.post("/news/{version}/publish", response_model=AdminNewsOut)
async def publish_news(version: str, body: NewsRevisionBody, me: Super, db: Db):
    await news.publish(db, version, body.revision, me.id)
    return await _one(db, version)


@router.post("/news/{version}/skip", response_model=AdminNewsOut)
async def skip_news(version: str, body: NewsRevisionBody, me: Super, db: Db):
    await news.skip(db, version, body.revision, me.id)
    return await _one(db, version)


@router.post("/news/{version}/test", status_code=status.HTTP_204_NO_CONTENT)
async def test_news(version: str, body: NewsEditBody, me: Super, db: Db):
    """Пробная отправка себе: текст из редактора, даже несохранённый."""
    title, changes = news.clean_text(body.title, body.changes)
    if await db.get(NewsRelease, version) is None:
        raise HTTPException(status_code=404, detail="Новость не найдена")
    await news.notify(db, me.id, f"news-test:{version}:{me.id}:{uuid.uuid4()}",
                      "Проба — видите только вы.\n\n" + news.compose(version, title, changes))
    await db.commit()


# Справочник фраз ожидания Телескопа: пока AI готовит ответ, они сменяют друг друга в случайном порядке.

class WaitPhraseIn(BaseModel):
    text: str = Field(max_length=300)


class WaitPhraseOut(BaseModel):
    id: int
    text: str


def _phrase_text(body: WaitPhraseIn) -> str:
    text = " ".join(body.text.split())
    if not text:
        raise HTTPException(422, "Введите фразу")
    return text


@router.get("/telescope-phrases", response_model=list[WaitPhraseOut])
async def list_wait_phrases(me: Super, db: Db):
    rows = await db.scalars(select(TelescopeWaitPhrase).order_by(TelescopeWaitPhrase.id))
    return [WaitPhraseOut(id=row.id, text=row.text) for row in rows]


@router.post("/telescope-phrases", response_model=WaitPhraseOut, status_code=status.HTTP_201_CREATED)
async def add_wait_phrase(body: WaitPhraseIn, me: Super, db: Db):
    row = TelescopeWaitPhrase(text=_phrase_text(body))
    db.add(row)
    await db.commit()
    return WaitPhraseOut(id=row.id, text=row.text)


@router.put("/telescope-phrases/{phrase_id}", response_model=WaitPhraseOut)
async def edit_wait_phrase(phrase_id: int, body: WaitPhraseIn, me: Super, db: Db):
    row = await db.get(TelescopeWaitPhrase, phrase_id)
    if row is None:
        raise HTTPException(404, "Фраза не найдена")
    row.text = _phrase_text(body)
    await db.commit()
    return WaitPhraseOut(id=row.id, text=row.text)


@router.delete("/telescope-phrases/{phrase_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_wait_phrase(phrase_id: int, me: Super, db: Db):
    row = await db.get(TelescopeWaitPhrase, phrase_id)
    if row is None:
        raise HTTPException(404, "Фраза не найдена")
    await db.delete(row)
    await db.commit()


# Звуки панели созвона (барабаны, гонг…): общие для всех Звёзд. У каждого — значок, подпись, описание и файл.

# У этих звуков есть стандартный файл сайта (web/public/sounds/board/<id>.wav) — к нему можно вернуться.
STANDARD_BOARD_FILES = frozenset({"tada", "rimshot", "gong", "fail"})
MAX_BOARD_SOUNDS = 24


class BoardSoundAdminOut(BaseModel):
    id: str
    name: str
    emoji: str
    description: str
    url: str
    # Файл заменён в «Чёрной дыре», а у звука есть стандартный — можно вернуть.
    can_reset: bool


class BoardSoundIn(BaseModel):
    name: str = Field(max_length=32)
    emoji: str = Field(max_length=16)
    description: str = Field("", max_length=200)


def _board_out(row: BoardSound) -> BoardSoundAdminOut:
    return BoardSoundAdminOut(
        id=row.id, name=row.name, emoji=row.emoji, description=row.description, url=row.url,
        can_reset=row.id in STANDARD_BOARD_FILES and row.url != f"/sounds/board/{row.id}.wav",
    )


def _board_fields(body: BoardSoundIn) -> dict[str, str]:
    name = " ".join(body.name.split())
    emoji = body.emoji.strip()
    if not name:
        raise HTTPException(422, "Нужна подпись")
    if not emoji:
        raise HTTPException(422, "Нужен значок")
    return {"name": name, "emoji": emoji, "description": " ".join(body.description.split())}


async def _board_file(file: UploadFile) -> str:
    data = await file.read(star_assets.BOARD_MAX_BYTES + 1)
    if len(data) > star_assets.BOARD_MAX_BYTES:
        raise HTTPException(413, f"Файл больше {star_assets.BOARD_MAX_BYTES // 1024} КБ")
    detected = star_assets.detect_audio(data)
    if not detected:
        raise HTTPException(422, "Подойдёт звук OGG, MP3, WAV, WebM или M4A")
    return star_assets.save_board_sound(str(uuid.uuid4()), data, detected[1])


async def _board_row(db: AsyncSession, sound_id: str) -> BoardSound:
    row = await db.get(BoardSound, sound_id)
    if row is None:
        raise HTTPException(404, "Звук не найден")
    return row


@router.get("/board-sounds", response_model=list[BoardSoundAdminOut])
async def list_board_sounds(me: Super, db: Db):
    rows = await db.scalars(select(BoardSound).order_by(BoardSound.position, BoardSound.name))
    return [_board_out(row) for row in rows]


@router.post("/board-sounds", response_model=BoardSoundAdminOut, status_code=status.HTTP_201_CREATED)
async def add_board_sound(
    me: Super,
    db: Db,
    name: Annotated[str, Form(max_length=32)],
    emoji: Annotated[str, Form(max_length=16)],
    file: Annotated[UploadFile, File()],
    description: Annotated[str, Form(max_length=200)] = "",
):
    fields = _board_fields(BoardSoundIn(name=name, emoji=emoji, description=description))
    if (await db.scalar(select(func.count()).select_from(BoardSound))) >= MAX_BOARD_SOUNDS:
        raise HTTPException(409, f"Не больше {MAX_BOARD_SOUNDS} звуков")
    last = await db.scalar(select(func.max(BoardSound.position)))
    row = BoardSound(**fields, url=await _board_file(file), position=(last or 0) + 1)
    db.add(row)
    await db.commit()
    return _board_out(row)


@router.put("/board-sounds/{sound_id}", response_model=BoardSoundAdminOut)
async def edit_board_sound(sound_id: str, body: BoardSoundIn, me: Super, db: Db):
    row = await _board_row(db, sound_id)
    for key, value in _board_fields(body).items():
        setattr(row, key, value)
    await db.commit()
    return _board_out(row)


@router.put("/board-sounds/{sound_id}/file", response_model=BoardSoundAdminOut)
async def replace_board_file(sound_id: str, file: Annotated[UploadFile, File()], me: Super, db: Db):
    row = await _board_row(db, sound_id)
    old = row.url
    row.url = await _board_file(file)
    await db.commit()
    star_assets.delete(old)
    return _board_out(row)


@router.delete("/board-sounds/{sound_id}/file", response_model=BoardSoundAdminOut)
async def reset_board_file(sound_id: str, me: Super, db: Db):
    """Вернуть стандартный файл (есть только у прежних четырёх звуков)."""
    row = await _board_row(db, sound_id)
    if row.id not in STANDARD_BOARD_FILES:
        raise HTTPException(409, "У этого звука нет стандартного файла")
    old = row.url
    row.url = f"/sounds/board/{row.id}.wav"
    await db.commit()
    star_assets.delete(old)
    return _board_out(row)


@router.delete("/board-sounds/{sound_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_board_sound(sound_id: str, me: Super, db: Db):
    row = await _board_row(db, sound_id)
    url = row.url
    await db.delete(row)
    await db.commit()
    star_assets.delete(url)


# --- Оплата Quazar Premium: QR-код и подсказка в окне «Купить» ---

class PremiumPaymentOut(BaseModel):
    qr_url: str | None
    note: str


class PremiumPaymentNoteIn(BaseModel):
    note: str = Field("", max_length=premium.PAYMENT_NOTE_MAX)


async def _payment_out(db: AsyncSession) -> PremiumPaymentOut:
    value = await premium.payment(db) or {"qr_url": None, "note": ""}
    return PremiumPaymentOut(**value)


async def _save_payment(db: AsyncSession, **changes) -> str | None:
    """Обновить server_settings.premium_payment; вернуть прежний адрес QR-кода."""
    row = await db.get(ServerSettings, 1)
    current = dict((row.premium_payment if row else None) or {})
    old_qr = current.get("qr_url")
    current.update(changes)
    await db.execute(insert(ServerSettings).values(
        id=1, recording_tracks_enabled=settings.RECORDING_TRACKS_ENABLED, premium_payment=current,
    ).on_conflict_do_update(index_elements=[ServerSettings.id], set_={"premium_payment": current}))
    await db.commit()
    db.expire_all()
    return old_qr


@router.get("/premium-payment", response_model=PremiumPaymentOut)
async def get_premium_payment(me: Super, db: Db):
    return await _payment_out(db)


@router.put("/premium-payment", response_model=PremiumPaymentOut)
async def update_premium_payment(body: PremiumPaymentNoteIn, me: Super, db: Db):
    await _save_payment(db, note=body.note.strip())
    return await _payment_out(db)


@router.put("/premium-payment/qr", response_model=PremiumPaymentOut)
async def upload_premium_qr(file: Annotated[UploadFile, File()], me: Super, db: Db):
    data = await file.read(premium.PAYMENT_QR_MAX_BYTES + 1)
    if len(data) > premium.PAYMENT_QR_MAX_BYTES:
        raise HTTPException(413, f"Картинка больше {premium.PAYMENT_QR_MAX_BYTES // (1024 * 1024)} МБ")
    detected = star_assets.detect("image", data)
    if not detected:
        raise HTTPException(422, "Подойдёт картинка PNG, JPEG, GIF или WebP")
    url = star_assets.save_premium_qr(str(uuid.uuid4()), data, detected[1])
    old = await _save_payment(db, qr_url=url)
    if old and old != url:
        star_assets.delete(old)
    return await _payment_out(db)


@router.delete("/premium-payment/qr", response_model=PremiumPaymentOut)
async def delete_premium_qr(me: Super, db: Db):
    old = await _save_payment(db, qr_url=None)
    if old:
        star_assets.delete(old)
    return await _payment_out(db)
