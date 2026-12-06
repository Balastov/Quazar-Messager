"""Ключи доступа (WebAuthn): добавить, войти, копия ключа переписки. Нужна PostgreSQL (см. stars_base).

Вместо телефона — программный аутентификатор: настоящий ключ P-256, подписи и CBOR как у браузера.
"""

import base64
import hashlib
import json
import os
from datetime import timedelta

import cbor2
import httpx
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import select, update

from app.api import passkeys
from app.api.users import _set_public_key_and_notify
from app.core import device_sessions as sessions
from app.core.database import get_db
from app.core.security import create_access_token, token_claims
from app.main import app
from app.models.device import DeviceSession
from app.models.passkey import Passkey, PasskeyChallenge
from app.models.user import User
from tests.stars_base import StarsTestBase

AGENT = "Mozilla/5.0 (Macintosh) AppleWebKit/605 Safari/605"


def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


class SoftAuthenticator:
    def __init__(self, origin=None):
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.credential_id = os.urandom(16)
        self.count = 0
        self.origin = origin or passkeys.origins()[0]
        self.rp_hash = hashlib.sha256(passkeys.rp_id().encode()).digest()

    def cose(self) -> bytes:
        numbers = self.key.public_key().public_numbers()
        return cbor2.dumps({1: 2, 3: -7, -1: 1, -2: numbers.x.to_bytes(32, "big"), -3: numbers.y.to_bytes(32, "big")})

    def client_data(self, kind: str, challenge: str) -> bytes:
        return json.dumps({"type": kind, "challenge": challenge, "origin": self.origin, "crossOrigin": False}).encode()

    def create(self, options: dict) -> dict:
        client_data = self.client_data("webauthn.create", options["challenge"])
        flags = 0x01 | 0x04 | 0x08 | 0x10 | 0x40  # UP, UV, BE, BS, AT
        auth = (self.rp_hash + bytes([flags]) + (0).to_bytes(4, "big") + bytes(16)
                + len(self.credential_id).to_bytes(2, "big") + self.credential_id + self.cose())
        attestation = cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": auth})
        return {"id": b64u(self.credential_id), "rawId": b64u(self.credential_id), "type": "public-key",
                "response": {"clientDataJSON": b64u(client_data), "attestationObject": b64u(attestation),
                             "transports": ["internal", "hybrid"]},
                "clientExtensionResults": {}, "authenticatorAttachment": "platform"}

    def get(self, options: dict, user_id: str) -> dict:
        self.count += 1
        client_data = self.client_data("webauthn.get", options["challenge"])
        auth = self.rp_hash + bytes([0x01 | 0x04 | 0x08 | 0x10]) + self.count.to_bytes(4, "big")
        signature = self.key.sign(auth + hashlib.sha256(client_data).digest(), ec.ECDSA(hashes.SHA256()))
        return {"id": b64u(self.credential_id), "rawId": b64u(self.credential_id), "type": "public-key",
                "response": {"clientDataJSON": b64u(client_data), "authenticatorData": b64u(auth),
                             "signature": b64u(signature), "userHandle": b64u(user_id.encode())},
                "clientExtensionResults": {}}


class PasskeyBase(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.alice = self.users["alice"]
        self.token = create_access_token(self.alice.id)
        async with self.Session() as db:
            await sessions.ensure(db, self.token, self.alice, AGENT)

        async def database():
            async with self.Session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        self.addCleanup(app.dependency_overrides.clear)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="https://quazar-msg.ru",
                                        headers={"user-agent": AGENT})
        self.addAsyncCleanup(self.client.aclose)

    def auth(self, token=None):
        return {"authorization": f"Bearer {token or self.token}"}

    async def add_passkey(self, device=None, *, key_backup=None, name="iPhone"):
        device = device or SoftAuthenticator()
        response = await self.client.post("/auth/passkeys/register/options", json={}, headers=self.auth())
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertEqual(data["options"]["authenticatorSelection"]["residentKey"], "required")
        self.assertEqual(data["options"]["authenticatorSelection"]["userVerification"], "required")
        response = await self.client.post("/auth/passkeys/register", headers=self.auth(), json={
            "challenge_id": data["challenge_id"], "credential": device.create(data["options"]),
            "name": name, "key_backup": key_backup})
        self.assertEqual(response.status_code, 201, response.text)
        return device, response.json()

    async def login(self, device, user_id=None):
        options = (await self.client.post("/auth/passkeys/login/options")).json()
        return await self.client.post("/auth/passkeys/login", json={
            "challenge_id": options["challenge_id"], "credential": device.get(options["options"], user_id or self.alice.id)})


