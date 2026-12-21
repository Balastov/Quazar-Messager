"""Доверенные номера: восстановить доступ к аккаунту через номер близкого человека или коллеги.

Связь односторонняя: номер B доверенный для аккаунта A, но не наоборот. Подтверждение — тем же
способом, что и вход:
- bot — номер есть в Quazar: Quazar_Admin_bot присылает владельцу номера 6 цифр, их вводят на
  устройстве, которое просило код (токен попытки знает только оно);
- call / telegram — номера в Quazar нет (или владелец без устройств): звонок с доверенного номера
  на проверочный номер (+7) или код в Telegram этого номера (другие страны).

Каждое добавление и каждый вход через доверенный номер видны владельцу аккаунта сообщением бота.
"""

import hashlib
import hmac
import logging
import secrets
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import auth_log, device_sessions as sessions, phone_verification as verification, support, zvonok
from app.core.config import settings
from app.core.login_codes import can_sign_in, has_signed_in_device
from app.models.phone_verification import PhoneVerification
from app.models.trusted_phone import TrustedPhone, TrustedPhoneCode
from app.models.user import User

log = logging.getLogger(__name__)
MAX_TRUSTED = 5
# «Карантин»: новый номер начинает пускать в аккаунт только через сутки. Если номер добавил тот,
# кто украл сессию, у владельца есть день, чтобы увидеть сообщение бота и удалить номер.
QUARANTINE = timedelta(hours=24)
CODE_LENGTH = 6
TTL = timedelta(minutes=10)
RESEND_AFTER = timedelta(seconds=60)
MAX_ATTEMPTS = 3
HOURLY_CODES = 5
DAILY_CODES = 10
DAILY_FAILURES = 10
# Цели проверки звонком (phone_verifications.purpose).
CALL_PURPOSE = {"add": "trust", "login": "trusted-login"}
MOSCOW = ZoneInfo("Europe/Moscow")
NOT_TRUSTED = "Этот номер не указан доверенным для аккаунта с таким номером. Проверьте оба номера"


def now() -> datetime:
    return datetime.now(timezone.utc)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def code_digest(row_id: str, code: str) -> str:
    return hmac.new(settings.JWT_SECRET.encode(), f"trusted-code:{row_id}:{code}".encode(), hashlib.sha256).hexdigest()


def pretty(phone: str) -> str:
    digits = phone[1:]
    if phone.startswith("+7") and len(digits) == 11:
        return f"+7 {digits[1:4]} {digits[4:7]}-{digits[7:9]}-{digits[9:]}"
    return phone


def who(user: User) -> str:
    name = user.display_name
    return f"{name} (@{user.username})" if name and name != user.username else f"@{user.username}"


def clock(value: datetime) -> str:
    return value.astimezone(MOSCOW).strftime("%H:%M")


def add_text(account: User, code: str, sent_at: datetime) -> str:
    return (
        "**Вас просят стать доверенным номером**\n\n"
        f"Кто просит: {who(account)}\n"
        f"Код: **{code}**\n"
        f"Когда: запрос в {clock(sent_at)} по Москве, код действует до {clock(sent_at + TTL)}\n"
        f"Зачем: через ваш номер {who(account)} сможет вернуть доступ к своему аккаунту, если потеряет его. "
        "Ваш аккаунт это не затрагивает\n"
        f"Кому передать: только {who(account)} — лично или голосом. Код вводят в настройках Quazar, «Доверенные номера»\n\n"
        "Если вы не знаете, о чём речь, ничего не делайте: без кода номер не добавится."
    )


def login_text(account: User, code: str, device: str, sent_at: datetime) -> str:
    return (
        "**Восстановление доступа через ваш номер**\n\n"
        f"Кто просит: вход в аккаунт {who(account)} — ваш номер указан в нём доверенным\n"
        f"Код: **{code}**\n"
        f"Когда: запрос в {clock(sent_at)} по Москве с устройства «{device}», код действует до {clock(sent_at + TTL)}\n"
        f"Зачем: войти в аккаунт {who(account)}, если владелец потерял к нему доступ\n"
        f"Кому передать: только самому владельцу — лично или голосом, если он сам вас попросил. "
        "Он вводит код на экране входа Quazar, «Войти через доверенный номер»\n\n"
        "Мошенники пишут от имени знакомых: никому не пересылайте код в переписке. "
        "Если сомневаетесь, ничего не делайте — без кода войти нельзя."
    )


