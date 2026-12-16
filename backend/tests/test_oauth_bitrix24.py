"""Вход через Битрикс24: только сотрудники своего портала, номер из Б24 не считается подтверждённым,
привязка к аккаунту и подтверждение себя через Б24.

Битрикс24 подменён (httpx.MockTransport). Нужна PostgreSQL (TEST_DATABASE_URL); без базы
тесты пропускаются.
"""

import secrets
from datetime import datetime, timedelta, timezone
from unittest import mock
from urllib.parse import parse_qs, urlsplit

import httpx
from fastapi import HTTPException
from sqlalchemy import select

from app.api import oauth
from app.core import bitrix24
from app.core.account_proof import AccountProof
from app.core.config import settings
from app.core.phone_verification import digest
from app.core.security import decode_token
from app.models.phone_verification import PhoneVerification
from app.models.user import User, UserIdentity
from tests.stars_base import StarsTestBase

PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 64


class Bitrix24OAuthTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        import tempfile

        for name, value in (("BITRIX24_PORTAL", "https://acme.bitrix24.ru/"), ("BITRIX24_CLIENT_ID", "local.abc"),
                            ("BITRIX24_CLIENT_SECRET", "secret"), ("PUBLIC_URL", "https://quazar.test"),
                            ("MEDIA_ROOT", tempfile.mkdtemp())):
            patcher = mock.patch.object(settings, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.endpoint = "https://acme.bitrix24.ru/rest/"
        self.profile = {
            "ID": "42", "ACTIVE": True, "NAME": "Иван", "LAST_NAME": "Петров", "EMAIL": "ivan.petrov@acme.ru",
            "PERSONAL_MOBILE": "+7 916 765-43-21", "UF_DEPARTMENT": [3],
            "PERSONAL_PHOTO": "https://cdn-ru.bitrix24.ru/b1/main/a1b/photo.png",
        }
        self.requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            if request.url.host == "oauth.bitrix.info":
                if request.url.params.get("code") == "bad":
                    return httpx.Response(400, json={"error": "invalid_grant"})
                return httpx.Response(200, json={"access_token": "b24-token", "client_endpoint": self.endpoint,
                                                 "member_id": "m1", "domain": "oauth.bitrix.info"})
            if request.url.host == "acme.bitrix24.ru" and request.url.path == "/rest/user.current":
                assert b"b24-token" in request.content
                return httpx.Response(200, json={"result": self.profile})
            if request.url.host == "cdn-ru.bitrix24.ru":
                return httpx.Response(200, content=PNG)
            return httpx.Response(404)

        patcher = mock.patch.object(bitrix24, "transport", httpx.MockTransport(handler))
        patcher.start()
        self.addCleanup(patcher.stop)

    async def db_call(self, fn, *args, **kwargs):
        async with self.Session() as db:
            return await fn(*args, db=db, **kwargs)

    async def call(self, fn, *args, user: str, **kwargs):
        async with self.Session() as db:
            current = await db.get(User, self.users[user].id)
            return await fn(*args, current_user=current, db=db, **kwargs)

    async def phone_token(self, phone: str, purpose="register", user_id=None) -> str:
        token = secrets.token_urlsafe(32); stamp = datetime.now(timezone.utc)
        async with self.Session() as db:
            db.add(PhoneVerification(token_hash=digest(token), phone=phone, user_id=user_id, purpose=purpose, ip_hash="test",
                campaign_id="test", state="verified", created_at=stamp, verified_at=stamp, expires_at=stamp + timedelta(minutes=5)))
            await db.commit()
        return token

    async def fresh_proof(self, who):
        async with self.Session() as db:
            user = await db.get(User, self.users[who].id)
            user.phone_verified_at = datetime.now(timezone.utc)
            phone = user.phone
            await db.commit()
        return AccountProof(phone_proof=await self.phone_token(phone, "reauth", self.users[who].id))

    async def start(self, client="web") -> str:
        resp = await self.db_call(oauth.bitrix24_start, client=client, challenge=None)
        url = urlsplit(resp.headers["location"])
        params = parse_qs(url.query)
        self.assertEqual((url.scheme, url.netloc, url.path), ("https", "acme.bitrix24.ru", "/oauth/authorize/"))
        self.assertEqual(params["client_id"], ["local.abc"])
        self.assertEqual(params["redirect_uri"], ["https://quazar.test/api/auth/bitrix24/callback"])
        return params["state"][0]

    async def callback(self, state: str, code="good", **kw) -> dict[str, str]:
        resp = await self.db_call(oauth.bitrix24_callback, state=state, code=code, error=kw.get("error", ""))
        base, _, fragment = resp.headers["location"].partition("#")
        return {"base": base, **{k: v[0] for k, v in parse_qs(fragment).items()}}

    async def test_providers_show_the_button_only_with_keys(self):
        self.assertTrue((await oauth.providers()).bitrix24)
        with mock.patch.object(settings, "BITRIX24_CLIENT_SECRET", ""):
            self.assertFalse((await oauth.providers()).bitrix24)
            with self.assertRaises(HTTPException) as ctx:
                await self.db_call(oauth.bitrix24_start, client="web", challenge=None)
            self.assertEqual(ctx.exception.status_code, 404)

    async def test_employee_registers_and_phone_from_b24_still_needs_a_call(self):
        back = await self.callback(await self.start())
        self.assertEqual(back["base"], "https://quazar.test/auth/bitrix24")
        token_request = next(r for r in self.requests if r.url.host == "oauth.bitrix.info")
        self.assertEqual(token_request.url.params["client_secret"], "secret")
        # Секрет приложения уходит только на oauth.bitrix.info, не на портал.
        self.assertFalse(any(b"secret" in r.content or "secret" in str(r.url) for r in self.requests if r.url.host != "oauth.bitrix.info"))

        out = await self.db_call(oauth.bitrix24_exchange, oauth.ExchangeBody(code=back["code"]))
        self.assertEqual(out.status, "register")
        p = out.profile
        self.assertEqual((p.username, p.phone, p.email, p.first_name, p.last_name),
                         ("ivan_petrov", "+79167654321", "ivan.petrov@acme.ru", "Иван", "Петров"))
        # Номер в Б24 вписан руками — подставляем, но не считаем подтверждённым.
        self.assertFalse(p.phone_confirmed)
        with self.assertRaises(HTTPException) as ctx:
            await self.db_call(oauth.bitrix24_complete, oauth.CompleteBody(
                code=back["code"], username="ivan", phone="+79167654321", phone_discoverable=False))
        self.assertEqual(ctx.exception.status_code, 400)
        # Код Б24 не меняется через адреса Яндекса.
        with self.assertRaises(HTTPException) as ctx:
            await self.db_call(oauth.yandex_exchange, oauth.ExchangeBody(code=back["code"]))
        self.assertEqual(ctx.exception.status_code, 410)

        token = await self.db_call(oauth.bitrix24_complete, oauth.CompleteBody(
            code=back["code"], username="ivan", phone="+79167654321", phone_discoverable=False,
            phone_verification_token=await self.phone_token("+79167654321"), first_name="Иван"))
        uid = decode_token(token.access_token)
        async with self.Session() as db:
            user = await db.get(User, uid)
            self.assertIsNone(user.password_hash)
            self.assertIsNotNone(user.phone_verified_at)
            self.assertEqual(user.email, "ivan.petrov@acme.ru")
            self.assertTrue(user.avatar_url)
            identity = (await db.execute(select(UserIdentity))).scalar_one()
            self.assertEqual((identity.provider, identity.subject, identity.user_id), ("bitrix24", "42", uid))

        # Повторный вход — сразу в тот же аккаунт.
        again = await self.callback(await self.start())
        out = await self.db_call(oauth.bitrix24_exchange, oauth.ExchangeBody(code=again["code"]))
        self.assertEqual((out.status, decode_token(out.access_token)), ("login", uid))

    async def test_only_active_employees_of_our_portal(self):
        for change, expected in (
            ({"ACTIVE": False}, "not_employee"),
            ({"UF_DEPARTMENT": []}, "not_employee"),  # экстранет
            ({"UF_DEPARTMENT": None}, "not_employee"),
        ):
            saved = dict(self.profile)
            self.profile.update(change)
            self.assertEqual((await self.callback(await self.start()))["error"], expected, change)
            self.profile = saved
        # Токен выдан для другого портала.
        self.endpoint = "https://other.bitrix24.ru/rest/"
        self.assertEqual((await self.callback(await self.start()))["error"], "not_employee")
        self.endpoint = "https://acme.bitrix24.ru/rest/"
        self.assertEqual((await self.callback(await self.start(), code="bad"))["error"], "bitrix24")
        self.assertEqual((await self.callback(await self.start(), error="access_denied"))["error"], "denied")
        async with self.Session() as db:
            self.assertEqual((await db.execute(select(UserIdentity))).scalars().all(), [])

    async def test_yandex_state_is_not_accepted_by_bitrix_callback(self):
        with mock.patch.object(settings, "YANDEX_CLIENT_ID", "cid"), mock.patch.object(settings, "YANDEX_CLIENT_SECRET", "s"):
            resp = await self.db_call(oauth.yandex_start, client="web", challenge=None)
        state = parse_qs(urlsplit(resp.headers["location"]).query)["state"][0]
        self.assertEqual((await self.callback(state))["error"], "expired")
        self.assertEqual(self.requests, [])

    async def test_link_reauth_and_desktop_return(self):
        alice = self.users["alice"]
        link = await self.call(oauth.bitrix24_link_start, body=await self.fresh_proof("alice"), user="alice")
        self.assertTrue(link.url.startswith("https://acme.bitrix24.ru/oauth/authorize/?"))
        back = await self.callback(parse_qs(urlsplit(link.url).query)["state"][0])
        self.assertEqual(back["linked"], "ok")
        info = await self.call(oauth.my_sign_in, user="alice")
        self.assertEqual([(i.provider, i.email) for i in info.identities], [("bitrix24", "ivan.petrov@acme.ru")])
        self.assertTrue(info.providers.bitrix24)

        # Подтвердить себя через привязанный Б24 (нужно аккаунтам без пароля).
        re = await self.call(oauth.bitrix24_reauth_start, user="alice")
        back = await self.callback(parse_qs(urlsplit(re.url).query)["state"][0])
        async with self.Session() as db:
            self.assertTrue(await oauth.consume_reauth(db, alice.id, back["reauth"]))
        re = await self.call(oauth.bitrix24_reauth_start, user="bob")
        self.assertEqual((await self.callback(parse_qs(urlsplit(re.url).query)["state"][0]))["error"], "mismatch")

        # Десктоп возвращается по своей ссылке и меняет код только с секретом устройства.
        secret = "desk-secret-" + "z" * 40
        from app.core import yandex
        resp = await self.db_call(oauth.bitrix24_start, client="desktop", challenge=yandex.challenge(secret))
        back = await self.callback(parse_qs(urlsplit(resp.headers["location"]).query)["state"][0])
        self.assertEqual(back["base"], "quazar-desktop://auth/bitrix24")
        with self.assertRaises(HTTPException):
            await self.db_call(oauth.bitrix24_exchange, oauth.ExchangeBody(code=back["code"]))
        out = await self.db_call(oauth.bitrix24_exchange, oauth.ExchangeBody(code=back["code"], verifier=secret))
        self.assertEqual(decode_token(out.access_token), alice.id)

    async def test_avatar_only_from_bitrix_hosts(self):
        self.assertTrue(bitrix24._avatar_allowed("https://cdn-ru.bitrix24.ru/b1/x.png"))
        self.assertTrue(bitrix24._avatar_allowed("https://acme.bitrix24.ru/upload/x.png"))
        for url in ("http://cdn-ru.bitrix24.ru/x.png", "https://evil.ru/x.png", "https://bitrix24.ru.evil.ru/x.png",
                    "https://user@cdn-ru.bitrix24.ru/x.png", "https://cdn-ru.bitrix24.ru:8443/x.png", "https://169.254.169.254/"):
            self.assertFalse(bitrix24._avatar_allowed(url), url)
        self.assertIsNone(await bitrix24.fetch_avatar("https://evil.ru/x.png"))
