"""Профиль другого человека: GET /users/{id} — те же поля, что в поиске."""

import unittest

from app.api import users as api
from app.models.user import User
from app.schemas.user import UserOut
from tests.stars_base import StarsTestBase


class TestUserProfile(StarsTestBase):
    async def profile(self, name: str, viewer: str = "alice") -> UserOut:
        return UserOut.model_validate(await self.call(api.get_user, self.users[name].id, user=viewer))

    async def test_shows_public_fields_and_phone_only_when_findable(self):
        async with self.Session() as db:
            bob = await db.get(User, self.users["bob"].id)
            bob.first_name, bob.last_name, bob.phone_discoverable = "Боб", "Петров", True
            await db.commit()
        out = await self.profile("bob")
        self.assertEqual((out.username, out.display_name), (self.users["bob"].username, "Боб Петров"))
        self.assertEqual(out.phone, self.users["bob"].phone)

        async with self.Session() as db:
            (await db.get(User, self.users["bob"].id)).phone_discoverable = False
            await db.commit()
        self.assertIsNone((await self.profile("bob")).phone)
        self.assertNotIn("email", UserOut.model_fields)

    async def test_unknown_and_deactivated_users_are_not_found(self):
        await self.expect_error(404, api.get_user, "00000000-0000-0000-0000-000000000000", user="alice")
        async with self.Session() as db:
            (await db.get(User, self.users["carol"].id)).is_active = False
            await db.commit()
        await self.expect_error(404, api.get_user, self.users["carol"].id, user="alice")


class TestTheme(StarsTestBase):
    """Тема оформления — одна на аккаунт, видна только своим устройствам."""

    async def test_theme_is_saved_and_sent_only_to_own_devices(self):
        from unittest import mock

        from pydantic import ValidationError

        from app.schemas.user import MeOut, UpdateProfile

        alice = self.users["alice"].id

        async def update(body):
            # Как в запросе: пользователь загружен в той же сессии, что и обработчик.
            async with self.Session() as db:
                return await api.update_me(body, current_user=await db.get(User, alice), db=db)

        bob = self.users["bob"].id
        async with self.Session() as db:
            self.assertEqual(MeOut.model_validate(await db.get(User, alice)).theme, "quazar")  # по умолчанию

        with mock.patch.object(api, "get_direct_chat_partner_ids", mock.AsyncMock(return_value=[bob])):
            self.events.clear()
            out = await update(UpdateProfile(theme="pulsar"))
            self.assertEqual(MeOut.model_validate(out).theme, "pulsar")
            self.assertEqual({uid for uid, _ in self.events}, {alice})  # собеседнику — ничего
            self.assertEqual(self.events[0][1]["user"]["theme"], "pulsar")

            # Имя меняют — собеседник узнаёт, но темы в его версии профиля нет.
            self.events.clear()
            await update(UpdateProfile(first_name="Алиса"))
            peer = [e for uid, e in self.events if uid == bob]
            self.assertEqual(len(peer), 1)
            self.assertNotIn("theme", peer[0]["user"])

        with self.assertRaises(ValidationError):
            UpdateProfile(theme="neon")
        async with self.Session() as db:
            self.assertEqual((await db.get(User, alice)).theme, "pulsar")


class TestThemeBranches(StarsTestBase):
    """Светлая и тёмная ветки тем: режим и последняя тема в каждой ветке — на сервере."""

    async def update(self, **body):
        from app.schemas.user import MeOut, UpdateProfile

        async with self.Session() as db:
            user = await db.get(User, self.users["alice"].id)
            return MeOut.model_validate(await api.update_me(UpdateProfile(**body), current_user=user, db=db))

    async def test_new_user_follows_the_system_with_empty_branches(self):
        from app.schemas.user import MeOut

        async with self.Session() as db:
            me = MeOut.model_validate(await db.get(User, self.users["alice"].id))
        self.assertEqual((me.theme_mode, me.theme_light, me.theme_dark), ("system", None, None))

    async def test_mode_and_branch_themes_are_saved_without_telling_peers(self):
        from unittest import mock

        bob = self.users["bob"].id
        with mock.patch.object(api, "get_direct_chat_partner_ids", mock.AsyncMock(return_value=[bob])):
            self.events.clear()
            me = await self.update(theme_mode="dark", theme_dark="dark_matter", theme="dark_matter")
            self.assertEqual((me.theme_mode, me.theme_dark, me.theme), ("dark", "dark_matter", "dark_matter"))
            self.assertNotIn(bob, {uid for uid, _ in self.events})
            me = await self.update(theme_light="pulsar")  # случайная светлая — запомнили, режим тот же
            self.assertEqual((me.theme_mode, me.theme_light, me.theme_dark), ("dark", "pulsar", "dark_matter"))

    async def test_theme_from_an_old_client_lands_in_its_branch(self):
        me = await self.update(theme="pulsar")  # «как в системе» — режим не трогаем
        self.assertEqual((me.theme_mode, me.theme_light), ("system", "pulsar"))
        await self.update(theme_mode="dark")
        me = await self.update(theme="pulsar")  # постоянный режим — переходим в ветку темы
        self.assertEqual((me.theme_mode, me.theme_light, me.theme_dark), ("light", "pulsar", None))
        me = await self.update(theme="quazar")
        self.assertEqual((me.theme_mode, me.theme_light, me.theme_dark), ("dark", "pulsar", "quazar"))

    async def test_a_theme_goes_only_to_its_own_branch(self):
        from pydantic import ValidationError

        from app.schemas.user import UpdateProfile

        for bad in ({"theme_light": "quazar"}, {"theme_dark": "pulsar"}, {"theme_mode": "auto"}):
            with self.assertRaises(ValidationError):
                UpdateProfile(**bad)