def code_used_text(account: User, purpose: str, device: str) -> str:
    if purpose == "add":
        return f"Ваш номер стал доверенным для аккаунта {who(account)}. Отменить это может владелец аккаунта в настройках."
    return f"По коду из этого сообщения выполнен вход в аккаунт {who(account)} на устройстве «{device}»."


def owner_added_text(phone: str) -> str:
    return (
        f"Добавлен доверенный номер {pretty(phone)}. Через него можно вернуть доступ к аккаунту, если вы его потеряете. "
        "Для входа номер заработает через 24 часа.\n"
        "Если это сделали не вы — удалите номер в «Настройки → Вход в аккаунт» и завершите чужие сеансы в «Устройствах»."
    )


def owner_login_text(phone: str, device: str) -> str:
    return (
        f"Выполнен вход через доверенный номер {pretty(phone)} на устройстве «{device}».\n"
        "Если это были не вы — завершите тот сеанс («Настройки → Устройства») и удалите доверенный номер."
    )


async def recipient(db: AsyncSession, phone: str) -> User | None:
    """Владелец номера в Quazar, который увидит код: аккаунт активен и где-то вошёл."""
    user = (await db.execute(select(User).where(User.phone == phone))).scalar_one_or_none()
    if not can_sign_in(user) or not await has_signed_in_device(db, user):
        return None
    return user


def call_method(phone: str) -> str | None:
    method = verification.method_for(phone)
    return method if method == "telegram" or zvonok.configured() else None


async def methods(db: AsyncSession, phone: str) -> list[str]:
    found = ["bot"] if await recipient(db, phone) else []
    call = call_method(phone)
    return found + ([call] if call else [])


async def trusted_row(db: AsyncSession, user_id: str, phone: str) -> TrustedPhone | None:
    return (await db.execute(select(TrustedPhone).where(TrustedPhone.user_id == user_id, TrustedPhone.phone == phone))).scalar_one_or_none()


async def check_can_add(db: AsyncSession, me: User, phone: str) -> None:
    if phone == me.phone:
        raise HTTPException(status_code=400, detail="Это номер вашего аккаунта. Укажите номер другого человека")
    if await trusted_row(db, me.id, phone):
        raise HTTPException(status_code=409, detail="Этот номер уже доверенный")
    count = (await db.execute(select(func.count()).select_from(TrustedPhone).where(TrustedPhone.user_id == me.id))).scalar_one()
    if count >= MAX_TRUSTED:
        raise HTTPException(status_code=400, detail=f"Не больше {MAX_TRUSTED} доверенных номеров. Удалите ненужный")


def active_from(row: TrustedPhone) -> datetime:
    return row.created_at + QUARANTINE


def require_active(row: TrustedPhone) -> None:
    if active_from(row) > now():
        when = active_from(row).astimezone(MOSCOW).strftime("%d.%m в %H:%M")
        raise HTTPException(status_code=403, detail=f"Этот доверенный номер добавлен недавно и начнёт работать {when} по Москве")


async def login_account(db: AsyncSession, phone: str, trusted: str) -> User:
    account = (await db.execute(select(User).where(User.phone == phone))).scalar_one_or_none()
    row = await trusted_row(db, account.id, trusted) if can_sign_in(account) else None
    if not row:
        raise HTTPException(status_code=400, detail=NOT_TRUSTED)
    require_active(row)
    return account


async def _failures_today(db: AsyncSession, user_id: str, purpose: str) -> int:
    return (await db.execute(select(func.coalesce(func.sum(TrustedPhoneCode.attempts), 0)).where(
        TrustedPhoneCode.user_id == user_id, TrustedPhoneCode.purpose == purpose,
        TrustedPhoneCode.created_at >= now() - timedelta(days=1)))).scalar_one()


