"""Вход через Яндекс ID: регистрация новичка, вход, привязка, безопасность одноразовых кодов.

Яндекс подменён (httpx.MockTransport). Нужна PostgreSQL (TEST_DATABASE_URL); без базы
тесты пропускаются.
"""

import json
import secrets
from app.models.phone_verification import PhoneVerification
from app.core.phone_verification import digest
from app.core.account_proof import AccountProof
from datetime import datetime, timedelta, timezone
from unittest import mock
from urllib.parse import parse_qs, urlsplit

import httpx
from fastapi import HTTPException
from sqlalchemy import select, update

from app.api import auth as auth_api
from app.api import oauth
from app.api import users as users_api
from app.core import yandex
from app.core.config import settings
from app.core.security import decode_token, hash_password
from app.models.user import OAuthFlow, User, UserIdentity
from app.schemas.user import MeOut, UserLogin
from tests.stars_base import StarsTestBase

PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 64


class YandexOAuthTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        for name, value in (("YANDEX_CLIENT_ID", "cid"), ("YANDEX_CLIENT_SECRET", "secret"),
                            ("PUBLIC_URL", "https://quazar.test"), ("MEDIA_ROOT", self.media_dir())):
            patcher = mock.patch.object(settings, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.profile = {
            "id": "1130000012345678", "login": "anna.petrova", "default_email": "anna@yandex.ru",
            "first_name": "Анна", "last_name": "Петрова", "default_phone": {"number": "+79161234567"},
            "default_avatar_id": "123/abc-1", "is_avatar_empty": False,
        }
        self.token_requests: list[dict] = []

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.host == "oauth.yandex.ru":
                self.token_requests.append(parse_qs(request.content.decode()))
                if parse_qs(request.content.decode()).get("code") == ["bad"]:
                    return httpx.Response(400, json={"error": "invalid_grant"})
                return httpx.Response(200, json={"access_token": "ya-token"})
            if request.url.host == "login.yandex.ru":
                assert request.headers["authorization"] == "OAuth ya-token"
                return httpx.Response(200, json=self.profile)
            if request.url.host == "avatars.yandex.net":
                return httpx.Response(200, content=PNG)
            return httpx.Response(404)

        patcher = mock.patch.object(yandex, "transport", httpx.MockTransport(handler))
        patcher.start()
        self.addCleanup(patcher.stop)

    def media_dir(self) -> str:
        import tempfile

        return tempfile.mkdtemp()

    async def db_call(self, fn, *args, **kwargs):
        async with self.Session() as db:
            if fn is oauth.yandex_complete and args and not args[0].phone_verification_token:
                token = secrets.token_urlsafe(32); stamp = datetime.now(timezone.utc)
                db.add(PhoneVerification(token_hash=digest(token), phone=args[0].phone, purpose="register", ip_hash="test", campaign_id="test",
                    state="verified", created_at=stamp, verified_at=stamp, expires_at=stamp + timedelta(minutes=5)))
                await db.flush(); args[0].phone_verification_token = token
            return await fn(*args, db=db, **kwargs)

    async def call(self, fn, *args, user: str, **kwargs):
        async with self.Session() as db:
            current = await db.get(User, self.users[user].id)
            return await fn(*args, current_user=current, db=db, **kwargs)

    async def fresh_proof(self, who):
        token = secrets.token_urlsafe(32); stamp = datetime.now(timezone.utc)
        async with self.Session() as db:
            user = await db.get(User, self.users[who].id)
            user.phone_verified_at = stamp
            db.add(PhoneVerification(token_hash=digest(token), phone=user.phone, user_id=user.id, purpose="reauth", ip_hash="test", campaign_id="test",
                state="verified", created_at=stamp, verified_at=stamp, expires_at=stamp + timedelta(minutes=5)))
            await db.commit()
        return AccountProof(phone_proof=token)

    async def start(self, client="web", challenge=None) -> str:
        if client == "mobile" and challenge is None:
            challenge = yandex.challenge("app-secret-" + "x" * 40)
        resp = await self.db_call(oauth.yandex_start, client=client, challenge=challenge)
        url = urlsplit(resp.headers["location"])
        params = parse_qs(url.query)
        self.assertEqual(url.netloc, "oauth.yandex.ru")
        self.assertEqual(params["redirect_uri"], ["https://quazar.test/api/auth/yandex/callback"])
        self.assertEqual(params["code_challenge_method"], ["S256"])
        return params["state"][0]

    async def callback(self, state: str, code="good", **kw) -> dict[str, str]:
        resp = await self.db_call(oauth.yandex_callback, state=state, code=code, error=kw.get("error", ""))
        location = resp.headers["location"]
        base, _, fragment = location.partition("#")
        return {"base": base, **{k: v[0] for k, v in parse_qs(fragment).items()}}

    async def test_new_user_registers_without_password(self):
        back = await self.callback(await self.start())
        self.assertEqual(back["base"], "https://quazar.test/auth/yandex")
        # PKCE: Яндексу ушёл verifier, а не секрет в адресе.
        self.assertIn("code_verifier", self.token_requests[0])
        out = await self.db_call(oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"]))
        self.assertEqual(out.status, "register")
        self.assertEqual(
            (out.profile.username, out.profile.phone, out.profile.email, out.profile.first_name),
            ("anna_petrova", "+79161234567", "anna@yandex.ru", "Анна"),
        )
        token = await self.db_call(oauth.yandex_complete, oauth.CompleteBody(
            code=back["code"], username="anna_p", phone="+7 916 123-45-67", phone_discoverable=False,
            first_name="Анна", last_name="Петрова"))
        uid = decode_token(token.access_token)
        async with self.Session() as db:
            user = await db.get(User, uid)
            self.assertIsNone(user.password_hash)
            self.assertEqual((user.username, user.email), ("anna_p", "anna@yandex.ru"))
            self.assertTrue(user.avatar_url)
            identity = (await db.execute(select(UserIdentity))).scalar_one()
            self.assertEqual((identity.user_id, identity.subject), (uid, "1130000012345678"))
        # Пароля нет — по паролю не войти (даже пустому).
        with self.assertRaises(HTTPException):
            await self.db_call(auth_api.login, UserLogin(phone="+79161234567", password="whatever1"))
        # Код одноразовый.
        with self.assertRaises(HTTPException) as ctx:
            await self.db_call(oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"]))
        self.assertEqual(ctx.exception.status_code, 410)

        # Второй вход тем же Яндексом — сразу сессия того же аккаунта.
        again = await self.callback(await self.start())
        out = await self.db_call(oauth.yandex_exchange, oauth.ExchangeBody(code=again["code"]))
        self.assertEqual((out.status, decode_token(out.access_token)), ("login", uid))

    async def test_no_auto_merge_by_phone_or_email(self):
        # Номер и почта из Яндекса уже у alice — данные не подставляем и аккаунт не склеиваем.
        async with self.Session() as db:
            await db.execute(update(User).where(User.username == "alice").values(phone="+79161234567", email="anna@yandex.ru"))
            await db.commit()
        back = await self.callback(await self.start())
        out = await self.db_call(oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"]))
        self.assertEqual(out.status, "register")
        self.assertIsNone(out.profile.phone)
        self.assertEqual((out.profile.phone_confirmed, out.profile.phone_taken), (False, True))
        self.assertIsNone(out.profile.email)
        await self.expect_status(400, oauth.yandex_complete, oauth.CompleteBody(
            code=back["code"], username="anna_x", phone="+79161234567", phone_discoverable=True))

    async def complete_without_call(self, **fields):
        """Завершить регистрацию без токена проверки звонком (мимо db_call, который его подкладывает)."""
        async with self.Session() as db:
            return await oauth.yandex_complete(oauth.CompleteBody(phone_discoverable=False, **fields), db=db)

    async def test_phone_from_yandex_needs_no_call(self):
        back = await self.callback(await self.start())
        out = await self.db_call(oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"]))
        self.assertEqual((out.profile.phone, out.profile.phone_confirmed, out.profile.phone_taken),
                         ("+79161234567", True, False))
        # Другой номер — только после проверки звонком.
        with self.assertRaises(HTTPException) as ctx:
            await self.complete_without_call(code=back["code"], username="anna_p", phone="+79160000009")
        self.assertEqual(ctx.exception.status_code, 400)
        token = await self.complete_without_call(code=back["code"], username="anna_p", phone="8 (916) 123-45-67")
        async with self.Session() as db:
            user = await db.get(User, decode_token(token.access_token))
            self.assertEqual(user.phone, "+79161234567")
            self.assertIsNotNone(user.phone_verified_at)

    async def test_without_yandex_phone_the_call_is_required(self):
        # Нет права «Номер телефона» или номера в Яндекс ID — обычная проверка.
        del self.profile["default_phone"]
        back = await self.callback(await self.start())
        out = await self.db_call(oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"]))
        self.assertEqual((out.profile.phone, out.profile.phone_confirmed), (None, False))
        with self.assertRaises(HTTPException) as ctx:
            await self.complete_without_call(code=back["code"], username="anna_p", phone="+79161234567")
        self.assertEqual(ctx.exception.status_code, 400)

    async def test_link_to_existing_account_and_unlink_rules(self):
        alice = self.users["alice"]
        await self.expect_error(403, oauth.yandex_link_start, body=AccountProof(), user="alice")
        proof = await self.fresh_proof("alice")
        link = await self.call(oauth.yandex_link_start, body=proof, user="alice")
        back = await self.callback(parse_qs(urlsplit(link.url).query)["state"][0])
        self.assertEqual(back["linked"], "ok")
        await self.expect_error(400, oauth.yandex_link_start, body=proof, user="alice")
        info = await self.call(oauth.my_sign_in, user="alice")
        self.assertEqual([i.email for i in info.identities], ["anna@yandex.ru"])
        proof_bob = await self.fresh_proof("bob")
        link = await self.call(oauth.yandex_link_start, body=proof_bob, user="bob")
        back = await self.callback(parse_qs(urlsplit(link.url).query)["state"][0])
        self.assertEqual(back["linked"], "taken")
        login = await self.callback(await self.start())
        out = await self.db_call(oauth.yandex_exchange, oauth.ExchangeBody(code=login["code"]))
        self.assertEqual(decode_token(out.access_token), alice.id)
        # Подтверждённый телефон остаётся способом входа после отвязки Яндекса.
        await self.expect_error(403, oauth.unlink_identity, "yandex", body=AccountProof(), user="alice")
        await self.call(oauth.unlink_identity, "yandex", body=await self.fresh_proof("alice"), user="alice")
        self.assertEqual((await self.call(oauth.my_sign_in, user="alice")).identities, [])
        await self.expect_error(403, oauth.set_password, oauth.PasswordBody(new_password="newsecret1"), user="alice")

    async def test_change_password_needs_current(self):
        async with self.Session() as db:
            await db.execute(update(User).where(User.username == "bob").values(password_hash=hash_password("oldsecret1")))
            await db.commit()
        await self.expect_error(400, oauth.set_password, oauth.PasswordBody(new_password="newsecret1"), user="bob")
        await self.call(oauth.set_password, oauth.PasswordBody(current_password="oldsecret1", new_password="newsecret1"), user="bob")
        await self.db_call(auth_api.login, UserLogin(phone=self.users["bob"].phone, password="newsecret1"))

    async def test_link_flow_from_previous_version_cannot_bypass_fresh_confirmation(self):
        state = "old-link-state"
        async with self.Session() as db:
            db.add(OAuthFlow(state=state, provider="yandex", verifier="old-pkce", mode="link", client="web",
                user_id=self.users["alice"].id, expires_at=datetime.now(timezone.utc) + timedelta(minutes=5)))
            await db.commit()
        back = await self.callback(state)
        self.assertEqual(back["error"], "expired")
        self.assertEqual(self.token_requests, [])

    async def test_reauth_needs_the_linked_yandex(self):
        # У bob нет привязки — подтвердить себя чужим Яндексом нельзя.
        re = await self.call(oauth.yandex_reauth_start, user="bob")
        back = await self.callback(parse_qs(urlsplit(re.url).query)["state"][0])
        self.assertEqual(back["error"], "mismatch")

    async def test_bad_states_and_errors(self):
        # Неизвестный state, отказ пользователя, ошибка Яндекса, просроченный и повторный state.
        self.assertEqual((await self.callback("nope"))["error"], "expired")
        self.assertEqual((await self.callback(await self.start(), error="access_denied"))["error"], "denied")
        self.assertEqual((await self.callback(await self.start(), code="bad"))["error"], "yandex")
        state = await self.start()
        async with self.Session() as db:
            await db.execute(update(OAuthFlow).values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1)))
            await db.commit()
        self.assertEqual((await self.callback(state))["error"], "expired")
        state = await self.start()
        await self.callback(state)
        self.assertEqual((await self.callback(state))["error"], "expired")
        # Мобильный клиент возвращается по своей ссылке.
        back = await self.callback(await self.start(client="mobile"))
        self.assertEqual(back["base"], "quazar://auth/yandex")

    async def test_mobile_code_needs_the_app_secret(self):
        secret = "app-secret-" + "y" * 40
        # Без challenge мобильный вход не начать.
        with self.assertRaises(HTTPException) as ctx:
            await self.db_call(oauth.yandex_start, client="mobile", challenge=None)
        self.assertEqual(ctx.exception.status_code, 422)
        back = await self.callback(await self.start(client="mobile", challenge=yandex.challenge(secret)))
        # Приложение, перехватившее quazar://, секрета не знает.
        await self.expect_status(410, oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"]))
        await self.expect_status(410, oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"], verifier="guess"))
        out = await self.db_call(oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"], verifier=secret))
        self.assertEqual(out.status, "register")
        await self.expect_status(410, oauth.yandex_complete, oauth.CompleteBody(
            code=back["code"], username="mobile_anna", phone="+79160000001", phone_discoverable=False))
        token = await self.db_call(oauth.yandex_complete, oauth.CompleteBody(
            code=back["code"], verifier=secret, username="mobile_anna", phone="+79160000001", phone_discoverable=False))
        self.assertTrue(token.access_token)

    async def test_desktop_handoff_uses_its_own_scheme_and_requires_device_secret(self):
        secret = "desktop-secret-" + "d" * 40
        with self.assertRaises(HTTPException) as ctx:
            await self.db_call(oauth.yandex_start, client="desktop", challenge=None)
        self.assertEqual(ctx.exception.status_code, 422)
        async with self.Session() as db:
            db.add(UserIdentity(user_id=self.users["carol"].id, provider="yandex", subject=self.profile["id"]))
            await db.commit()
        back = await self.callback(await self.start(client="desktop", challenge=yandex.challenge(secret)))
        self.assertEqual(back["base"], "quazar-desktop://auth/yandex")
        await self.expect_status(410, oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"]))
        await self.expect_status(410, oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"], verifier="other-device"))
        result = await self.db_call(oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"], verifier=secret))
        self.assertEqual(result.status, "login")
        self.assertTrue(result.access_token)
        await self.expect_status(410, oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"], verifier=secret))

    async def test_desktop_link_returns_to_desktop_after_fresh_phone_proof(self):
        result = await self.call(oauth.yandex_link_start, body=await self.fresh_proof("carol"), user="carol",
            client="desktop", challenge=yandex.challenge("desktop-secret-" + "d" * 40))
        state = parse_qs(urlsplit(result.url).query)["state"][0]
        back = await self.callback(state)
        self.assertEqual(back["base"], "quazar-desktop://auth/yandex")
        self.assertEqual(back["linked"], "ok")

    async def test_desktop_reauth_code_also_requires_the_device_secret(self):
        secret = "desktop-secret-" + "r" * 40
        async with self.Session() as db:
            db.add(UserIdentity(user_id=self.users["carol"].id, provider="yandex", subject=self.profile["id"]))
            await db.commit()
        result = await self.call(oauth.yandex_reauth_start, user="carol", client="desktop", challenge=yandex.challenge(secret))
        state = parse_qs(urlsplit(result.url).query)["state"][0]
        back = await self.callback(state)
        async with self.Session() as db:
            self.assertFalse(await oauth.consume_reauth(db, self.users["carol"].id, back["reauth"]))
            self.assertFalse(await oauth.consume_reauth(db, self.users["carol"].id, back["reauth"] + ".wrong"))
            self.assertTrue(await oauth.consume_reauth(db, self.users["carol"].id, back["reauth"] + "." + secret))

    async def test_blocked_account_cannot_sign_in(self):
        async with self.Session() as db:
            db.add(UserIdentity(user_id=self.users["carol"].id, provider="yandex", subject="1130000012345678"))
            await db.execute(update(User).where(User.username == "carol").values(blocked_at=datetime.now(timezone.utc)))
            await db.commit()
        back = await self.callback(await self.start())
        await self.expect_status(403, oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"]))

    async def test_disabled_without_keys(self):
        with mock.patch.object(settings, "YANDEX_CLIENT_ID", ""):
            self.assertFalse((await oauth.providers()).yandex)
            with self.assertRaises(HTTPException) as ctx:
                await self.db_call(oauth.yandex_start, client="web")
            self.assertEqual(ctx.exception.status_code, 404)

    async def as_user(self, fn, *args, user: str, **kwargs):
        """Как в настоящем запросе: пользователь загружен в той же сессии, что и эндпоинт."""
        async with self.Session() as db:
            me = await db.get(User, self.users[user].id)
            return await fn(*args, current_user=me, db=db, **kwargs)

    async def expect_user_error(self, code: int, fn, *args, user: str, **kwargs):
        with self.assertRaises(HTTPException) as ctx:
            await self.as_user(fn, *args, user=user, **kwargs)
        self.assertEqual(ctx.exception.status_code, code)

    async def test_key_rotation_proofs(self):
        """Смена ключа шифрования: пароль аккаунта или — без пароля — подтверждение Яндексом."""
        key = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA="
        alice, bob = self.users["alice"], self.users["bob"]
        async with self.Session() as db:
            await db.execute(update(User).where(User.id == bob.id).values(password_hash=hash_password("bobsecret1")))
            await db.execute(update(User).where(User.id == alice.id).values(password_hash=None))
            db.add(UserIdentity(user_id=alice.id, provider="yandex", subject="1130000012345678"))
            await db.commit()

        body = users_api.RotateKeyBody
        await self.expect_user_error(400, users_api.rotate_public_key, body(password="wrong", public_key=key), user="bob")
        out = await self.as_user(users_api.rotate_public_key, body(password="bobsecret1", public_key=key), user="bob")
        self.assertEqual(out.public_key, key)

        # Без пароля: одной сессии мало — нужен свежий код подтверждения Яндексом.
        await self.expect_user_error(403, users_api.rotate_public_key, body(public_key=key), user="alice")
        re = await self.call(oauth.yandex_reauth_start, user="alice")
        back = await self.callback(parse_qs(urlsplit(re.url).query)["state"][0])
        out = await self.as_user(users_api.rotate_public_key, body(reauth_code=back["reauth"], public_key=key), user="alice")
        self.assertEqual(out.public_key, key)
        await self.expect_user_error(403, users_api.rotate_public_key,
                                     body(reauth_code=back["reauth"], public_key=key), user="alice")
        async with self.Session() as db:
            self.assertFalse(MeOut.model_validate(await db.get(User, alice.id)).has_password)

    async def expect_status(self, code: int, fn, *args):
        with self.assertRaises(HTTPException) as ctx:
            await self.db_call(fn, *args)
        self.assertEqual(ctx.exception.status_code, code, json.dumps(str(ctx.exception.detail), ensure_ascii=False))
