"""Владелец ресурса («Чёрная дыра»): скрытость, роль, блокировка, власть в любой Звезде, лимиты.

Нужна PostgreSQL (TEST_DATABASE_URL); без базы тесты пропускаются.
"""

import os
import shutil
import tempfile
from unittest import mock

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import update

from app.api import admin
from app.api import auth as auth_api
from app.api import moderation as moderation_api
from app.api import stars as api
from app.core import deps
from app.core.security import create_access_token, hash_password
from app.core.premium import FREE_STARS as MAX_OWNED_STARS
from app.core import presence
from app.core.config import settings
from app.core.database import get_db
from app.models.board_sound import BoardSound
from app.models.star import StarBan
from app.models.user import User
from app.schemas.star import CreateChannel, CreateInvite, CreateStar, SendStarMessage, UpdateMemberPseudonym
from app.schemas.user import UpdateProfile
from app.schemas.user import UserLogin
from tests.stars_base import StarsTestBase


class AdminTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        async with self.Session() as db:
            await db.execute(update(User).where(User.username == "carol").values(is_superuser=True))
            await db.commit()
            for name in self.users:
                self.users[name] = await db.get(User, self.users[name].id)

    def uid(self, name: str) -> str:
        return self.users[name].id

    async def sup(self, fn, *args, user: str = "carol", **kwargs):
        """Вызов раздела «Чёрная дыра» от имени владельца ресурса."""
        async with self.Session() as db:
            me = await db.get(User, self.uid(user))
            return await fn(*args, me=me, db=db, **kwargs)

    async def superuser_of(self, token: str | None):
        creds = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token) if token else None
        async with self.Session() as db:
            return await deps.get_superuser(creds, db)

    async def test_hidden_from_everyone_else(self):
        for token in (None, "garbage", create_access_token(self.uid("alice"))):
            with self.assertRaises(HTTPException) as ctx:
                await self.superuser_of(token)
            # Ровно как несуществующий адрес.
            self.assertEqual((ctx.exception.status_code, ctx.exception.detail), (404, "Not Found"))
        me = await self.superuser_of(create_access_token(self.uid("carol")))
        self.assertEqual(me.username, "carol")
        # В обычных ответах о людях признака роли нет.
        from app.schemas.user import UserOut
        self.assertNotIn("is_superuser", UserOut.model_fields)

    async def test_server_recording_setting_access_readiness_and_persistence(self):
        app = FastAPI()
        app.include_router(admin.router)

        async def database():
            async with self.Session() as db:
                yield db

        app.dependency_overrides[get_db] = database

        def headers(user):
            return {"Authorization": f"Bearer {create_access_token(self.uid(user))}"}

        path = "/admin/settings/recording-tracks"
        with (
            mock.patch.object(settings, "RECORDING_TRACKS_ENABLED", False),
            mock.patch.object(admin.recording_tracks, "capture_unavailable_reason", return_value="Рекордер недоступен") as reason,
        ):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                self.assertEqual((await client.get("/admin/settings", headers=headers("alice"))).status_code, 404)
                self.assertEqual((await client.put(path, headers=headers("alice"), json={"enabled": True})).status_code, 404)
                owner = headers("carol")
                initial = (await client.get("/admin/settings", headers=owner)).json()["recording_tracks"]
                self.assertFalse(initial["enabled"])
                self.assertEqual(initial["capture_unavailable_reason"], "Рекордер недоступен")
                self.assertEqual((await client.put(path, headers=owner, json={"enabled": True})).status_code, 409)
                reason.return_value = None
                self.assertEqual((await client.put(path, headers=owner, json={"enabled": "true"})).status_code, 422)
                self.assertTrue((await client.put(path, headers=owner, json={"enabled": True})).json()["enabled"])
                await self.sup(admin.grant_superuser, self.uid("alice"))
                second_owner = headers("alice")
                self.assertTrue((await client.get("/admin/settings", headers=second_owner)).json()["recording_tracks"]["enabled"])
                reason.return_value = "Рекордер недоступен"
                self.assertFalse((await client.put(path, headers=second_owner, json={"enabled": False})).json()["enabled"])
                self.assertFalse((await client.get("/admin/settings", headers=owner)).json()["recording_tracks"]["enabled"])

    async def test_telescope_wait_phrases_dictionary(self):
        """Справочник фраз ожидания Телескопа ведут только владельцы ресурса."""
        app = FastAPI()
        app.include_router(admin.router)

        async def database():
            async with self.Session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        alice = {"Authorization": f"Bearer {create_access_token(self.uid('alice'))}"}
        owner = {"Authorization": f"Bearer {create_access_token(self.uid('carol'))}"}
        path = "/admin/telescope-phrases"
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            self.assertEqual((await client.get(path, headers=alice)).status_code, 404)
            self.assertEqual((await client.post(path, headers=alice, json={"text": "Привет"})).status_code, 404)
            before = len((await client.get(path, headers=owner)).json())
            self.assertEqual((await client.post(path, headers=owner, json={"text": "   "})).status_code, 422)
            self.assertEqual((await client.post(path, headers=owner, json={"text": "x" * 301})).status_code, 422)
            created = await client.post(path, headers=owner, json={"text": "  I'll   be back  "})
            self.assertEqual(created.status_code, 201)
            phrase = created.json()
            self.assertEqual(phrase["text"], "I'll be back")
            edited = await client.put(f"{path}/{phrase['id']}", headers=owner, json={"text": "Hasta la vista, baby"})
            self.assertEqual(edited.json(), {"id": phrase["id"], "text": "Hasta la vista, baby"})
            listed = (await client.get(path, headers=owner)).json()
            self.assertEqual((len(listed), listed[-1]), (before + 1, edited.json()))
            self.assertEqual((await client.put(f"{path}/{phrase['id']}", headers=alice, json={"text": "x"})).status_code, 404)
            self.assertEqual((await client.delete(f"{path}/{phrase['id']}", headers=alice)).status_code, 404)
            self.assertEqual((await client.delete(f"{path}/{phrase['id']}", headers=owner)).status_code, 204)
            self.assertEqual((await client.delete(f"{path}/{phrase['id']}", headers=owner)).status_code, 404)
            self.assertEqual(len((await client.get(path, headers=owner)).json()), before)

    async def test_board_sounds_are_managed_in_the_black_hole(self):
        """Звуки панели созвона: значок, подпись, описание и файл меняют только владельцы ресурса."""
        app = FastAPI()
        app.include_router(admin.router)

        async def database():
            async with self.Session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        async with self.Session() as db:
            db.add(BoardSound(id="rimshot", name="Ба-дум-тсс", emoji="🥁", url="/sounds/board/rimshot.wav"))
            await db.commit()
        media = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, media, True)
        alice = {"Authorization": f"Bearer {create_access_token(self.uid('alice'))}"}
        owner = {"Authorization": f"Bearer {create_access_token(self.uid('carol'))}"}
        path = "/admin/board-sounds"
        wav = b"RIFF\x24\x00\x00\x00WAVEfmt " + b"\x00" * 32
        with mock.patch.object(settings, "MEDIA_ROOT", media):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                self.assertEqual((await client.get(path, headers=alice)).status_code, 404)
                listed = (await client.get(path, headers=owner)).json()
                self.assertEqual(listed, [{"id": "rimshot", "name": "Ба-дум-тсс", "emoji": "🥁", "description": "",
                                           "url": "/sounds/board/rimshot.wav", "can_reset": False}])

                edit = {"name": "  Барабаны ", "emoji": "🪘", "description": "После  шутки"}
                self.assertEqual((await client.put(f"{path}/rimshot", headers=alice, json=edit)).status_code, 404)
                self.assertEqual((await client.put(f"{path}/rimshot", headers=owner, json={**edit, "name": " "})).status_code, 422)
                self.assertEqual((await client.put(f"{path}/rimshot", headers=owner, json={**edit, "emoji": ""})).status_code, 422)
                edited = (await client.put(f"{path}/rimshot", headers=owner, json=edit)).json()
                self.assertEqual((edited["name"], edited["emoji"], edited["description"]), ("Барабаны", "🪘", "После шутки"))

                bad = await client.put(f"{path}/rimshot/file", headers=owner, files={"file": ("x.png", b"\x89PNG" + b"0" * 20)})
                self.assertEqual(bad.status_code, 422)
                replaced = (await client.put(f"{path}/rimshot/file", headers=owner, files={"file": ("d.wav", wav)})).json()
                self.assertTrue(replaced["url"].startswith("/media/stars/board/"))
                self.assertTrue(replaced["can_reset"])
                stored = os.path.join(media, "stars", "board", os.path.basename(replaced["url"]))
                self.assertTrue(os.path.exists(stored))
                reset = (await client.delete(f"{path}/rimshot/file", headers=owner)).json()
                self.assertEqual((reset["url"], reset["can_reset"]), ("/sounds/board/rimshot.wav", False))
                self.assertFalse(os.path.exists(stored))

                created = await client.post(path, headers=owner, data={"name": "Кря", "emoji": "🦆", "description": "Утка"},
                                            files={"file": ("q.wav", wav)})
                self.assertEqual(created.status_code, 201)
                duck = created.json()
                self.assertFalse(duck["can_reset"])
                self.assertEqual((await client.delete(f"{path}/{duck['id']}/file", headers=owner)).status_code, 409)
                self.assertEqual([s["name"] for s in (await client.get(path, headers=owner)).json()], ["Барабаны", "Кря"])
                self.assertEqual((await client.delete(f"{path}/{duck['id']}", headers=alice)).status_code, 404)
                self.assertEqual((await client.delete(f"{path}/{duck['id']}", headers=owner)).status_code, 204)
                self.assertFalse(os.listdir(os.path.join(media, "stars", "board")))
                self.assertEqual((await client.delete(f"{path}/{duck['id']}", headers=owner)).status_code, 404)

    async def test_premium_payment_qr_and_note(self):
        """QR-код и подсказку для оплаты Premium задают только владельцы ресурса; их видит окно «Купить»."""
        from app.api import premium as premium_api

        app = FastAPI()
        app.include_router(admin.router)
        app.include_router(premium_api.router)

        async def database():
            async with self.Session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        media = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, media, True)
        alice = {"Authorization": f"Bearer {create_access_token(self.uid('alice'))}"}
        owner = {"Authorization": f"Bearer {create_access_token(self.uid('carol'))}"}
        path = "/admin/premium-payment"
        png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
        with mock.patch.object(settings, "MEDIA_ROOT", media):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                self.assertIsNone((await client.get("/premium", headers=alice)).json()["payment"])
                self.assertEqual((await client.get(path, headers=alice)).status_code, 404)
                self.assertEqual((await client.get(path, headers=owner)).json(), {"qr_url": None, "note": ""})

                self.assertEqual((await client.put(path, headers=alice, json={"note": "x"})).status_code, 404)
                saved = (await client.put(path, headers=owner, json={"note": "  499 ₽ в месяц  "})).json()
                self.assertEqual(saved, {"qr_url": None, "note": "499 ₽ в месяц"})

                self.assertEqual((await client.put(f"{path}/qr", headers=owner, files={"file": ("a.txt", b"hello world!!")})).status_code, 422)
                self.assertEqual((await client.put(f"{path}/qr", headers=alice, files={"file": ("q.png", png)})).status_code, 404)
                first = (await client.put(f"{path}/qr", headers=owner, files={"file": ("q.png", png)})).json()
                self.assertTrue(first["qr_url"].startswith("/media/stars/premium/"))
                self.assertEqual(first["note"], "499 ₽ в месяц")
                folder = os.path.join(media, "stars", "premium")
                second = (await client.put(f"{path}/qr", headers=owner, files={"file": ("q.png", png)})).json()
                self.assertEqual(os.listdir(folder), [os.path.basename(second["qr_url"])])

                self.assertEqual((await client.get("/premium", headers=alice)).json()["payment"], second)

                cleared = (await client.delete(f"{path}/qr", headers=owner)).json()
                self.assertEqual(cleared, {"qr_url": None, "note": "499 ₽ в месяц"})
                self.assertFalse(os.listdir(folder))
                await client.put(path, headers=owner, json={"note": ""})
                self.assertIsNone((await client.get("/premium", headers=alice)).json()["payment"])

    async def test_grant_revoke_and_last_owner(self):
        out = await self.sup(admin.grant_superuser, self.uid("alice"))
        self.assertTrue(out.is_superuser)
        await self.sup(admin.revoke_superuser, self.uid("carol"), user="alice")
        with self.assertRaises(HTTPException) as ctx:  # последний
            await self.sup(admin.revoke_superuser, self.uid("alice"), user="alice")
        self.assertEqual(ctx.exception.status_code, 400)
        listed = await self.sup(admin.list_users, user="alice", q="", filter="superusers", offset=0, limit=50)
        self.assertEqual([u.username for u in listed], ["alice"])

    async def test_user_list_survives_accounts_without_phone_and_pages(self):
        # Старый аккаунт времён входа по почте: номера нет. Раньше весь список падал с 500.
        from sqlalchemy import text
        async with self.Session() as db:
            await db.execute(text("ALTER TABLE users ALTER COLUMN phone DROP NOT NULL"))
            await db.execute(update(User).where(User.username == "bob").values(phone=None))
            await db.commit()
        listed = await self.sup(admin.list_users, q="", filter="all", offset=0, limit=100)
        bob = next(u for u in listed if u.username == "bob")
        self.assertIsNone(bob.phone)
        everyone = [u.id for u in listed]
        paged = []
        for offset in range(0, len(everyone), 2):
            paged += [u.id for u in await self.sup(admin.list_users, q="", filter="all", offset=offset, limit=2)]
        self.assertEqual(paged, everyone)

    async def test_block_account(self):
        async with self.Session() as db:
            await db.execute(update(User).where(User.username == "bob").values(password_hash=hash_password("secret-pass")))
            await db.commit()
        with self.assertRaises(HTTPException):
            await self.sup(admin.block_user, self.uid("carol"), admin.BlockBody())
        out = await self.sup(admin.block_user, self.uid("bob"), admin.BlockBody(reason="  спам  рассылки "))
        self.assertEqual(out.blocked_reason, "спам рассылки")
        async with self.Session() as db:
            with self.assertRaises(HTTPException) as ctx:
                await auth_api.login(UserLogin(phone=self.users["bob"].phone, password="secret-pass"), db)
            self.assertEqual(ctx.exception.status_code, 403)
            creds = HTTPAuthorizationCredentials(scheme="Bearer", credentials=create_access_token(self.uid("bob")))
            with self.assertRaises(HTTPException) as ctx:
                await deps.get_current_user(creds, db)
            self.assertEqual(ctx.exception.status_code, 401)
        await self.sup(admin.unblock_user, self.uid("bob"))
        async with self.Session() as db:
            token = await auth_api.login(UserLogin(phone=self.users["bob"].phone, password="secret-pass"), db)
        self.assertTrue(token.access_token)

    async def test_power_in_any_star_and_no_limits(self):
        star = await self.star_with_roles()  # carol там не участник
        sat = next(c for c in star.channels if c.kind == "satellite")
        msg = await self.call(api.send_message, star.id, sat.id, SendStarMessage(text="спам"), user="alice")
        detail = await self.call(api.get_star, star.id, user="carol")
        self.assertEqual(detail.my_role, "owner")
        self.assertNotIn(self.uid("carol"), [m.user.id for m in detail.members])  # её там как бы нет
        await self.call(api.delete_message, star.id, sat.id, msg.id, user="carol")
        # Лимиты: каналы игровой Звезды и число своих Звёзд.
        for i in range(6):
            await self.call(api.create_channel, star.id, CreateChannel(kind="planet", name=f"П{i}"), user="carol")
        for i in range(MAX_OWNED_STARS + 1):
            await self.call(api.create_star, CreateStar(name=f"Моя {i}", kind="work"), user="carol")
            await self.call(api.create_star, CreateStar(name=f"Игра {i}", kind="gaming"), user="carol")
        stars = await self.sup(admin.list_stars, q="", limit=100)
        self.assertEqual(len(stars), 2 * (MAX_OWNED_STARS + 1) + 1)

    async def test_superuser_joins_any_star_even_banned(self):
        star = await self.star_with_roles()  # carol не участница, приглашения нет
        async with self.Session() as db:
            db.add(StarBan(star_id=star.id, user_id=self.uid("carol"), banned_by=self.uid("owner")))
            await db.commit()
        detail = await self.call(api.join_as_superuser, star.id, user="carol")
        self.assertEqual(detail.my_role, "owner")  # участником действует как владелец
        self.assertIn(self.uid("carol"), [m.user.id for m in detail.members])
        member = next(m for m in detail.members if m.user.id == self.uid("carol"))
        self.assertEqual(member.role, "member")
        again = await self.call(api.join_as_superuser, star.id, user="carol")
        self.assertEqual(len([m for m in again.members if m.user.id == self.uid("carol")]), 1)
        listed = next(st for st in await self.sup(admin.list_stars, q="", limit=100) if st.id == star.id)
        self.assertTrue(listed.i_am_member)
        # Остальным — как будто Звезды нет.
        other = await self.make_star(user="bob")
        await self.expect_error(404, api.join_as_superuser, other.id, user="alice")

    async def test_superuser_invite_join_ignores_ban(self):
        star = await self.make_star()
        async with self.Session() as db:
            db.add(StarBan(star_id=star.id, user_id=self.uid("carol"), banned_by=self.uid("owner")))
            db.add(StarBan(star_id=star.id, user_id=self.uid("bob"), banned_by=self.uid("owner")))
            await db.commit()
        invite = await self.call(api.create_invite, star.id, CreateInvite(), user="owner")
        await self.call(api.join_by_invite, invite.code, user="carol")
        await self.expect_error(403, api.join_by_invite, invite.code, user="bob")

    async def test_superuser_names_and_aliases_skip_censorship(self):
        from app.api import users as users_api

        star = await self.make_star()
        await self.join(star.id, "alice")
        await self.call(api.join_as_superuser, star.id, user="carol")
        for user, expected in (("alice", 422), ("carol", None)):
            body = UpdateMemberPseudonym(pseudonym="Капитан Квазар")
            if expected:
                await self.expect_error(expected, api.update_member_pseudonym, star.id, self.uid(user), body, user=user)
            else:
                out = await self.call(api.update_member_pseudonym, star.id, self.uid(user), body, user=user)
                self.assertEqual(out.user.pseudonym, "Капитан Квазар")
        await self.expect_error(422, users_api.update_me, UpdateProfile(first_name="Капитан", last_name="Квазар"), user="alice")
        async with self.Session() as db:
            me = await db.get(User, self.uid("carol"))
            out = await users_api.update_me(UpdateProfile(first_name="Капитан", last_name="Квазар"), current_user=me, db=db)
        self.assertEqual((out.first_name, out.last_name), ("Капитан", "Квазар"))
        # Ник тоже: цензура — нет, зарезервированные — да (ломают упоминания).
        await self.expect_error(422, users_api.update_me, UpdateProfile(username="Quazar_Captain"), user="alice")
        async with self.Session() as db:
            me = await db.get(User, self.uid("carol"))
            out = await users_api.update_me(UpdateProfile(username="Quazar_Captain"), current_user=me, db=db)
        self.assertEqual(out.username, "Quazar_Captain")
        with self.assertRaises(ValueError):
            UpdateProfile(username="everyone")

    async def test_user_list_reports_presence(self):
        presence._people.local[self.uid("alice")] = {"status": presence.AWAY}
        presence._people.local[self.uid("bob")] = {"status": presence.ONLINE}
        try:
            listed = {u.username: u.presence for u in await self.sup(admin.list_users, q="", filter="all", offset=0, limit=50)}
        finally:
            presence._people.local.pop(self.uid("alice"), None)
            presence._people.local.pop(self.uid("bob"), None)
        self.assertEqual((listed["alice"], listed["bob"], listed["owner"]), ("away", "online", "offline"))

    async def test_reports(self):
        await self.call(
            moderation_api.report_user, self.uid("bob"),
            moderation_api.ReportBody(reason="spam", comment="рассылает ссылки"), user="alice",
        )
        reports = await self.sup(admin.list_reports, status_filter="open", limit=100)
        self.assertEqual((reports[0].target.username, reports[0].comment), ("bob", "рассылает ссылки"))
        await self.sup(admin.resolve_report, reports[0].id)
        self.assertEqual(await self.sup(admin.list_reports, status_filter="open", limit=100), [])
        stats = await self.sup(admin.admin_me)
        self.assertEqual((stats.users, stats.open_reports), (6, 0))