class PasskeyTest(PasskeyBase):
    async def test_add_passkey_then_sign_in_with_it_and_get_the_chat_key_copy(self):
        device, added = await self.add_passkey(key_backup="PKB1:шифротекст")
        self.assertEqual(added["name"], "iPhone")
        self.assertTrue(added["backed_up"])
        listed = (await self.client.get("/auth/passkeys", headers=self.auth())).json()
        self.assertEqual([p["id"] for p in listed], [added["id"]])

        response = await self.login(device)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        data = response.json()
        self.assertEqual(data["key_backup"], "PKB1:шифротекст")
        self.assertEqual(data["passkey_id"], added["id"])
        self.assertEqual(data["user_id"], self.alice.id)
        claims = token_claims(data["access_token"])
        self.assertEqual((claims["sub"], claims["amr"]), (self.alice.id, "passkey"))
        async with self.Session() as db:
            row = (await db.execute(select(Passkey))).scalar_one()
            self.assertEqual(row.sign_count, 1)
            self.assertIsNotNone(row.last_used_at)
        # Новый токен — рабочий сеанс.
        me = await self.client.get("/users/me", headers=self.auth(data["access_token"]))
        self.assertEqual(me.status_code, 200, me.text)

    async def test_old_session_needs_a_fresh_confirmation_to_add_a_passkey(self):
        async with self.Session() as db:
            await db.execute(update(DeviceSession).values(created_at=DeviceSession.created_at - timedelta(hours=2)))
            await db.execute(update(User).where(User.id == self.alice.id).values(phone_verified_at=sessions.now()))
            await db.commit()
        response = await self.client.post("/auth/passkeys/register/options", json={}, headers=self.auth())
        self.assertEqual(response.status_code, 403, response.text)
        self.assertIn("звонком", response.json()["detail"])

    async def test_challenge_works_once_and_only_for_its_purpose(self):
        device, _ = await self.add_passkey()
        options = (await self.client.post("/auth/passkeys/login/options")).json()
        body = {"challenge_id": options["challenge_id"], "credential": device.get(options["options"], self.alice.id)}
        self.assertEqual((await self.client.post("/auth/passkeys/login", json=body)).status_code, 200)
        replay = await self.client.post("/auth/passkeys/login", json=body)
        self.assertEqual(replay.status_code, 400, replay.text)
        # Вызов для входа не годится для добавления ключа.
        options = (await self.client.post("/auth/passkeys/login/options")).json()
        response = await self.client.post("/auth/passkeys/register", headers=self.auth(), json={
            "challenge_id": options["challenge_id"], "credential": SoftAuthenticator().create(options["options"])})
        self.assertEqual(response.status_code, 400, response.text)

    async def test_android_app_signs_in_with_its_signing_certificate_origin(self):
        origin = "android:apk-key-hash:py38sNv15zhZuVq1BpD5rVN2C7t9tHtZEbF5r9bXxwQ"
        self.assertIn(origin, passkeys.origins())
        device, _ = await self.add_passkey(SoftAuthenticator(origin=origin))
        response = await self.login(device)
        self.assertEqual(response.status_code, 200, response.text)
        # Чужая подпись (пересобранный APK) — не наш origin.
        fake = SoftAuthenticator(origin="android:apk-key-hash:" + b64u(os.urandom(32)))
        fake.key, fake.credential_id = device.key, device.credential_id
        self.assertEqual((await self.login(fake)).status_code, 401)

    async def test_foreign_origin_and_unknown_key_do_not_sign_in(self):
        device, _ = await self.add_passkey()
        phishing = SoftAuthenticator(origin="https://quazar-login.example")
        phishing.key, phishing.credential_id = device.key, device.credential_id
        response = await self.login(phishing)
        self.assertEqual(response.status_code, 401, response.text)
        self.assertNotIn("access_token", response.json())
        response = await self.login(SoftAuthenticator())
        self.assertEqual(response.status_code, 401, response.text)
        self.assertIn("Войдите по номеру", response.json()["detail"])

    async def test_blocked_account_and_removed_passkey_cannot_sign_in(self):
        device, added = await self.add_passkey()
        async with self.Session() as db:
            await db.execute(update(User).where(User.id == self.alice.id).values(blocked_at=sessions.now()))
            await db.commit()
        self.assertEqual((await self.login(device)).status_code, 403)
        async with self.Session() as db:
            await db.execute(update(User).where(User.id == self.alice.id).values(blocked_at=None))
            await db.commit()
        response = await self.client.delete(f"/auth/passkeys/{added['id']}", headers=self.auth())
        self.assertEqual(response.status_code, 204, response.text)
        self.assertEqual((await self.login(device)).status_code, 401)

    async def test_others_cannot_touch_my_passkeys(self):
        _, added = await self.add_passkey()
        bob = create_access_token(self.users["bob"].id)
        async with self.Session() as db:
            await sessions.ensure(db, bob, self.users["bob"], AGENT)
        self.assertEqual((await self.client.get("/auth/passkeys", headers=self.auth(bob))).json(), [])
        response = await self.client.delete(f"/auth/passkeys/{added['id']}", headers=self.auth(bob))
        self.assertEqual(response.status_code, 404)
        response = await self.client.put(f"/auth/passkeys/{added['id']}/key-backup", headers=self.auth(bob),
                                         json={"key_backup": "PKB1:чужое"})
        self.assertEqual(response.status_code, 404)

    async def test_key_backup_format_and_rotation_forgets_old_copies(self):
        _, added = await self.add_passkey()
        url = f"/auth/passkeys/{added['id']}/key-backup"
        bad = await self.client.put(url, headers=self.auth(), json={"key_backup": "plain secret"})
        self.assertEqual(bad.status_code, 422)
        good = await self.client.put(url, headers=self.auth(), json={"key_backup": "PKB1:копия"})
        self.assertEqual(good.json()["key_backup"], "PKB1:копия")
        async with self.Session() as db:
            user = await db.get(User, self.alice.id)
            await _set_public_key_and_notify(user, b64u(os.urandom(32)).replace("-", "+").replace("_", "/") + "=", db,
                                             force_changed=True)
        async with self.Session() as db:
            self.assertIsNone((await db.execute(select(Passkey.key_backup))).scalar_one())

    async def test_expired_challenges_are_cleaned_up(self):
        await self.client.post("/auth/passkeys/login/options")
        async with self.Session() as db:
            await db.execute(update(PasskeyChallenge).values(expires_at=sessions.now() - timedelta(minutes=1)))
            await db.commit()
        await self.client.post("/auth/passkeys/login/options")
        async with self.Session() as db:
            self.assertEqual(len((await db.execute(select(PasskeyChallenge))).scalars().all()), 1)


