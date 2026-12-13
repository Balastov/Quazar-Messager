"""ИИ-агенты (Claude, ChatGPT, свой): подключение по промпту с одноразовым кодом.

Человек в Настройках выбирает рабочие Звёзды и права и получает промпт с кодом QZA-… на 10 минут.
Агент меняет код на ключ qza.<id>.<secret> (POST /agent/v1/exchange) и дальше действует от имени
человека — только в этих Звёздах и только с этими правами. Ключ живёт AGENT_IDLE_DAYS без обращений,
отзывается в Настройках сразу. «Выйти на других устройствах», смена пароля и блокировка аккаунта
отключают и агентов.

Код и ключ в базе — только SHA-256. Что сделал агент, видно: сообщения подписаны «через ИИ-агента»,
действия — в журнале Звезды, подключение — в «Активности» и журнале входов («Чёрная дыра»).
Личные чаты, контакты, телефон и настройки аккаунта агенту недоступны вовсе.
"""
from __future__ import annotations

import hashlib
import secrets
import time
from contextvars import ContextVar
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import auth_log, inbox
from app.core.device_sessions import cutoff
from app.models.agent import AgentClient, AgentCode, AgentGrant
from app.models.star import Star, StarMember
from app.models.user import User

CODE_TTL = timedelta(minutes=10)
AGENT_IDLE_DAYS = 90
TOKEN_PREFIX = "qza"
REFRESH_PREFIX = "qzr"
CODE_PREFIX = "QZA"
# Crockford base32: без I, L, O, U — их не спутать при переписывании.
ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

# Права агента: код → (подпись, включено ли по умолчанию). «Видеть» — всегда.
SCOPES: dict[str, tuple[str, bool]] = {
    "rooms": ("Видеть Звёзды, комнаты, кто где и брони", True),
    "bookings": ("Бронировать комнаты и отменять свои брони", True),
    "invite": ("Звать людей в комнату и создавать гостевые ссылки", False),
    "read": ("Читать Спутники", True),
    "post": ("Писать в Спутники от вашего имени", False),
    "tasks": ("Создавать задачи, назначать и менять статус", True),
    "recaps": ("Читать записи встреч и подводить итоги", True),
}
REQUIRED = {"rooms"}

# Кто сейчас действует: имя агента — для подписи сообщений и журнала Звезды.
acting_agent: ContextVar[str | None] = ContextVar("acting_agent", default=None)

# Подбор кода: не больше EXCHANGE_TRIES неудачных обменов с одного адреса за EXCHANGE_WINDOW секунд.
EXCHANGE_TRIES = 10
EXCHANGE_WINDOW = 600
_failures: dict[str, list[float]] = {}
_last_cleanup = float("-inf")


def now() -> datetime:
    return datetime.now(timezone.utc)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def new_code() -> str:
    raw = "".join(secrets.choice(ALPHABET) for _ in range(16))
    return f"{CODE_PREFIX}-" + "-".join(raw[i:i + 4] for i in range(0, 16, 4))


def normalize_code(value: str) -> str:
    """«qza-abcd efgh…», с O вместо 0 и I вместо 1, — к виду QZA-XXXX-XXXX-XXXX-XXXX."""
    raw = "".join(ch for ch in value.upper() if ch.isalnum())
    if raw.startswith(CODE_PREFIX):
        raw = raw[len(CODE_PREFIX):]
    raw = raw.translate(str.maketrans({"O": "0", "I": "1", "L": "1"}))
    if len(raw) != 16 or any(ch not in ALPHABET for ch in raw):
        return ""
    return f"{CODE_PREFIX}-" + "-".join(raw[i:i + 4] for i in range(0, 16, 4))


def clean_scopes(scopes: list[str]) -> list[str]:
    return [s for s in SCOPES if s in set(scopes) | REQUIRED]


async def work_stars(db: AsyncSession, user_id: str) -> list[Star]:
    """Рабочие Звёзды, где человек — участник: только в них можно пустить агента."""
    rows = await db.execute(
        select(Star).join(StarMember, StarMember.star_id == Star.id)
        .where(StarMember.user_id == user_id, Star.kind == "work").order_by(Star.name)
    )
    return list(rows.scalars())


