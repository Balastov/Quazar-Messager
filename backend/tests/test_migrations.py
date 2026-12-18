"""Миграции Alembic: пустая база, база от прежнего старта (create_all + ALTER) и сверка с моделями.

Как и остальные тесты на PostgreSQL — в схеме quazar_test из TEST_DATABASE_URL; без базы — skip.
"""

import os
import unittest

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

import app.main  # noqa: F401 — все модели в Base.metadata
from app.core import migrations
from app.core.database import Base
from app.models.user import User

DATABASE_URL = os.environ.get(
    "TEST_DATABASE_URL", "postgresql+asyncpg://quazar:quazar@localhost:5432/quazar"
)
SCHEMA = "quazar_test"
# Таблицы, которых не было в базе прежнего старта (их создают ревизии после 0001).
AFTER_BASELINE = ["telescope_accounts", "telescope_signin_locks", "telescope_wait_phrases", "board_sounds"]


def _diff(sync_conn):
    ctx = MigrationContext.configure(sync_conn, opts={"compare_type": True})
    return [d for d in compare_metadata(ctx, Base.metadata)
            if not (d[0] == "remove_index" and d[1].name in {"ux_users_username_lower", "ux_users_email_lower",
                                                          # Поиск (ревизия 0009): выражения и pg_trgm — только в миграции.
                                                          "ix_star_messages_text_fts", "ix_star_messages_text_trgm"})]


class MigrationsTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        admin = create_async_engine(DATABASE_URL)
        try:
            async with admin.begin() as conn:
                await conn.execute(text(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE"))
                await conn.execute(text(f"CREATE SCHEMA {SCHEMA}"))
        except Exception as exc:  # noqa: BLE001
            await admin.dispose()
            self.skipTest(f"PostgreSQL недоступна: {exc}")
        await admin.dispose()
        self.engine = create_async_engine(DATABASE_URL, connect_args={"server_settings": {"search_path": SCHEMA}})

    async def asyncTearDown(self):
        async with self.engine.begin() as conn:
            await conn.execute(text(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE"))
        await self.engine.dispose()

    async def version(self):
        async with self.engine.connect() as conn:
            return (await conn.execute(text("SELECT version_num FROM alembic_version"))).scalar_one()

    def test_single_head(self):
        heads = ScriptDirectory.from_config(migrations.alembic_config()).get_heads()
        self.assertEqual(len(heads), 1, f"Несколько голов миграций: {heads} — нужна merge-ревизия")

    async def test_empty_database_gets_the_schema_of_the_models(self):
        await migrations.upgrade(self.engine)
        async with self.engine.connect() as conn:
            self.assertEqual(await conn.run_sync(_diff), [],
                             "Модели и миграции разошлись: alembic revision --autogenerate -m ...")
        head = ScriptDirectory.from_config(migrations.alembic_config()).get_current_head()
        self.assertEqual(await self.version(), head)
        # Повторный старт ничего не меняет.
        await migrations.upgrade(self.engine)
        self.assertEqual(await self.version(), head)
        # Справочник фраз ожидания Телескопа сразу наполнен, без повторов.
        async with self.engine.connect() as conn:
            phrases = (await conn.execute(text("SELECT text FROM telescope_wait_phrases ORDER BY id"))).scalars().all()
        self.assertEqual(len(phrases), 45)
        self.assertEqual(len(set(phrases)), 45)
        self.assertEqual(phrases[0], "I'll be back")
        self.assertIn("Я не понимаю, как ты это делаешь. Я бы не выдержала", phrases)
        self.assertFalse(any("Бэймакс" in phrase or "«" in phrase for phrase in phrases))
        # Звуки панели созвона — прежние четыре, с теми же id и стандартными файлами.
        async with self.engine.connect() as conn:
            sounds = (await conn.execute(text("SELECT id, name, url FROM board_sounds ORDER BY position"))).all()
        self.assertEqual([tuple(row) for row in sounds], [
            ("tada", "Тадам", "/sounds/board/tada.wav"),
            ("rimshot", "Ба-дум-тсс", "/sounds/board/rimshot.wav"),
            ("gong", "Гонг", "/sounds/board/gong.wav"),
            ("fail", "Провал", "/sounds/board/fail.wav"),
        ])

    async def test_database_from_the_previous_startup_is_upgraded_in_place(self):
        """Прод до Alembic: таблицы есть, alembic_version нет, часть поздних колонок не добавлена."""
        async with self.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with AsyncSession(self.engine) as db:
            db.add(User(username="Ваня", phone="+79990000000", password_hash="x"))
            await db.commit()
        async with self.engine.begin() as conn:
            for table in AFTER_BASELINE:
                await conn.execute(text(f"DROP TABLE {table}"))
            await conn.execute(text("ALTER TABLE users DROP COLUMN theme"))
            await conn.execute(text("ALTER TABLE star_bookings DROP COLUMN agenda"))
            await conn.execute(text("ALTER TABLE news_releases DROP COLUMN merged_into"))
        await migrations.upgrade(self.engine)
        async with self.engine.connect() as conn:
            self.assertEqual(await conn.run_sync(_diff), [])
            user = (await conn.execute(text("SELECT username, first_name, theme FROM users"))).one()
            tables = await conn.run_sync(lambda c: inspect(c).get_table_names())
        self.assertEqual(tuple(user), ("Vanya", "Ваня", "quazar"))
        self.assertIn("alembic_version", tables)
        self.assertEqual(await self.version(), ScriptDirectory.from_config(migrations.alembic_config()).get_current_head())


if __name__ == "__main__":
    unittest.main()