async def start(db: AsyncSession, account: User, phone: str, purpose: str, method: str | None, ip: str, device: str) -> dict:
    """Начать подтверждение номера phone для аккаунта account. Возвращает данные для экрана проверки."""
    available = await methods(db, phone)
    if method == "bot" and "bot" not in available:
        raise HTTPException(status_code=400, detail="Код в Quazar этому номеру не отправить — подтвердите звонком")
    method = call_method(phone) if method in ("call", "telegram") else method or (available[0] if available else None)
    if not method:
        raise HTTPException(status_code=503, detail="Подтверждение звонком сейчас недоступно")
    if method != "bot":
        attempt, token = await verification.start(db, phone, ip, account.id, purpose=CALL_PURPOSE[purpose])
        return {"method": attempt.method, "token": token, "phone": phone, "call_phone": attempt.call_phone,
                "expires_at": attempt.expires_at, "resend_at": attempt.created_at + RESEND_AFTER}
    target = await recipient(db, phone)
    # Одновременные запросы одного аккаунта — по очереди, иначе лимиты можно обойти.
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": f"quazar-trusted-code:{purpose}:{account.id}"})
    stamp = now()
    await db.execute(delete(TrustedPhoneCode).where(TrustedPhoneCode.created_at < stamp - timedelta(days=2)))
    if await _failures_today(db, account.id, purpose) >= DAILY_FAILURES:
        raise HTTPException(status_code=429, detail="Слишком много неверных кодов. Подтвердите звонком или попробуйте завтра")
    recent = list((await db.execute(select(TrustedPhoneCode.created_at).where(
        TrustedPhoneCode.user_id == account.id, TrustedPhoneCode.purpose == purpose,
        TrustedPhoneCode.created_at >= stamp - timedelta(days=1), TrustedPhoneCode.state != "failed"))).scalars())
    last = max(recent, default=None)
    if last and stamp - last < RESEND_AFTER:
        wait = max(1, int((RESEND_AFTER - (stamp - last)).total_seconds()))
        raise HTTPException(status_code=429, detail=f"Код уже отправлен. Новый можно запросить через {wait} с")
    if len(recent) >= DAILY_CODES or sum(1 for at in recent if at >= stamp - timedelta(hours=1)) >= HOURLY_CODES:
        raise HTTPException(status_code=429, detail="Слишком много запросов кода. Подтвердите звонком или попробуйте позже")
    # Действует только последний код.
    await db.execute(update(TrustedPhoneCode).where(TrustedPhoneCode.user_id == account.id, TrustedPhoneCode.purpose == purpose,
                                                    TrustedPhoneCode.state == "pending").values(state="replaced"))
    code, token = f"{secrets.randbelow(10 ** CODE_LENGTH):0{CODE_LENGTH}d}", secrets.token_urlsafe(32)
    row = TrustedPhoneCode(user_id=account.id, recipient_id=target.id, phone=phone, purpose=purpose, token_hash=digest(token),
                           code_hash="", device_name=device[:160], ip_hash=digest(settings.JWT_SECRET + ":" + ip),
                           created_at=stamp, expires_at=stamp + TTL)
    db.add(row)
    await db.flush()
    row.code_hash = code_digest(row.id, code)
    await db.commit()
    try:
        message = await support.bot_notice(db, target, add_text(account, code, stamp) if purpose == "add" else login_text(account, code, device, stamp))
    except Exception:
        await db.rollback()
        await db.execute(update(TrustedPhoneCode).where(TrustedPhoneCode.id == row.id).values(state="failed"))
        await db.commit()
        raise HTTPException(status_code=503, detail="Не удалось отправить код. Попробуйте позже") from None
    row.message_id = message.id
    await db.commit()
    return {"method": "bot", "token": token, "phone": phone, "call_phone": None,
            "expires_at": row.expires_at, "resend_at": row.created_at + RESEND_AFTER}


def _normalize_code(code: str | None, length: int) -> str | None:
    if code is None:
        return None
    code = "".join(ch for ch in code if not ch.isspace() and ch != "-")
    if len(code) != length or not code.isascii() or not code.isdigit():
        raise HTTPException(status_code=400, detail=f"Код — {length} цифр")
    return code