async def create_code(db: AsyncSession, user: User, star_ids: list[str], scopes: list[str]) -> tuple[str, datetime]:
    allowed = {s.id for s in await work_stars(db, user.id)}
    chosen = [s for s in dict.fromkeys(star_ids) if s in allowed]
    if not chosen:
        raise HTTPException(status_code=422, detail="Выберите хотя бы одну рабочую Звезду")
    code = new_code()
    expires = now() + CODE_TTL
    db.add(AgentCode(user_id=user.id, code_hash=digest(code), scopes=clean_scopes(scopes), star_ids=chosen,
                     created_at=now(), expires_at=expires))
    await db.commit()
    return code, expires


def _limited(ip: str) -> bool:
    moment = time.monotonic()
    recent = [t for t in _failures.get(ip, []) if moment - t < EXCHANGE_WINDOW]
    _failures[ip] = recent
    if len(_failures) > 10_000:
        for key in [k for k, v in _failures.items() if not v]:
            del _failures[key]
    return len(recent) >= EXCHANGE_TRIES


def _failed(ip: str) -> None:
    _failures.setdefault(ip, []).append(time.monotonic())


async def exchange(db: AsyncSession, code: str, name: str | None, ip: str) -> tuple[AgentGrant, str]:
    """Код из промпта → ключ. Код одноразовый: второй обмен того же кода не пройдёт."""
    if _limited(ip):
        raise HTTPException(status_code=429, detail="Слишком много попыток. Попросите у человека новый код через 10 минут")
    normalized = normalize_code(code)
    row = (await db.execute(
        update(AgentCode)
        .where(AgentCode.code_hash == digest(normalized), AgentCode.used_at.is_(None), AgentCode.expires_at > now(),
               AgentCode.client_id.is_(None))
        .values(used_at=now())
        .returning(AgentCode.user_id, AgentCode.scopes, AgentCode.star_ids)
    )).first() if normalized else None
    if not row:
        await db.rollback()
        _failed(ip)
        raise HTTPException(status_code=401, detail="Код не подходит: истёк, уже использован или набран с ошибкой. "
                                                    "Попросите человека создать новый (Настройки → ИИ-агенты)")
    user_id, scopes, star_ids = row
    user = await db.get(User, user_id)
    if not user or user.blocked_at:
        await db.rollback()
        raise HTTPException(status_code=401, detail="Аккаунт недоступен")
    grant, key, _ = await issue(db, user_id, name, scopes, star_ids)
    return grant, key


async def issue(db: AsyncSession, user_id: str, name: str | None, scopes: list[str], star_ids: list[str],
                client_id: str | None = None, via: str | None = None) -> tuple[AgentGrant, str, str | None]:
    """Новое подключение: ключ (и refresh-токен — для коннектора), запись в журнал входов и в «Активность»."""
    label = " ".join((name or "").split())[:48] or "ИИ-агент"
    secret = secrets.token_urlsafe(32)
    refresh = secrets.token_urlsafe(32) if client_id else None
    grant = AgentGrant(user_id=user_id, name=label, token_hash=digest(secret), scopes=scopes, star_ids=star_ids,
                       created_at=now(), expires_at=now() + timedelta(days=AGENT_IDLE_DAYS), client_id=client_id,
                       refresh_hash=digest(refresh) if refresh else None)
    db.add(grant)
    await db.commit()
    names = [s.name for s in await work_stars(db, user_id) if s.id in set(star_ids)]
    how = f" (коннектор, {via})" if via else ""
    await auth_log.record(db, "agent", user_id=user_id, reason="connected",
                          detail=f"«{label}»{how}, Звёзды: {', '.join(names) or '—'}; права: {', '.join(scopes)}")
    await inbox.notify(db, [user_id], "agent_connected", f"Подключён ИИ-агент «{label}»",
                       f"Звёзды: {', '.join(names) or '—'}. Не вы подключали? Отключите: Настройки → ИИ-агенты.",
                       {"grant_id": grant.id})
    return grant, f"{TOKEN_PREFIX}.{grant.id}.{secret}", f"{REFRESH_PREFIX}.{grant.id}.{refresh}" if refresh else None


