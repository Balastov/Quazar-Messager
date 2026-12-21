"""Картинки в чатах: загрузка, лимит 10 МБ, доступ только участникам, привязка к сообщению, уборка.

Нужна PostgreSQL (TEST_DATABASE_URL); таблицы — в схеме quazar_test. Без базы тесты пропускаются.
"""

import os
import shutil
import tempfile
import unittest
from collections import namedtuple
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from fastapi import HTTPException
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api import attachments as api
from app.api import chats as chats_api
from app.api import messages as messages_api
from app.core import attachments, premium
from app.core.config import settings
from app.core.database import Base
from app.models.attachment import Attachment
from app.models.chat import Chat, ChatMember
from app.models.premium import PremiumGrant
from app.models.user import User
from app.schemas.chat import SetChatBackground
from app.schemas.message import SendMessage

DATABASE_URL = os.environ.get(
    "TEST_DATABASE_URL", "postgresql+asyncpg://quazar:quazar@localhost:5432/quazar"
)
SCHEMA = "quazar_test"
MB = 1024 * 1024


class FakeRequest:
    """Минимум от starlette Request, который читает эндпоинт загрузки."""

    def __init__(self, body: bytes, chunk: int = 64 * 1024, declare_length: bool = True):
        self.body = body
        self.chunk = chunk
        self.headers = {"content-length": str(len(body))} if declare_length else {}

    async def stream(self):
        for i in range(0, len(self.body), self.chunk):
            yield self.body[i : i + self.chunk]


class AttachmentsTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        admin_engine = create_async_engine(DATABASE_URL)
        try:
            async with admin_engine.begin() as conn:
                await conn.execute(text(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE"))
                await conn.execute(text(f"CREATE SCHEMA {SCHEMA}"))
        except Exception as exc:  # noqa: BLE001
            await admin_engine.dispose()
            self.skipTest(f"PostgreSQL недоступна: {exc}")
        await admin_engine.dispose()

        self.engine = create_async_engine(
            DATABASE_URL, connect_args={"server_settings": {"search_path": SCHEMA}}
        )
        async with self.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        self.Session = async_sessionmaker(self.engine, expire_on_commit=False)

        self.media = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.media, True)
        for name, value in (("MEDIA_ROOT", self.media), ("MEDIA_MIN_FREE_MB", 0)):
            patcher = mock.patch.object(settings, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

        self.events: list[tuple[str, dict]] = []

        async def broadcast(user_ids, event, exclude_user=None):
            self.events.extend((uid, event) for uid in user_ids)

        patcher = mock.patch.object(messages_api.manager, "broadcast_to_users", broadcast)
        patcher.start()
        self.addCleanup(patcher.stop)

        self.users: dict[str, User] = {}
        async with self.Session() as db:
            for i, name in enumerate(["alice", "bob", "eve"]):
                self.users[name] = User(username=name, phone=f"+7900000001{i}", password_hash="x")
                db.add(self.users[name])
            self.chat = Chat(type="direct")
            db.add(self.chat)
            await db.flush()
            for name in ("alice", "bob"):
                db.add(ChatMember(chat_id=self.chat.id, user_id=self.users[name].id))
            await db.commit()

    async def asyncTearDown(self):
        if hasattr(self, "engine"):
            async with self.engine.begin() as conn:
                await conn.execute(text(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE"))
            await self.engine.dispose()

    # --- helpers ---

    async def call(self, fn, *args, user: str, **kwargs):
        async with self.Session() as db:
            return await fn(*args, current_user=self.users[user], db=db, **kwargs)

    async def expect_error(self, status_code: int, fn, *args, user: str, **kwargs):
        with self.assertRaises(HTTPException) as ctx:
            await self.call(fn, *args, user=user, **kwargs)
        self.assertEqual(ctx.exception.status_code, status_code, ctx.exception.detail)

    async def upload(self, body: bytes, user="alice", **kwargs):
        return await self.call(
            api.upload_attachment, self.chat.id, request=FakeRequest(body, **kwargs), user=user
        )

    def stored_files(self) -> list[str]:
        return sorted(p.name for p in (Path(self.media) / "attachments").iterdir())

    # --- tests ---

    async def test_member_uploads_and_peer_downloads(self):
        body = os.urandom(5000)
        out = await self.upload(body)
        self.assertEqual(out.size, 5000)

        resp = await self.call(api.download_attachment, self.chat.id, out.id, user="bob")
        self.assertEqual(Path(resp.path).read_bytes(), body)
        self.assertEqual(resp.media_type, "application/octet-stream")
        # Кеш на устройстве — не дольше срока хранения на сервере (30 дней).
        self.assertIn("max-age=2592000", resp.headers["cache-control"])

    async def test_outsider_cannot_upload_or_download(self):
        out = await self.upload(os.urandom(100))
        await self.expect_error(403, api.download_attachment, self.chat.id, out.id, user="eve")
        await self.expect_error(
            403, api.upload_attachment, self.chat.id, request=FakeRequest(os.urandom(100)), user="eve"
        )

    async def test_fifty_megabytes_plus_encryption_overhead_is_allowed(self):
        out = await self.upload(b"\0" * attachments.MAX_ATTACHMENT_BYTES, chunk=MB)
        self.assertEqual(out.size, 50 * MB + 40)

    async def test_bigger_than_ten_megabytes_is_rejected_without_leftovers(self):
        too_big = b"\0" * (attachments.MAX_ATTACHMENT_BYTES + 1)
        # Заявленная длина отсекает сразу, а без неё — обрыв потока на лимите.
        await self.expect_error(
            413, api.upload_attachment, self.chat.id, request=FakeRequest(too_big), user="alice"
        )
        await self.expect_error(
            413,
            api.upload_attachment,
            self.chat.id,
            request=FakeRequest(too_big, chunk=MB, declare_length=False),
            user="alice",
        )
        self.assertEqual(self.stored_files(), [])
        async with self.Session() as db:
            self.assertEqual((await db.execute(select(Attachment))).scalars().all(), [])

    async def test_empty_upload_is_rejected(self):
        await self.expect_error(
            422, api.upload_attachment, self.chat.id, request=FakeRequest(b"x" * 40), user="alice"
        )
        self.assertEqual(self.stored_files(), [])

    async def test_upload_refused_when_disk_is_almost_full(self):
        usage = namedtuple("usage", "total used free")
        with mock.patch.object(settings, "MEDIA_MIN_FREE_MB", 2048), mock.patch.object(
            attachments.shutil, "disk_usage", return_value=usage(100 * 1024 * MB, 0, 1024 * MB)
        ):
            await self.expect_error(
                507, api.upload_attachment, self.chat.id, request=FakeRequest(b"x" * 100), user="alice"
            )

    async def test_upload_refused_when_media_disk_is_not_mounted(self):
        # Метки нет — на месте диска с медиа пустой каталог системного диска.
        with mock.patch.object(settings, "MEDIA_MARKER", ".quazar-media"):
            await self.expect_error(
                507, api.upload_attachment, self.chat.id, request=FakeRequest(b"x" * 100), user="alice"
            )
            self.assertFalse((Path(self.media) / "attachments").exists())
            Path(self.media, ".quazar-media").write_text("")
            await self.upload(os.urandom(100))

    async def test_message_links_own_unsent_attachment_once(self):
        out = await self.upload(os.urandom(100))
        msg = await self.call(
            messages_api.send_message,
            self.chat.id,
            SendMessage(payload="ENC2:...", attachment_id=out.id),
            user="alice",
        )
        async with self.Session() as db:
            self.assertEqual((await db.get(Attachment, out.id)).message_id, msg.id)

        # Повторно то же вложение к другому сообщению не прикрепить.
        await self.expect_error(
            422,
            messages_api.send_message,
            self.chat.id,
            SendMessage(payload="ENC2:...", attachment_id=out.id),
            user="alice",
        )

    async def test_album_links_up_to_six_images_to_one_message(self):
        ups = [await self.upload(os.urandom(100)) for _ in range(7)]
        msg = await self.call(
            messages_api.send_message,
            self.chat.id,
            SendMessage(payload="ENC2:...", attachment_ids=[u.id for u in ups[:6]]),
            user="alice",
        )
        async with self.Session() as db:
            linked = (await db.execute(select(Attachment.id).where(Attachment.message_id == msg.id))).scalars().all()
        self.assertEqual(sorted(linked), sorted(u.id for u in ups[:6]))
        # Седьмую к тому же сообщению не прикрепить: схема не пропустит больше шести.
        with self.assertRaises(ValueError):
            SendMessage(payload="x", attachment_ids=[u.id for u in ups])
        # Чужая или уже отправленная картинка в альбоме — всё сообщение отклоняется, свободная остаётся свободной.
        bob = await self.upload(os.urandom(100), user="bob")
        for bad in (bob.id, ups[0].id):
            await self.expect_error(
                422, messages_api.send_message, self.chat.id,
                SendMessage(payload="x", attachment_ids=[ups[6].id, bad]), user="alice",
            )
        async with self.Session() as db:
            self.assertIsNone((await db.get(Attachment, ups[6].id)).message_id)

    async def test_cannot_attach_someone_elses_upload(self):
        out = await self.upload(os.urandom(100), user="bob")
        await self.expect_error(
            422,
            messages_api.send_message,
            self.chat.id,
            SendMessage(payload="x", attachment_id=out.id),
            user="alice",
        )

    async def test_sweep_removes_unsent_and_orphaned_files_only(self):
        sent = await self.upload(os.urandom(100))
        await self.call(
            messages_api.send_message,
            self.chat.id,
            SendMessage(payload="x", attachment_id=sent.id),
            user="alice",
        )
        fresh = await self.upload(os.urandom(100))
        stale = await self.upload(os.urandom(100))
        async with self.Session() as db:
            await db.execute(
                update(Attachment)
                .where(Attachment.id == stale.id)
                .values(created_at=datetime.now(timezone.utc) - timedelta(days=2))
            )
            await db.commit()
        # Файл без строки в БД (например, чат удалили каскадом), давно лежащий.
        orphan = attachments.attachment_path("00000000-0000-0000-0000-000000000000")
        orphan.write_bytes(b"x")
        old = (datetime.now() - timedelta(hours=2)).timestamp()
        os.utime(orphan, (old, old))

        async with self.Session() as db:
            await attachments.sweep(db)

        self.assertEqual(self.stored_files(), sorted([sent.id, fresh.id]))
        async with self.Session() as db:
            ids = set((await db.execute(select(Attachment.id))).scalars().all())
        self.assertEqual(ids, {sent.id, fresh.id})

    async def _sent_attachment_aged(self, days: float) -> str:
        out = await self.upload(os.urandom(100))
        await self.call(
            messages_api.send_message,
            self.chat.id,
            SendMessage(payload="x", attachment_id=out.id),
            user="alice",
        )
        async with self.Session() as db:
            await db.execute(
                update(Attachment)
                .where(Attachment.id == out.id)
                .values(created_at=datetime.now(timezone.utc) - timedelta(days=days))
            )
            await db.commit()
        return out.id

    async def test_sent_images_are_deleted_after_thirty_days(self):
        old = await self._sent_attachment_aged(31)
        young = await self._sent_attachment_aged(29)

        async with self.Session() as db:
            await attachments.sweep(db)

        self.assertEqual(self.stored_files(), [young])
        # Сообщение остаётся, картинка по нему отдаёт 404.
        await self.expect_error(404, api.download_attachment, self.chat.id, old, user="bob")
        resp = await self.call(api.download_attachment, self.chat.id, young, user="bob")
        self.assertTrue(Path(resp.path).is_file())

    async def test_ttl_zero_keeps_images_forever(self):
        old = await self._sent_attachment_aged(400)
        with mock.patch.object(settings, "ATTACHMENT_TTL_DAYS", 0):
            async with self.Session() as db:
                await attachments.sweep(db)
        self.assertEqual(self.stored_files(), [old])

    # --- общий фон чата ---

    async def age(self, attachment_id: str, days: float) -> None:
        async with self.Session() as db:
            await db.execute(
                update(Attachment)
                .where(Attachment.id == attachment_id)
                .values(created_at=datetime.now(timezone.utc) - timedelta(days=days))
            )
            await db.commit()

    async def make_premium(self, *names: str, until: datetime | None = None) -> None:
        async with self.Session() as db:
            for name in names:
                user = await db.get(User, self.users[name].id)
                user.premium_kind = "gift"
                user.premium_until = until or datetime.now(timezone.utc) + timedelta(days=30)
                await db.commit()
                self.users[name] = user

    async def set_background(self, user: str, payload: str = "ENC2:bg") -> str:
        if not premium.active(self.users[user]):
            await self.make_premium(user)
        out = await self.upload(os.urandom(100), user=user)
        await self.call(
            chats_api.set_chat_background,
            self.chat.id,
            SetChatBackground(payload=payload, attachment_id=out.id),
            user=user,
        )
        return out.id

    async def test_chat_background_is_shared_with_the_peer(self):
        self.events.clear()
        await self.set_background("alice", "ENC2:secret")

        chat = await self.call(chats_api.get_chat, self.chat.id, user="bob")
        self.assertEqual(chat.background, "ENC2:secret")
        for name in ("alice", "bob"):
            self.assertIn(
                (self.users[name].id, {
                    "type": "chat_background",
                    "chat_id": self.chat.id,
                    "background": "ENC2:secret",
                    "changed_by": self.users["alice"].id,
                }),
                self.events,
            )

        # Второй участник меняет и убирает фон так же.
        await self.set_background("bob", "ENC2:other")
        await self.call(chats_api.remove_chat_background, self.chat.id, user="bob")
        chat = await self.call(chats_api.get_chat, self.chat.id, user="alice")
        self.assertIsNone(chat.background)

    async def test_outsider_and_foreign_attachment_cannot_set_background(self):
        await self.make_premium("alice", "eve")
        out = await self.upload(os.urandom(100), user="bob")
        await self.expect_error(
            422,
            chats_api.set_chat_background,
            self.chat.id,
            SetChatBackground(payload="x", attachment_id=out.id),
            user="alice",
        )
        await self.expect_error(
            403,
            chats_api.set_chat_background,
            self.chat.id,
            SetChatBackground(payload="x", attachment_id=out.id),
            user="eve",
        )
        await self.expect_error(403, chats_api.remove_chat_background, self.chat.id, user="eve")

    async def test_current_background_survives_sweep_previous_one_does_not(self):
        old = await self.set_background("alice")
        await self.age(old, 40)
        async with self.Session() as db:
            await attachments.sweep(db)
        self.assertEqual(self.stored_files(), [old])

        new = await self.set_background("bob")
        await self.age(new, 40)
        async with self.Session() as db:
            await attachments.sweep(db)
        self.assertEqual(self.stored_files(), [new])

    async def test_own_background_needs_premium(self):
        out = await self.upload(os.urandom(100), user="alice")
        with self.assertRaises(HTTPException) as ctx:
            await self.call(chats_api.set_chat_background, self.chat.id,
                            SetChatBackground(payload="x", attachment_id=out.id), user="alice")
        self.assertEqual(ctx.exception.status_code, 403)
        self.assertIn("Premium", ctx.exception.detail)

    async def test_background_goes_at_end_of_month_after_premium(self):
        await self.make_premium("alice")
        await self.set_background("alice")
        # Premium действует — фон остаётся.
        premium._backgrounds_checked = float("-inf")
        async with self.Session() as db:
            self.assertEqual(await premium.sweep_backgrounds(db), 0)
        # Premium закончился 10 марта — фон живёт до 1 апреля (по Москве).
        ended = datetime(2027, 3, 10, 12, tzinfo=timezone.utc)
        async with self.Session() as db:
            user = await db.get(User, self.users["alice"].id)
            user.premium_until = ended
            db.add(PremiumGrant(user_id=user.id, kind="gift", starts_at=ended - timedelta(days=30), ends_at=ended))
            await db.commit()
            self.users["alice"] = user
        for at, removed in ((datetime(2027, 3, 31, 20, 59, tzinfo=timezone.utc), 0),
                            (datetime(2027, 3, 31, 21, 0, tzinfo=timezone.utc), 1)):
            premium._backgrounds_checked = float("-inf")
            with mock.patch.object(premium, "now", return_value=at), \
                    mock.patch("app.models.user.datetime") as clock:
                clock.now.return_value = at
                async with self.Session() as db:
                    self.assertEqual(await premium.sweep_backgrounds(db), removed)
        chat = await self.call(chats_api.get_chat, self.chat.id, user="bob")
        self.assertIsNone(chat.background)

    async def test_premium_files_are_kept_a_year(self):
        await self.make_premium("alice")
        kept = await self._sent_attachment_aged(40)
        async with self.Session() as db:
            self.assertEqual((await db.get(Attachment, kept)).keep_days, 365)
            await attachments.sweep(db)
        self.assertIn(kept, self.stored_files())
        await self.age(kept, 366)
        async with self.Session() as db:
            await attachments.sweep(db)
        self.assertNotIn(kept, self.stored_files())

    async def test_file_size_follows_premium(self):
        big = attachments.ENCRYPTION_OVERHEAD + 2 * 1024 * 1024
        with mock.patch.dict(premium.LIMITS, {"file_mb": (1, 3)}):
            with self.assertRaises(HTTPException) as ctx:
                await self.upload(os.urandom(big))
            self.assertEqual(ctx.exception.status_code, 413)
            self.assertIn("С Quazar Premium — до 3 МБ", ctx.exception.detail)
            await self.make_premium("alice")
            self.assertEqual((await self.upload(os.urandom(big))).size, big)

    def test_attachment_path_rejects_traversal(self):
        with self.assertRaises(ValueError):
            attachments.attachment_path("../avatars/x")


if __name__ == "__main__":
    unittest.main()
