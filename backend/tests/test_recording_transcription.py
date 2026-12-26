"""Прежние общие расшифровки встреч: готовые тексты читаются, новые не запускаются."""
import tempfile
from datetime import timedelta
from unittest import mock

import httpx
from fastapi import FastAPI

from app.api import recording_transcription as api
from app.core import recordings, star_files
from app.core.config import settings
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.recording import RoomRecording
from app.models.star import StarChannel, StarFile, StarMessage
from app.models.transcription import RecordingTranscript
from tests.stars_base import StarsTestBase


class RecordingTranscriptionTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        patcher = mock.patch.object(settings, "MEDIA_ROOT", self.tmp.name)
        patcher.start(); self.addCleanup(patcher.stop)
        self.star = await self.star_with_roles("work")
        self.room = next(c for c in self.star.channels if c.kind == "planet" and c.room_kind != "meeting")
        async with self.Session() as db:
            self.rec = RoomRecording(star_id=self.star.id, channel_id=self.room.id,
                                     started_by=self.users["mod"].id, status="finished")
            db.add(self.rec); await db.flush()
            message = StarMessage(star_id=self.star.id, channel_id=self.room.id, sender_id=self.users["mod"].id,
                                  kind="recording", ref_id=self.rec.id, text="Запись встречи")
            db.add(message); await db.flush()
            self.rec.message_id = message.id
            db.add(StarFile(id=self.rec.audio_file_id, star_id=self.star.id, channel_id=self.room.id,
                uploader_id=self.users["mod"].id, message_id=message.id, name="Звук.webm", mime="audio/webm", size=20))
            await db.commit()
        source = star_files.file_path(self.rec.audio_file_id)
        source.parent.mkdir(parents=True, exist_ok=True); source.write_bytes(b"OggS" + b"x" * 16)
        self.app = FastAPI(); self.app.include_router(api.router)
        async def database():
            async with self.Session() as db: yield db
        self.app.dependency_overrides[get_db] = database
        self.who = "alice"
        self.app.dependency_overrides[get_current_user] = lambda: self.users[self.who]
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.url = f"/stars/{self.star.id}/recordings/{self.rec.id}/transcription"

    async def save(self, status: str, text: str):
        async with self.Session() as db:
            db.add(RecordingTranscript(recording_id=self.rec.id, requested_by=self.users["alice"].id,
                                       status=status, text=text, error="Сбой"))
            await db.commit()

    async def test_old_text_is_readable_and_new_one_cannot_be_started(self):
        empty = (await self.client.get(self.url)).json()
        self.assertEqual((empty["status"], empty["text"], empty["enabled"], empty["can_redo"]), ("idle", "", False, False))
        consent = {"X-Transcription-Consent": "cloudflare"}
        self.assertEqual((await self.client.post(self.url, headers=consent)).status_code, 405)
        self.assertEqual((await self.client.post(self.url + "/redo", headers=consent)).status_code, 404)
        await self.save("ready", "Обсудили план")
        response = await self.client.get(self.url)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual((response.json()["status"], response.json()["text"]), ("ready", "Обсудили план"))

    async def test_unfinished_job_does_not_look_running_forever(self):
        await self.save("running", "Первая половина")
        saved = (await self.client.get(self.url)).json()
        self.assertEqual((saved["status"], saved["text"], saved["error"]), ("failed", "Первая половина", None))

    async def test_source_access_controls_apply_to_text(self):
        await self.save("ready", "Обсудили план")
        self.who = "carol"  # Не участник Звезды.
        self.assertIn((await self.client.get(self.url)).status_code, (403, 404))
        self.who = "alice"
        async with self.Session() as db:
            room = await db.get(StarChannel, self.room.id)
            room.access = "personal"; room.cabinet_owner_id = self.users["bob"].id
            await db.commit()
        self.assertIn((await self.client.get(self.url)).status_code, (403, 404))

    async def test_expired_recordings_cannot_expose_text(self):
        await self.save("ready", "Обсудили план")
        async with self.Session() as db:
            await recordings.sweep(db, recordings._now() + timedelta(days=91))
            self.assertIsNone(await db.get(RecordingTranscript, self.rec.id))
        self.assertIn((await self.client.get(self.url)).status_code, (404, 409))
