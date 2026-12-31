"""Quazar Premium: пробный месяц, выдача из «Чёрной дыры», лимиты и напоминания от news_bot.

Покупка — оплата по QR-коду владельца ресурса (картинку и подсказку задают в «Чёрной дыре», payment()),
после неё Premium выдают вручную там же.
"""
from __future__ import annotations

import hashlib
import time
from dataclasses import dataclass
import calendar
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.premium import PremiumGrant
from app.models.user import User

TRIAL_DAYS = 30
FREE_STARS = 2
TRIAL_STARS = 3
PREMIUM_STARS = 5
MOSCOW = ZoneInfo("Europe/Moscow")
MONTHS = ("января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря")


def now() -> datetime:
    return datetime.now(timezone.utc)


def add_months(value: datetime, months: int) -> datetime:
    """Календарные месяцы: 31 января + 1 → 28/29 февраля, 16 ноября + 12 → 16 ноября следующего года."""
    index = value.month - 1 + months
    year, month = value.year + index // 12, index % 12 + 1
    return value.replace(year=year, month=month, day=min(value.day, calendar.monthrange(year, month)[1]))


def human_date(value: datetime) -> str:
    local = value.astimezone(MOSCOW)
    return f"{local.day} {MONTHS[local.month - 1]} {local.year}"


@dataclass(frozen=True)
class PremiumState:
    active: bool
    # trial / purchase / gift / superuser; None — Premium нет.
    kind: str | None
    # Бессрочный — суперпользователь или выдан без срока.
    forever: bool
    until: datetime | None


def state(user: User) -> PremiumState:
    if user.is_superuser:
        return PremiumState(True, "superuser", True, None)
    if not user.premium_active:
        return PremiumState(False, None, False, None)
    return PremiumState(True, user.premium_kind, user.premium_until is None, user.premium_until)


def business(user: User) -> PremiumState:
    """Подписка «Бизнес»: с ней создают «Путеводные». Отдельная от Premium; у суперпользователей — бессрочная."""
    if user.is_superuser:
        return PremiumState(True, "superuser", True, None)
    if not user.business_kind or (user.business_until and user.business_until <= now()):
        return PremiumState(False, None, False, None)
    return PremiumState(True, user.business_kind, user.business_until is None, user.business_until)


def can_create_guide_star(user: User) -> bool:
    """«Путеводные» создают с «Бизнесом». Уже созданные остаются и после его конца."""
    return business(user).active


def star_limit(user: User) -> int | None:
    """Сколько своих Звёзд можно иметь; None — без ограничения (суперпользователь)."""
    if user.is_superuser:
        return None
    current = state(user)
    if not current.active:
        return FREE_STARS
    return TRIAL_STARS if current.kind == "trial" else PREMIUM_STARS


# Лимиты «без Premium / с Premium» (пробный месяц — как Premium). Лимиты Звезды считаются по Premium
# её владельца: платит один, пользуется вся Звезда. Когда Premium заканчивается, ничего не удаляется —
# просто нельзя добавить новое сверх бесплатного лимита.
LIMITS: dict[str, tuple[int, int]] = {
    # Сколько дней хранятся файлы в чатах (по Premium отправителя в момент загрузки).
    "attachment_days": (30, 365),
    # Размер одного файла в чатах и Спутниках, МБ.
    "file_mb": (50, 500),
    # Расшифровка голосовых, минут в день.
    "transcription_minutes": (15, 120),
    # Отложенные сообщения и напоминания, ждущие отправки.
    "scheduled": (10, 500),
    # Закреплённые чаты и контакты в списке.
    "pinned_chats": (5, 50),
    # Своя Звезда (по владельцу): участники, каналы игровой Звезды (постоянные; временные Планеты не в счёт), место под файлы (ГБ).
    "star_members": (50, 200),
    "gaming_satellites": (3, 10),
    "gaming_planets": (5, 15),
    "star_files_gb": (5, 25),
    "stickers": (10, 200),
    "emoji": (10, 200),
    "sounds": (10, 100),
}
# Темы без Premium; остальные можно примерить, а включить — с Premium. Когда Premium кончается,
# показывается тема ветки по умолчанию, а выбор запоминается и вернётся с Premium.
FREE_THEMES = frozenset({"quazar", "dark_matter", "pulsar", "aurora"})
DEFAULT_THEME = {"dark": "quazar", "light": "pulsar"}


def active(user: User | None) -> bool:
    return bool(user) and state(user).active


