"""Окружение Alembic.

Backend при старте сам вызывает миграции (app/core/migrations.py) и передаёт сюда своё
соединение через config.attributes["connection"]. Из командной строки (`alembic ...`)
подключаемся к DATABASE_URL сами.
"""

import asyncio

from alembic import context
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import settings
from app.core.database import Base
import app.main  # noqa: F401 — все модели регистрируются в Base.metadata при импорте приложения

target_metadata = Base.metadata

# Индексы, которых нет в моделях: их создаёт базовая ревизия, и на старых данных они могут
# не создаться (дубликаты ников/почты без учёта регистра). Автогенерация их не трогает.
_UNMODELED_INDEXES = {"ux_users_username_lower", "ux_users_email_lower"}


def _include_object(obj, name, type_, reflected, compare_to) -> bool:
    return not (type_ == "index" and reflected and compare_to is None and name in _UNMODELED_INDEXES)


def _run(connection) -> None:
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        compare_type=True,
        include_object=_include_object,
    )
    with context.begin_transaction():
        context.run_migrations()


async def _run_online() -> None:
    engine = create_async_engine(settings.DATABASE_URL)
    try:
        async with engine.connect() as conn:
            await conn.run_sync(_run)
            await conn.commit()
    finally:
        await engine.dispose()


if context.is_offline_mode():
    context.configure(url=settings.DATABASE_URL, target_metadata=target_metadata, literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()
else:
    connection = context.config.attributes.get("connection")
    if connection is not None:
        _run(connection)
    else:
        asyncio.run(_run_online())