class TestPremiumThemes(StarsTestBase):
    """Темы Quazar Premium: без Premium их не сохранить, а когда Premium кончается — показываются
    «Квазар» или «Пульсар», выбор при этом хранится и возвращается с Premium."""

    async def update(self, **body):
        from app.schemas.user import MeOut, UpdateProfile

        async with self.Session() as db:
            user = await db.get(User, self.users["alice"].id)
            return MeOut.model_validate(await api.update_me(UpdateProfile(**body), current_user=user, db=db))

    async def set_premium(self, until):
        async with self.Session() as db:
            user = await db.get(User, self.users["alice"].id)
            user.premium_kind, user.premium_until = ("gift", until) if until else (None, None)
            await db.commit()

    async def me(self):
        from app.schemas.user import MeOut

        async with self.Session() as db:
            return MeOut.model_validate(await db.get(User, self.users["alice"].id))

    async def test_free_themes_and_premium_ones(self):
        from datetime import datetime, timedelta, timezone

        from fastapi import HTTPException

        me = await self.update(theme_mode="dark", theme_dark="dark_matter", theme_light="aurora")
        self.assertEqual((me.theme_dark, me.theme_light), ("dark_matter", "aurora"))
        for body in ({"theme_dark": "nebula"}, {"theme": "venus"}, {"theme_light": "ice_comet"}):
            with self.assertRaises(HTTPException) as ctx:
                await self.update(**body)
            self.assertEqual(ctx.exception.status_code, 403)

        await self.set_premium(datetime.now(timezone.utc) + timedelta(days=5))
        me = await self.update(theme="mars", theme_light="venus")
        self.assertEqual((me.theme, me.theme_dark, me.theme_light), ("mars", "mars", "venus"))

        # Premium закончился: показываем тему ветки по умолчанию, выбор хранится.
        await self.set_premium(datetime.now(timezone.utc) - timedelta(minutes=1))
        me = await self.me()
        self.assertEqual((me.theme, me.theme_dark, me.theme_light), ("quazar", "quazar", "pulsar"))
        async with self.Session() as db:
            stored = await db.get(User, self.users["alice"].id)
            self.assertEqual((stored.theme_dark, stored.theme_light), ("mars", "venus"))
        await self.set_premium(datetime.now(timezone.utc) + timedelta(days=5))
        self.assertEqual((await self.me()).theme_dark, "mars")


class TestThemeLists(unittest.TestCase):
    """Без базы: в каждой ветке по пять тем, чужая ветка не принимается."""

    def test_five_themes_per_branch(self):
        from pydantic import ValidationError

        from app.schemas.user import DARK_THEMES, LIGHT_THEMES, UpdateProfile

        self.assertEqual(LIGHT_THEMES, {"pulsar", "venus", "ice_comet", "solar_wind", "aurora"})
        self.assertEqual(DARK_THEMES, {"quazar", "dark_matter", "nebula", "mars", "black_hole"})
        self.assertEqual(UpdateProfile(theme_light="aurora", theme_dark="black_hole").theme_dark, "black_hole")
        with self.assertRaises(ValidationError):
            UpdateProfile(theme_light="nebula")
        # Колонки theme* — String(16).
        self.assertTrue(all(len(t) <= 16 for t in LIGHT_THEMES | DARK_THEMES))