def alive(grant: AgentGrant, user: User | None, moment: datetime) -> bool:
    """Подключение действует: не отозвано, не истекло, человек не заблокирован и не «вышел везде» после него."""
    edge = cutoff(user) if user else None
    return not (grant.revoked_at or grant.expires_at <= moment or not user or user.blocked_at
                or (edge is not None and edge > grant.created_at))


async def authenticate(db: AsyncSession, authorization: str | None) -> tuple[AgentGrant, User]:
    """Заголовок Authorization: Bearer qza.<id>.<secret> → подключение и человек."""
    denied = HTTPException(status_code=401, detail="Ключ агента не действует. Попросите человека подключить вас заново "
                                                   "(Настройки → ИИ-агенты)", headers={"WWW-Authenticate": "Bearer"})
    token = (authorization or "").removeprefix("Bearer ").strip()
    parts = token.split(".")
    if len(parts) != 3 or parts[0] != TOKEN_PREFIX:
        raise denied
    grant = await db.get(AgentGrant, parts[1])
    if not grant or not secrets.compare_digest(grant.token_hash, digest(parts[2])):
        raise denied
    moment = now()
    user = await db.get(User, grant.user_id)
    if not alive(grant, user, moment):
        raise denied
    if not grant.last_used_at or grant.last_used_at < moment - timedelta(minutes=1):
        grant.last_used_at = moment
        grant.expires_at = moment + timedelta(days=AGENT_IDLE_DAYS)
        await db.commit()
    return grant, user


def require(grant: AgentGrant, scope: str, star_id: str | None = None) -> None:
    """Право и Звезда — из подключения; права самого человека в Звезде проверят обычные обработчики."""
    if scope not in grant.scopes:
        raise HTTPException(status_code=403, detail=f"Этого агенту не разрешили: «{SCOPES[scope][0]}». "
                                                    "Человек может добавить право, подключив агента заново")
    if star_id is not None and star_id not in grant.star_ids:
        raise HTTPException(status_code=403, detail="Эта Звезда агенту не доступна")


async def revoke(db: AsyncSession, user_id: str, grant_id: str) -> AgentGrant:
    grant = await db.get(AgentGrant, grant_id)
    if not grant or grant.user_id != user_id:
        raise HTTPException(status_code=404, detail="Агент не найден")
    if not grant.revoked_at:
        grant.revoked_at = now()
        await db.commit()
        await auth_log.record(db, "agent", user_id=user_id, reason="revoked", detail=f"«{grant.name}»")
    return grant


async def cleanup(db: AsyncSession) -> int:
    """Планировщик: старые коды и давно отключённые агенты — из базы. Раз в час."""
    from sqlalchemy import delete, exists, func

    global _last_cleanup
    if time.monotonic() - _last_cleanup < 3600:
        return 0
    _last_cleanup = time.monotonic()
    gone = now() - timedelta(days=1)
    codes = await db.execute(delete(AgentCode).where(AgentCode.expires_at < gone))
    # Коннекторы, которые зарегистрировались, но 30 дней ни разу не подключались (или давно не подключались).
    idle = now() - timedelta(days=30)
    clients = await db.execute(delete(AgentClient).where(
        func.coalesce(AgentClient.last_used_at, AgentClient.created_at) < idle,
        ~exists().where(AgentGrant.client_id == AgentClient.id, AgentGrant.revoked_at.is_(None),
                        AgentGrant.expires_at > now())))
    grants = await db.execute(delete(AgentGrant).where(
        (AgentGrant.revoked_at < now() - timedelta(days=30)) | (AgentGrant.expires_at < now() - timedelta(days=30))))
    await db.commit()
    return codes.rowcount + grants.rowcount + clients.rowcount


def reset_for_tests() -> None:
    global _last_cleanup
    _failures.clear()
    _last_cleanup = float("-inf")
