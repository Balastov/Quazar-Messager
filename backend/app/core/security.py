from datetime import datetime, timedelta, timezone
from typing import Optional
import math
import secrets

import bcrypt
from jose import JWTError, jwt

from app.core.config import settings


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


def verify_password(password: str, hashed: str | None) -> bool:
    """Аккаунт без пароля (создан через внешний вход) паролем не открывается."""
    if not hashed:
        return False
    try:
        return bcrypt.checkpw(password.encode(), hashed.encode())
    except ValueError:
        # Испорченный хэш в базе — не пускаем, а не падаем.
        return False


def create_access_token(user_id: str, session_id: str | None = None, *, issued_at: datetime | None = None,
                        expires_at: datetime | None = None, jti: str | None = None, method: str | None = None) -> str:
    payload = {
        "sub": user_id,
        "iat": (issued_at or datetime.now(timezone.utc)).timestamp(),
        "exp": expires_at or datetime.now(timezone.utc) + timedelta(minutes=settings.JWT_ACCESS_EXPIRE_MINUTES),
        "jti": jti or secrets.token_urlsafe(24),
    }
    if session_id:
        payload["sid"] = session_id
    if method:
        # Как вошли — для журнала входов (запись сессии появляется при первом заходе с токеном).
        payload["amr"] = method
    return jwt.encode(payload, settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM)


# Срок жизни решает запись сессии в базе (device_sessions.ensure): он сдвигается с каждым заходом.
# Срок в самом токене проверяется только там, где записи сессии ещё нет.
_SESSION_OPTIONS = {"verify_exp": False}


def token_claims(token: str, *, verify_exp: bool = True) -> dict | None:
    try:
        return jwt.decode(token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM],
                          options=None if verify_exp else _SESSION_OPTIONS)
    except JWTError:
        return None


def decode_token(token: str) -> Optional[str]:
    """Владелец токена по подписи. Действует ли сессия — проверяет device_sessions.ensure."""
    payload = token_claims(token, verify_exp=False)
    return payload.get("sub") if payload else None


# Ответ 401 устройству, чей вход завершило «Катапультирование»: увидев его, приложение стирает ключи
# переписки и выходит. Строка — договор с web/src/auth/eject.ts.
EJECTED_DETAIL = "Катапультирование: ключи на устройстве удалены. Войдите снова"


def token_predates_eject(token: str, user) -> bool:
    """Токен выдан до «Катапультирования» аккаунта."""
    ejected = getattr(user, "ejected_at", None)
    if ejected is None:
        return False
    claims = token_claims(token, verify_exp=False)
    issued = claims.get("iat") if claims else None
    return (isinstance(issued, (int, float)) and not isinstance(issued, bool) and math.isfinite(issued)
            and issued < ejected.timestamp())


def token_is_current(token: str, user) -> bool:
    changed = max((value for value in (getattr(user, "password_changed_at", None),
        getattr(user, "sessions_revoked_at", None)) if value is not None), default=None)
    if changed is None:
        return True
    try:
        claims = jwt.decode(token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM], options=_SESSION_OPTIONS)
        issued = claims.get("iat")
        return (isinstance(issued, (int, float)) and not isinstance(issued, bool) and math.isfinite(issued)
                and issued >= changed.timestamp())
    except (JWTError, TypeError, ValueError, OverflowError):
        return False