def limit(user: User | None, name: str) -> int:
    free, paid = LIMITS[name]
    return paid if active(user) else free


def file_bytes(user: User | None) -> int:
    """Предел одного файла в чатах и Спутниках — по Premium загружающего."""
    return limit(user, "file_mb") * 1024 * 1024


def file_limit_text(user: User | None) -> str:
    more = "" if active(user) else f" С Quazar Premium — до {LIMITS['file_mb'][1]} МБ."
    return f"Файл больше {limit(user, 'file_mb')} МБ.{more}"


def star_files_quota_mb(owner: User | None) -> int:
    """Место под файлы Звезды — по Premium владельца; без Premium — STAR_FILES_QUOTA_MB из настроек."""
    free = settings.STAR_FILES_QUOTA_MB
    return max(free, LIMITS["star_files_gb"][1] * 1024) if active(owner) else free


def limits_table() -> dict[str, dict[str, int]]:
    table = {name: {"free": free, "premium": paid} for name, (free, paid) in LIMITS.items()}
    quota = settings.STAR_FILES_QUOTA_MB // 1024
    table["star_files_gb"] = {"free": quota, "premium": max(quota, LIMITS["star_files_gb"][1])}
    return table


def limit_text(user: User | None, name: str, what: str) -> str:
    """«Не больше 10 стикеров. С Quazar Premium — до 200.» — подсказка в ответе на упор в лимит."""
    more = "" if active(user) else f" С Quazar Premium — до {LIMITS[name][1]}."
    return f"Не больше {limit(user, name)} {what}.{more}"


def theme_allowed(user: User | None, theme: str) -> bool:
    return theme in FREE_THEMES or active(user)


PREMIUM_REQUIRED = "Это доступно с Quazar Premium"

STAR_LIMIT_NAMES = ("star_members", "gaming_satellites", "gaming_planets", "stickers", "emoji", "sounds")


def star_limits(owner: User | None) -> dict[str, int | None]:
    """Лимиты Звезды по Premium её владельца. Звёзды владельца ресурса — без лимита участников и
    каналов (как и раньше); None — без ограничения."""
    out: dict[str, int | None] = {name: limit(owner, name) for name in STAR_LIMIT_NAMES}
    out["star_files_gb"] = star_files_quota_mb(owner) // 1024
    if owner is not None and owner.is_superuser:
        out.update(star_members=None, gaming_satellites=None, gaming_planets=None, star_files_gb=None)
    return out


def star_limit_text(owner: User | None, name: str, what: str, by_owner: bool) -> str:
    """Упор в лимит Звезды. Владельцу — что даст его Premium, остальным — что расширить может владелец."""
    value = limit(owner, name)
    if active(owner):
        return f"В Звезде не больше {value} {what}."
    paid = LIMITS[name][1]
    if by_owner:
        return f"Без Quazar Premium в Звезде не больше {value} {what}. С Premium — до {paid}."
    return f"В Звезде не больше {value} {what}. Расширить до {paid} может владелец Звезды с Quazar Premium."


def can_create_work_star(user: User) -> bool:
    """Звёзды «Работа» создают с Premium (пробный тоже). Уже созданные остаются и после его конца."""
    return state(user).active


def phone_hash(phone: str) -> str:
    return hashlib.sha256(f"premium-trial:{settings.JWT_SECRET}:{phone}".encode()).hexdigest()


async def recompute(db: AsyncSession, user: User) -> None:
    """Текущее состояние в users — лучший из действующих периодов: бессрочный, затем самый долгий."""
    at = now()
    grants = (await db.execute(select(PremiumGrant).where(PremiumGrant.user_id == user.id, PremiumGrant.revoked_at.is_(None),
        PremiumGrant.starts_at <= at))).scalars().all()
    user.premium_kind, user.premium_until = _best([g for g in grants if g.plan == "premium"], at)
    user.business_kind, user.business_until = _best([g for g in grants if g.plan == "business"], at)


def _best(grants: list[PremiumGrant], at: datetime) -> tuple[str | None, datetime | None]:
    live = [g for g in grants if g.ends_at is None or g.ends_at > at]
    if not live:
        return None, None
    forever = [g for g in live if g.ends_at is None]
    # Платный или подаренный период важнее пробного, даже если пробный длиннее.
    best = forever[0] if forever else max(live, key=lambda g: (g.kind != "trial", g.ends_at))
    return best.kind, best.ends_at


