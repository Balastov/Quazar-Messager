"""Миграции схемы БД (Alembic) при старте backend.

Ревизии — в backend/migrations/versions. Backend применяет их сам до приёма запросов
(app/main.py, lifespan), под advisory-блокировкой PostgreSQL: если стартуют два процесса,
второй дождётся первого и увидит, что применять уже нечего.
"""

import logging
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import AsyncEngine

log = logging.getLogger(__name__)

BACKEND_DIR = Path(__file__).resolve().parents[2]
# Произвольный постоянный ключ pg_advisory_lock: «миграции Quazar».
_LOCK_KEY = 0x5155415A


def alembic_config(connection: Connection | None = None) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    if connection is not None:
        cfg.attributes["connection"] = connection
    return cfg


def _upgrade(connection: Connection, revision: str) -> None:
    command.upgrade(alembic_config(connection), revision)


async def upgrade(engine: AsyncEngine, revision: str = "head") -> None:
    async with engine.connect() as conn:
        await conn.execute(text("SELECT pg_advisory_lock(:key)"), {"key": _LOCK_KEY})
        await conn.commit()
        try:
            await conn.run_sync(_upgrade, revision)
            await conn.commit()
        except BaseException:
            # Соединение с блокировкой не возвращаем в пул: закрытие снимает блокировку.
            await conn.invalidate()
            raise
        await conn.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": _LOCK_KEY})
        await conn.commit()
