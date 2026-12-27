"""Тестовые аккаунты для стенда (docs/STAND.md): вход по номеру и паролю, без звонка.

    STAND_PASSWORD=… python -m app.seed_stand

Повторный запуск не трогает уже созданные аккаунты. На боевом сайте не работает.
"""
import asyncio
import os
import sys
from urllib.parse import urlsplit

from app.core.accounts import phone_taken, username_taken
from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.core.security import hash_password
from app.models.user import User

PROD_HOSTS = {"quazar-msg.ru", "www.quazar-msg.ru"}

# Номера с кодом 000 никому не выданы. Подтверждёнными их не отмечаем: вход по паролю
# работает только у аккаунтов без подтверждённого телефона (app/api/auth.py).
ACCOUNTS = [
    ("+70000000001", "stand_boss", "Тест", "Суперпользователь", True),
    ("+70000000002", "stand_anna", "Анна", "Тестовая", False),
    ("+70000000003", "stand_boris", "Борис", "Тестовый", False),
    ("+70000000004", "stand_vera", "Вера", "Тестовая", False),
    ("+70000000005", "stand_gleb", "Глеб", "Тестовый", False),
]


def allowed() -> bool:
    """Адрес не задан — это тоже прод: по умолчанию PUBLIC_URL боевой."""
    host = (urlsplit(settings.PUBLIC_URL).hostname or "").lower()
    return bool(host) and host not in PROD_HOSTS


async def seed(db, password: str) -> list[str]:
    created = []
    for phone, username, first_name, last_name, boss in ACCOUNTS:
        if await phone_taken(db, phone) or await username_taken(db, username):
            continue
        db.add(User(phone=phone, username=username, first_name=first_name, last_name=last_name,
                    phone_discoverable=True, is_superuser=boss, password_hash=hash_password(password)))
        created.append(username)
    await db.commit()
    return created


async def main() -> None:
    if not allowed():
        sys.exit("Это боевой сайт (PUBLIC_URL) — тестовые аккаунты здесь не создаются.")
    password = os.environ.get("STAND_PASSWORD", "")
    if len(password) < 12:
        sys.exit("Задайте STAND_PASSWORD: не короче 12 символов.")
    async with AsyncSessionLocal() as db:
        created = await seed(db, password)
    print("Созданы: " + ", ".join(created) if created else "Тестовые аккаунты уже есть, ничего не изменено.")


if __name__ == "__main__":
    asyncio.run(main())
