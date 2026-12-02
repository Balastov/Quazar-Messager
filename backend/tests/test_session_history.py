"""«Сеансы» в «Чёрной дыре»: каждый вход от начала до конца и почему он закончился."""

import uuid
from datetime import datetime, timedelta, timezone

from app.api import admin
from app.core import session_history
from app.models.auth_event import AuthEvent
from app.models.device import DeviceSession
from app.models.user import User
from tests.stars_base import StarsTestBase

NOW = datetime(2026, 11, 30, 12, 0, tzinfo=timezone.utc)
CHROME = "Chrome · Windows"


def ago(days=0, hours=0):
    return NOW - timedelta(days=days, hours=hours)


class SessionHistoryTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.alice = self.users["alice"]

    async def session(self, name=CHROME, *, created, last_seen=None, revoked=None, expires=None, method="password", ip="1.2.3.4"):
        sid = str(uuid.uuid4())
        async with self.Session() as db:
            db.add(DeviceSession(id=sid, user_id=self.alice.id, token_hash=uuid.uuid4().hex, name=name, created_at=created,
                                 issued_at=created, last_seen_at=last_seen or created, revoked_at=revoked,
                                 expires_at=expires or (last_seen or created) + timedelta(days=60)))
            db.add(AuthEvent(at=created, user_id=self.alice.id, session_id=sid, event="login", reason=method,
                             ip=ip, client="web", user_agent="Mozilla/5.0 (Windows NT 10.0) Chrome/130"))
            await db.commit()
        return sid

    async def event(self, sid, event, reason, at, detail=None):
        async with self.Session() as db:
            db.add(AuthEvent(at=at, user_id=self.alice.id, session_id=sid, event=event, reason=reason, detail=detail))
            await db.commit()

    async def history(self):
        async with self.Session() as db:
            user = await db.get(User, self.alice.id)
            return {s.id: s for s in await session_history.history(db, user, now=NOW)}

    async def test_each_way_a_session_ends(self):
        out = await self.session(created=ago(20), last_seen=ago(19), revoked=ago(19))
        await self.event(out, "logout", "button", ago(19))
        kicked = await self.session("Safari · iPhone", created=ago(18), revoked=ago(17))
        await self.event(kicked, "revoked", "device_list", ago(17))
        await self.event(kicked, "rejected", "session_revoked", ago(16))
        expired = await self.session("Firefox · Linux", created=ago(80), last_seen=ago(70), expires=ago(10))
        live = await self.session("Quazar Desktop · macOS", created=ago(5), last_seen=ago(0, 1))

        s = await self.history()
        self.assertEqual((s[out].end_kind, s[out].end_label), ("logout", "Вышел: Нажал «Выйти»"))
        self.assertEqual(s[out].method, "Пароль")
        self.assertEqual((s[kicked].end_kind, s[kicked].ended_at), ("revoked", ago(17)))
        self.assertIn("Завершён с другого устройства", s[kicked].end_label)
        self.assertEqual(s[kicked].notes[0].at, ago(16))
        self.assertIn("ещё предъявляло этот вход (1 раз", s[kicked].notes[0].text)
        self.assertNotIn("см. запись выше", s[kicked].notes[0].text)
        self.assertEqual((s[expired].end_kind, s[expired].ended_at), ("expired", ago(10)))
        self.assertEqual((s[live].state, s[live].end_label, s[live].last_seen_at), ("active", "Действует", ago(0, 1)))

    async def test_lost_by_the_browser_when_the_same_device_signed_in_again(self):
        old = await self.session(created=ago(10), last_seen=ago(3))
        new = await self.session(created=ago(2), last_seen=ago(0, 1), method="phone_call")
        await self.event(new, "storage", "lost", ago(2), detail="Chrome · Windows; ключ переписки: есть")
        # Другой браузер, которым пользуются и после нового входа, — не потерян.
        other = await self.session("Edge · Windows", created=ago(10), last_seen=ago(0, 2))

        s = await self.history()
        self.assertEqual((s[old].state, s[old].ended_at), ("lost", ago(3)))
        self.assertIn("Вероятно, потерян браузером", s[old].end_label)
        self.assertEqual((s[old].notes[0].at, s[old].notes[0].text),
                         (ago(2), f"Новый вход на таком же устройстве: Звонок на телефон, вход {new[:8]}"))
        self.assertIn("Браузер стёр сохранённый вход, другие данные сайта остались — Chrome · Windows; ключ переписки: есть",
                      s[old].notes[1].text)
        self.assertEqual(s[new].state, "active")
        self.assertEqual(s[other].state, "active")

    async def test_password_change_ends_older_sessions_and_deleted_records_still_show(self):
        before = await self.session(created=ago(10), last_seen=ago(1))
        after = await self.session("Safari · macOS", created=ago(1), last_seen=ago(0, 1))
        async with self.Session() as db:
            user = await db.get(User, self.alice.id)
            user.password_changed_at = ago(5)
            await db.commit()
        # Запись сессии удалена после истечения — вход остался в журнале.
        gone = str(uuid.uuid4())
        await self.event(gone, "login", "yandex", ago(85))

        s = await self.history()
        self.assertEqual((s[before].end_kind, s[before].ended_at), ("cutoff", ago(5)))
        self.assertIn("Сменили пароль", s[before].end_label)
        self.assertEqual(s[after].state, "active")
        self.assertEqual((s[gone].end_label, s[gone].method), ("Запись сессии удалена после истечения", "Яндекс ID"))
        self.assertEqual(list(s)[0], after)  # новые сверху

    async def test_endpoint(self):
        await self.session(created=ago(1))
        async with self.Session() as db:
            out = await admin.user_sessions(self.alice.id, me=self.users["owner"], db=db)
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0].device, CHROME)
        self.assertEqual(out[0].notes, [])