class DesktopPasskeyTest(PasskeyBase):
    """Приложение для компьютера входит через системный браузер: код + секрет приложения (PKCE)."""

    async def approve(self, device, verifier="v" * 43, box=None):
        challenge = b64u(hashlib.sha256(verifier.encode()).digest())
        options = (await self.client.post("/auth/passkeys/login/options")).json()
        return await self.client.post("/auth/passkeys/desktop/approve", json={
            "challenge_id": options["challenge_id"], "credential": device.get(options["options"], self.alice.id),
            "challenge": challenge, "box_key": box or base64.b64encode(os.urandom(32)).decode()})

    async def test_browser_approves_and_only_the_app_with_its_secret_gets_the_session(self):
        device, _ = await self.add_passkey(key_backup="PKB1:копия")
        response = await self.approve(device)
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertNotIn("access_token", data)  # браузер не входит сам
        self.assertEqual(data["key_backup"], "PKB1:копия")
        code = data["code"]
        seed = await self.client.post("/auth/passkeys/desktop/seed", json={"code": code, "sealed_seed": "запечатано"})
        self.assertEqual(seed.status_code, 204, seed.text)
        again = await self.client.post("/auth/passkeys/desktop/seed", json={"code": code, "sealed_seed": "подмена"})
        self.assertEqual(again.status_code, 409)

        stolen = await self.client.post("/auth/passkeys/desktop/exchange", json={"code": code, "verifier": "x" * 43})
        self.assertEqual(stolen.status_code, 400, stolen.text)
        response = await self.client.post("/auth/passkeys/desktop/exchange", json={"code": code, "verifier": "v" * 43})
        self.assertEqual(response.status_code, 200, response.text)
        out = response.json()
        self.assertEqual(out["sealed_seed"], "запечатано")
        self.assertEqual(token_claims(out["access_token"])["amr"], "passkey")
        replay = await self.client.post("/auth/passkeys/desktop/exchange", json={"code": code, "verifier": "v" * 43})
        self.assertEqual(replay.status_code, 400)

    async def test_expired_code_and_bad_box_key_are_rejected(self):
        device, _ = await self.add_passkey()
        bad = await self.approve(device, box="short")
        self.assertEqual(bad.status_code, 422)
        code = (await self.approve(device)).json()["code"]
        from app.models.passkey import PasskeyHandoff
        async with self.Session() as db:
            await db.execute(update(PasskeyHandoff).values(expires_at=sessions.now() - timedelta(seconds=1)))
            await db.commit()
        response = await self.client.post("/auth/passkeys/desktop/exchange", json={"code": code, "verifier": "v" * 43})
        self.assertEqual(response.status_code, 400)
