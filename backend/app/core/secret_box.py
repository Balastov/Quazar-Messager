"""Секреты в базе (ключи API ИИ-провайдеров): шифруем Fernet-ключом, выведенным из JWT_SECRET.

Отдельной переменной окружения не нужно. Сменили JWT_SECRET — сохранённые ключи больше не
расшифровываются (open вернёт None), их нужно ввести заново в «Чёрная дыра → Настройки сервера».
"""

import base64

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.core.config import settings

_INFO = b"quazar server secrets v1"


def _fernet() -> Fernet:
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=_INFO).derive(settings.JWT_SECRET.encode())
    return Fernet(base64.urlsafe_b64encode(key))


def seal(value: str) -> str:
    return _fernet().encrypt(value.encode()).decode("ascii")


def open_sealed(token: str | None) -> str | None:
    """Расшифровать; None — пусто или зашифровано другим ключом (сменили JWT_SECRET)."""
    if not token:
        return None
    try:
        return _fernet().decrypt(token.encode("ascii")).decode()
    except (InvalidToken, ValueError):
        return None
