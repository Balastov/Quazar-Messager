"""Тестовые аккаунты стенда: вход по паролю, повторный запуск и запрет на боевом адресе."""
import unittest
from unittest import mock

from sqlalchemy import select

from app import seed_stand
from app.api.auth import login
from app.models.user import User
from app.schemas.user import UserLogin
from tests.stars_base import StarsTestBase


class StandAddressTest(unittest.TestCase):
    def test_prod_and_missing_address_are_refused(self):
        for url, ok in [("https://quazar-msg.ru", False), ("https://www.quazar-msg.ru/", False), ("", False),
                        ("https://QUAZAR-MSG.ru", False), ("https://dev.quazar-msg.ru", True)]:
            with self.subTest(url=url), mock.patch.object(seed_stand.settings, "PUBLIC_URL", url):
                self.assertEqual(seed_stand.allowed(), ok)


class SeedStandTest(StarsTestBase):
    async def test_accounts_can_log_in_and_second_run_changes_nothing(self):
        async with self.Session() as db:
            self.assertEqual(len(await seed_stand.seed(db, "stand-password-1")), len(seed_stand.ACCOUNTS))
            self.assertEqual(await seed_stand.seed(db, "stand-password-2"), [])
            for phone, *_ in seed_stand.ACCOUNTS:
                self.assertTrue((await login(UserLogin(phone=phone, password="stand-password-1"), db)).access_token)
            bosses = (await db.execute(select(User.username).where(User.is_superuser, User.username.like("stand%")))).scalars().all()
            self.assertEqual(bosses, ["stand_boss"])
