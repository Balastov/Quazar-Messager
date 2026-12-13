"""Телескоп: учётки OWUI закрепляются за id пользователя, а не за изменяемым именем.

Нужна PostgreSQL (TEST_DATABASE_URL), схема quazar_test; без базы — skip.
"""

import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import app.main  # noqa: F401 — все модели в Base.metadata
from app.core import telescope
from app.core.database import Base
from app.models.star import Star
from app.models.telescope import TelescopeAccount
from app.models.user import User

DATABASE_URL = os.environ.get(
    "TEST_DATABASE_URL", "postgresql+asyncpg://quazar:quazar@localhost:5432/quazar"
)
SCHEMA = "quazar_test"


class TelescopeAccountsTest(unittest.IsolatedAsyncioTestCase):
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
        async with self.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        self.Session = async_sessionmaker(self.engine, expire_on_commit=False)
        async with self.Session() as db:
            self.alice = User(username="alice", phone="+79990000001", password_hash="x")
            self.bob = User(username="bob", phone="+79990000002", password_hash="x")
            db.add_all([self.alice, self.bob])
            await db.flush()
            self.star = Star(name="Работа", kind="work", owner_id=self.alice.id)
            db.add(self.star)
            await db.commit()
        self.accounts = [
            telescope.Account(quazar_username="Alice", owui_email="Alice@Example.test"),
            telescope.Account(quazar_username="carol", owui_email="carol@example.test"),
        ]
        config = patch.object(telescope, "pilot_config", lambda: SimpleNamespace(accounts=self.accounts))
        config.start()
        self.addCleanup(config.stop)
        star_setting = patch.object(telescope.settings, "TELESCOPE_STAR_ID", self.star.id)
        star_setting.start()
        self.addCleanup(star_setting.stop)

    async def asyncTearDown(self):
        async with self.engine.begin() as conn:
            await conn.execute(text(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE"))
        await self.engine.dispose()

    async def rename(self, user: User, username: str):
        async with self.Session() as db:
            (await db.get(User, user.id)).username = username
            await db.commit()

    async def account(self, user: User):
        async with self.Session() as db:
            return await telescope.account_for(db, self.star.id, "work", user.id)

    async def test_name_from_the_settings_is_bound_once_and_renames_do_not_move_the_account(self):
        async with self.Session() as db:
            await telescope.bind_accounts(db)
            rows = (await db.execute(select(TelescopeAccount.owui_email, TelescopeAccount.user_id))).all()
        self.assertEqual(rows, [("alice@example.test", self.alice.id)])

        await self.rename(self.alice, "alice-new")
        await self.rename(self.bob, "alice")
        self.assertEqual((await self.account(self.alice)).owui_email, "Alice@Example.test")
        self.assertIsNone(await self.account(self.bob))

    async def test_user_registered_after_start_is_bound_on_first_visit(self):
        carol = User(username="carol", phone="+79990000003", password_hash="x")
        async with self.Session() as db:
            db.add(carol)
            await db.commit()
        self.assertEqual((await self.account(carol)).owui_email, "carol@example.test")
        await self.rename(carol, "carol-renamed")
        self.assertEqual((await self.account(carol)).owui_email, "carol@example.test")

    async def test_explicit_user_id_in_the_settings_rebinds_the_account(self):
        async with self.Session() as db:
            await telescope.bind_accounts(db)
        self.accounts[0] = telescope.Account(quazar_user_id=self.bob.id, owui_email="alice@example.test")
        self.assertEqual((await self.account(self.bob)).owui_email, "alice@example.test")
        self.assertIsNone(await self.account(self.alice))

    async def test_account_removed_from_the_settings_is_no_longer_available(self):
        async with self.Session() as db:
            await telescope.bind_accounts(db)
        self.accounts.pop(0)
        self.assertIsNone(await self.account(self.alice))

    async def test_star_detail_shows_telescope_only_to_the_bound_user(self):
        from app.api import stars as stars_api
        from app.models.star import StarMember

        async with self.Session() as db:
            db.add_all([StarMember(star_id=self.star.id, user_id=self.alice.id, role="owner"),
                        StarMember(star_id=self.star.id, user_id=self.bob.id, role="member")])
            await db.commit()
        async with self.Session() as db:
            star = await db.get(Star, self.star.id)
            for user, expected in ((self.alice, True), (self.bob, False)):
                me = await db.get(StarMember, (self.star.id, user.id))
                self.assertIs((await stars_api._detail(db, star, me)).telescope_enabled, expected)

    async def test_three_free_password_attempts_then_ten_thirty_minutes_and_three_hours(self):
        from datetime import datetime, timedelta, timezone

        from fastapi import HTTPException
        from app.models.telescope import TelescopeSignInLock

        async def fail():
            async with self.Session() as db:
                await telescope.check_signin_lock(db, self.alice.id)
                return await telescope.signin_failed(db, self.alice.id)

        async def unlock():
            async with self.Session() as db:
                lock = await db.get(TelescopeSignInLock, self.alice.id)
                lock.locked_until = datetime.now(timezone.utc) - timedelta(seconds=1)
                await db.commit()

        self.assertIn("Осталось попыток без ожидания: 2", (await fail()).detail)
        self.assertIn("Осталось попыток без ожидания: 1", (await fail()).detail)
        penalties = []
        for _ in range(4):
            error = await fail()
            penalties.append(error.detail["penalty"])
            retry_at = datetime.fromisoformat(error.detail["retry_at"])
            async with self.Session() as db:
                with self.assertRaises(HTTPException) as locked:
                    await telescope.check_signin_lock(db, self.alice.id)
            self.assertEqual(locked.exception.status_code, 429)
            self.assertEqual(locked.exception.detail["penalty"], penalties[-1])
            self.assertEqual(datetime.fromisoformat(locked.exception.detail["retry_at"]), retry_at)
            await unlock()
        self.assertEqual(penalties, ["10 минут", "30 минут", "3 часа", "3 часа"])

        async with self.Session() as db:
            await telescope.signin_succeeded(db, self.alice.id)
            await db.commit()
        self.assertIn("Осталось попыток без ожидания: 2", (await fail()).detail)

    async def test_password_counter_restarts_after_a_quiet_day(self):
        from datetime import datetime, timedelta, timezone
        from app.models.telescope import TelescopeSignInLock

        async with self.Session() as db:
            db.add(TelescopeSignInLock(user_id=self.alice.id, failures=5,
                                       last_failed_at=datetime.now(timezone.utc) - timedelta(days=2)))
            await db.commit()
        async with self.Session() as db:
            await telescope.check_signin_lock(db, self.alice.id)
            self.assertIn("Осталось попыток без ожидания: 2", (await telescope.signin_failed(db, self.alice.id)).detail)

    async def test_other_stars_and_gaming_stars_have_no_telescope(self):
        async with self.Session() as db:
            self.assertIsNone(await telescope.account_for(db, "another-star", "work", self.alice.id))
            self.assertIsNone(await telescope.account_for(db, self.star.id, "gaming", self.alice.id))


if __name__ == "__main__":
    unittest.main()