async def check(db: AsyncSession, token: str, code: str | None, purpose: str, account_id: str | None = None):
    """Проверить попытку. Возвращает (state, account_id, phone, method, device_name, row).

    state: pending / verified / expired / failed. При verified попытка уже израсходована (в той же
    транзакции, что и итог: доверенный номер или вход), коммит — за вызывающим."""
    row = (await db.execute(select(TrustedPhoneCode).where(TrustedPhoneCode.token_hash == digest(token)).with_for_update()
                            .execution_options(populate_existing=True))).scalar_one_or_none()
    if row:
        if row.purpose != purpose or (account_id and row.user_id != account_id):
            raise HTTPException(status_code=404, detail="Проверка не найдена")
        if row.state == "locked":
            raise HTTPException(status_code=429, detail="Слишком много неверных попыток. Запросите новый код")
        if row.state != "pending" or row.expires_at <= now():
            return "expired", row.user_id, row.phone, "bot", row.device_name, row
        code = _normalize_code(code, CODE_LENGTH)
        if code is None:
            return "pending", row.user_id, row.phone, "bot", row.device_name, row
        if await _failures_today(db, row.user_id, purpose) >= DAILY_FAILURES:
            raise HTTPException(status_code=429, detail="Слишком много неверных кодов. Подтвердите звонком или попробуйте завтра")
        if not hmac.compare_digest(row.code_hash, code_digest(row.id, code)):
            row.attempts += 1
            left = MAX_ATTEMPTS - row.attempts
            if left <= 0:
                row.state = "locked"
            await db.commit()
            if left <= 0:
                raise HTTPException(status_code=429, detail="Слишком много неверных попыток. Запросите новый код")
            raise HTTPException(status_code=400, detail=f"Неверный код. Осталось попыток: {left}")
        row.state, row.used_at = "used", now()
        return "verified", row.user_id, row.phone, "bot", row.device_name, row
    call_purpose = CALL_PURPOSE[purpose]
    found = (await db.execute(select(PhoneVerification).where(PhoneVerification.token_hash == verification.digest(token)))).scalar_one_or_none()
    if found and found.method == "telegram":
        code = _normalize_code(code, 6)
    elif code is not None:
        raise HTTPException(status_code=400, detail="Для этой проверки код не нужен: дождитесь звонка")
    attempt, state = await verification.status(db, token, account_id, purpose=call_purpose, code=code)
    if state != "verified":
        return state, attempt.user_id, attempt.phone, attempt.method, None, None
    await verification.consume(db, attempt.phone, token, purpose=call_purpose, user_id=attempt.user_id)
    return "verified", attempt.user_id, attempt.phone, attempt.method, None, None


async def _rewrite(db: AsyncSession, row: TrustedPhoneCode | None, account: User) -> None:
    if row and row.message_id:
        # Код в чате больше не нужен — на его месте остаётся отметка.
        try:
            await support.rewrite_bot_notice(db, row.message_id, code_used_text(account, row.purpose, row.device_name))
        except Exception:  # noqa: BLE001 — главное уже сделано
            log.exception("trusted code notice rewrite failed")


async def _tell_owner(db: AsyncSession, account: User, message: str) -> None:
    try:
        await support.bot_notice(db, account, message)
    except Exception:  # noqa: BLE001 — уведомление не главное
        log.exception("trusted phone owner notice failed")


async def confirm_add(db: AsyncSession, me: User, token: str, code: str | None):
    state, _, phone, method, _, row = await check(db, token, code, "add", me.id)
    if state != "verified":
        return state, None
    await check_can_add(db, me, phone)
    trusted = TrustedPhone(user_id=me.id, phone=phone, method=method, created_at=now())
    db.add(trusted)
    await db.commit()
    await _rewrite(db, row, me)
    await _tell_owner(db, me, owner_added_text(phone))
    return state, trusted


async def confirm_login(db: AsyncSession, token: str, code: str | None, device: str):
    state, account_id, phone, _, _, row = await check(db, token, code, "login")
    if state != "verified":
        return state, None
    account = (await db.execute(select(User).where(User.id == account_id).with_for_update()
                                .execution_options(populate_existing=True))).scalar_one_or_none()
    trusted = await trusted_row(db, account_id, phone) if account else None
    if not can_sign_in(account) or not trusted:
        raise HTTPException(status_code=403, detail="Вход через этот номер больше недоступен")
    require_active(trusted)
    trusted.last_used_at = now()
    device = row.device_name if row else device
    target, access_token = await sessions.create(db, account, device)
    await db.commit()
    await auth_log.login(db, account.id, target.id, "trusted_phone", device)
    await _rewrite(db, row, account)
    await _tell_owner(db, account, owner_login_text(phone, device))
    return state, access_token