async def trial_unavailable(db: AsyncSession, user: User) -> str | None:
    """Почему пробный месяц недоступен; None — можно взять."""
    from app.core import zvonok

    if user.is_superuser:
        return "У вас бессрочный Quazar Premium"
    if state(user).active and state(user).kind != "trial":
        return "Quazar Premium уже действует"
    used = (await db.execute(select(PremiumGrant.id).where(PremiumGrant.kind == "trial",
        (PremiumGrant.user_id == user.id) | (PremiumGrant.phone_hash == phone_hash(user.phone))))).first()
    if used:
        return "Пробный месяц уже использован — он даётся один раз на аккаунт и номер телефона"
    if zvonok.required() and user.phone_verified_at is None:
        return "Сначала подтвердите номер телефона: «Настройки → Вход в аккаунт»"
    return None


async def start_trial(db: AsyncSession, user: User) -> None:
    user = (await db.execute(select(User).where(User.id == user.id).with_for_update())).scalar_one()
    reason = await trial_unavailable(db, user)
    if reason:
        raise HTTPException(status_code=409, detail=reason)
    at = now()
    db.add(PremiumGrant(user_id=user.id, kind="trial", starts_at=at, ends_at=at + timedelta(days=TRIAL_DAYS),
                        phone_hash=phone_hash(user.phone)))
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=409, detail="Пробный месяц уже использован — он даётся один раз на аккаунт и номер телефона")
    await recompute(db, user)
    await db.commit()


async def grant(db: AsyncSession, user: User, months: int | None, by: User, plan: str = "premium") -> None:
    """Выдача из «Чёрной дыры»: на N календарных месяцев от текущего конца подписки или бессрочно."""
    at = now()
    current = business(user) if plan == "business" else state(user)
    if months is None:
        ends = None
    else:
        start = current.until if current.active and current.kind != "trial" and current.until else at
        ends = add_months(start, months)
    db.add(PremiumGrant(user_id=user.id, plan=plan, kind="gift", starts_at=at, ends_at=ends, created_by_id=by.id))
    await db.flush()
    await recompute(db, user)
    await db.commit()


async def revoke(db: AsyncSession, user: User, by: User, plan: str = "premium") -> None:
    """Снять подписку: все действующие периоды. Пробный месяц повторно не выдаётся."""
    await db.execute(update(PremiumGrant).where(PremiumGrant.user_id == user.id, PremiumGrant.plan == plan, PremiumGrant.revoked_at.is_(None))
                     .values(revoked_at=now(), revoked_by_id=by.id))
    await recompute(db, user)
    await db.commit()


async def announce(db: AsyncSession, user: User) -> None:
    """Premium выдали, продлили или сняли: открытые приложения узнают сразу, без перезахода.
    Самому — свежий профиль, собеседникам — значок у имени, участникам его Звёзд — новые лимиты."""
    from app.api.stars import _broadcast
    from app.api.users import broadcast_user_updated
    from app.models.star import Star

    await broadcast_user_updated(user, db)
    event = {"type": "star_limits", "limits": star_limits(user), "owner_premium": active(user)}
    for star_id in (await db.execute(select(Star.id).where(Star.owner_id == user.id))).scalars().all():
        await _broadcast(db, star_id, event)


AFTER = ("снова можно будет создавать до {free} Звёзд, и только игровые; темы Premium сменятся на «Квазар» "
         "или «Пульсар»; свой фон чата уберётся в конце месяца; лимиты станут как без Premium. Всё уже "
         "созданное — Звёзды, в том числе рабочие, стикеры и файлы — останется. Выбранная тема вернётся с Premium.")
REMINDERS = (
    # За сколько до конца, ключ и текст напоминания о пробном месяце.
    (timedelta(days=3), "3d", "Пробный Quazar Premium закончится через 3 дня — {date}. После этого " + AFTER),
    (timedelta(days=1), "1d", "Пробный Quazar Premium заканчивается: остался последний день (до {date}). После этого " + AFTER),
)
ENDED = ("Пробный Quazar Premium закончился. Теперь можно создавать до {free} Звёзд, и только игровые; темы Premium "
         "сменились на «Квазар» или «Пульсар», свой фон чата уберётся в конце месяца. Всё созданное осталось и работает. "
         "Продлить Premium можно в настройках: «Quazar Premium» → «Купить».")


