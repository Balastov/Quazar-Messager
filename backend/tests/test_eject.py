from datetime import timedelta

from app.core import device_sessions as sessions
from app.core.security import EJECTED_DETAIL, create_access_token
from app.models.device import DeviceSession
from app.models.user import User
from tests.test_device_pairing import PairingTestBase


class EjectTest(PairingTestBase):
    """«Катапультирование»: выход на всех устройствах, и каждое прежнее устройство узнаёт, что стирать ключи."""

    async def phone(self):
        token = create_access_token(self.users["alice"].id)
        async with self.Session() as db:
            row = await sessions.ensure(db, token, self.users["alice"], "Chrome/1 Android")
        return row, {"Authorization": f"Bearer {token}"}

    async def test_eject_ends_every_session_including_this_one(self):
        phone, phone_headers = await self.phone()
        response = await self.client.post("/auth/eject", headers=self.headers)
        self.assertEqual(response.status_code, 204, response.text)
        for headers in (self.headers, phone_headers):
            response = await self.client.get("/users/me", headers=headers)
            self.assertEqual(response.status_code, 401)
            self.assertEqual(response.json()["detail"], EJECTED_DETAIL)
        async with self.Session() as db:
            for sid in (self.source.id, phone.id):
                self.assertIsNotNone((await db.get(DeviceSession, sid)).revoked_at)
            user = await db.get(User, self.users["alice"].id)
            self.assertIsNotNone(user.ejected_at)
            self.assertEqual(user.sessions_revoked_at, user.ejected_at)

    async def test_a_new_login_after_eject_works(self):
        self.assertEqual((await self.client.post("/auth/eject", headers=self.headers)).status_code, 204)
        token = create_access_token(self.users["alice"].id, issued_at=sessions.now() + timedelta(seconds=1))
        response = await self.client.get("/users/me", headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(response.status_code, 200, response.text)

    async def test_signing_out_others_is_not_an_eject(self):
        _, phone_headers = await self.phone()
        self.assertEqual((await self.client.delete("/auth/devices/others", headers=self.headers)).status_code, 200)
        response = await self.client.get("/users/me", headers=phone_headers)
        self.assertEqual(response.status_code, 401)
        self.assertNotEqual(response.json()["detail"], EJECTED_DETAIL)

    async def test_eject_needs_a_live_session(self):
        response = await self.client.post("/auth/eject")
        self.assertIn(response.status_code, (401, 403))