async def remind(db: AsyncSession) -> int:
    """Планировщик: напоминания о конце пробного месяца — сообщением от news_bot, каждое один раз."""
    from app.core import news

    at = now()
    queued = 0
    trials = (await db.execute(select(PremiumGrant).where(PremiumGrant.kind == "trial", PremiumGrant.revoked_at.is_(None),
        PremiumGrant.ends_at > at - timedelta(days=2), PremiumGrant.ends_at <= at + timedelta(days=3)))).scalars().all()
    for trial in trials:
        user = await db.get(User, trial.user_id)
        # Купил или получил Premium — о пробном не напоминаем.
        if user is None or (user.premium_kind and user.premium_kind != "trial" and user.premium_active) or user.is_superuser:
            continue
        if trial.ends_at <= at:
            queued += await news.notify(db, user.id, f"premium-trial-ended:{trial.id}", ENDED.format(free=FREE_STARS))
            continue
        left = trial.ends_at - at
        for window, key, template in REMINDERS:
            # Самое близкое к концу напоминание; пропущенные ранние не догоняем.
            if left <= window and (window == REMINDERS[-1][0] or left > REMINDERS[-1][0]):
                queued += await news.notify(db, user.id, f"premium-trial-{key}:{trial.id}",
                                            template.format(date=human_date(trial.ends_at), free=FREE_STARS))
                break
    await db.commit()
    return queued


def next_month_start(value: datetime) -> datetime:
    """Начало следующего календарного месяца по Москве — «в конце месяца»."""
    local = value.astimezone(MOSCOW)
    year, month = (local.year + 1, 1) if local.month == 12 else (local.year, local.month + 1)
    return datetime(year, month, 1, tzinfo=MOSCOW)


async def ended_at(db: AsyncSession, user_id: str) -> datetime | None:
    """Когда у пользователя закончился последний период Premium (истёк или снят); None — не было."""
    grants = (await db.execute(select(PremiumGrant).where(PremiumGrant.user_id == user_id, PremiumGrant.plan == "premium"))).scalars().all()
    ends = [min(t for t in (g.ends_at, g.revoked_at) if t) for g in grants if g.ends_at or g.revoked_at]
    return max(ends) if ends else None


BACKGROUND_SWEEP_SEC = 60 * 60
_backgrounds_checked = float("-inf")


async def sweep_backgrounds(db: AsyncSession) -> int:
    """Свой фон чата — с Quazar Premium того, кто его поставил. Когда Premium закончился, фон
    остаётся до конца этого месяца (по Москве), потом убирается у всех участников.
    Фоны, поставленные до появления этого правила, живут до конца месяца, в котором их поставили."""
    global _backgrounds_checked
    if time.monotonic() - _backgrounds_checked < BACKGROUND_SWEEP_SEC:
        return 0
    _backgrounds_checked = time.monotonic()
    from app.models.attachment import Attachment
    from app.models.chat import Chat, ChatMember
    from app.ws.hub import manager

    at = now()
    rows = (await db.execute(
        select(Chat, Attachment.uploader_id, Attachment.created_at)
        .join(Attachment, Attachment.id == Chat.background_attachment_id, isouter=True)
        .where(Chat.background.is_not(None))
    )).all()
    removed = 0
    for chat, uploader_id, set_at in rows:
        user = await db.get(User, uploader_id) if uploader_id else None
        if user is not None and active(user):
            continue
        since = [t for t in (set_at, await ended_at(db, uploader_id) if uploader_id else None) if t]
        if since and at < next_month_start(max(since)):
            continue
        chat.background, chat.background_attachment_id = None, None
        await db.commit()
        removed += 1
        members = (await db.execute(select(ChatMember.user_id).where(ChatMember.chat_id == chat.id))).scalars().all()
        await manager.broadcast_to_users(list(members), {"type": "chat_background", "chat_id": chat.id,
                                                         "background": None, "changed_by": None})
    return removed


# Оплата Premium: QR-код и подсказка из «Чёрной дыры» (server_settings.premium_payment).
PAYMENT_NOTE_MAX = 500
PAYMENT_QR_MAX_BYTES = 2 * 1024 * 1024


async def payment(db: AsyncSession) -> dict | None:
    """{"qr_url": str | None, "note": str} или None, если оплату ещё не настроили."""
    from app.models.server_settings import ServerSettings

    row = await db.get(ServerSettings, 1)
    value = (row.premium_payment if row else None) or {}
    qr_url, note = value.get("qr_url") or None, (value.get("note") or "").strip()
    return {"qr_url": qr_url, "note": note} if qr_url or note else None
