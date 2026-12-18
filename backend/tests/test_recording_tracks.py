import asyncio
import json
import os
import shutil
import tempfile
import wave
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import httpx
from fastapi import HTTPException

from app.api import admin, recordings as recording_api, stars
from app.core import recap_drafts, recording_tracks, recordings, transcription
from app.core.config import settings
from app.core.database import get_db
from app.core.security import create_access_token
from app.models.meeting_recap import RecapDraft
from app.models.recording import RecordingTrackChunk, RecordingTracks, RoomRecording
from app.models.star import StarMessage
from app.models.transcription import TranscriptionUsage
from sqlalchemy import select
from app.schemas.star import UpdateChannel
from tests.stars_base import StarsTestBase


class RecordingTracksTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.media = Path(temp.name)
        for flag, value in (("MEDIA_ROOT", temp.name), ("MEDIA_MIN_FREE_MB", 0), ("MEDIA_MARKER", "")):
            patch = mock.patch.object(settings, flag, value)
            patch.start()
            self.addCleanup(patch.stop)
        self.star = await self.star_with_roles("work")
        self.room = next(channel for channel in self.star.channels if channel.room_kind == "meeting")

    async def make_recording(self, *, status="finished", capture_status="ready", message=True) -> str:
        async with self.Session() as db:
            rec = RoomRecording(star_id=self.star.id, channel_id=self.room.id,
                                started_by=self.users["alice"].id, status=status)
            db.add(rec)
            await db.flush()
            if message:
                card = StarMessage(star_id=self.star.id, channel_id=self.room.id, text="Запись встречи",
                                   sender_id=rec.started_by, kind="recording", ref_id=rec.id)
                db.add(card)
                await db.flush()
                rec.message_id = card.id
            db.add(RecordingTracks(recording_id=rec.id, capture_status=capture_status))
            await db.commit()
            return rec.id

    async def test_stops_track_recorder_before_clearing_signal_and_retains_track_only_card(self):
        rid = await self.make_recording(status="recording", capture_status="capturing", message=False)
        raw = recording_tracks.folder(rid) / "raw"
        raw.mkdir(parents=True)
        (raw / "manifest.json").write_text(json.dumps({"tracks": [{"segments": [{}]}]}))
        order = []

        async def disconnect(key):
            self.assertEqual(key, rid)
            order.append("recorder")

        async def indicator(*args):
            self.assertEqual(args[-1], False)
            order.append("indicator")

        with mock.patch.object(recording_tracks, "_disconnect", disconnect), mock.patch.object(recordings, "set_flag", indicator):
            await self.call(recording_api.stop_recording, self.star.id, rid, user="alice")
        self.assertEqual(order, ["recorder", "indicator"])
        feed = await self.call(stars.list_messages, self.star.id, self.room.id, user="bob", limit=20, before_id=None)
        self.assertTrue(feed[-1].recording.has_speaker_tracks)
        self.assertIsNone(feed[-1].recording.audio)

    async def test_recording_endpoint_starts_private_capture_after_signal(self):
        order = []

        class Child:
            returncode = None

            def __init__(self, path):
                self.path = path
                self.stdin = self

            def close(self):
                (self.path / "manifest.json").write_text(json.dumps({"tracks": [{"segments": [{}]}]}))
                self.returncode = 0

            async def wait(self):
                return self.returncode

        async def indicator(*args):
            order.append("on" if args[-1] else "off")

        async def launch(*args, env, **_kwargs):
            self.assertEqual(order, ["on"])
            self.assertIn("QUAZAR_TRACK_TOKEN", env)
            self.assertNotIn("JWT_SECRET", env)
            path = Path(args[args.index("-dir") + 1])
            path.mkdir()
            (path / "ready").touch()
            order.append("capture")
            return Child(path)

        with (
            mock.patch.object(recording_tracks, "capture_unavailable_reason", return_value=None),
            mock.patch.object(recordings, "inside", return_value=True),
            mock.patch.object(recordings, "set_flag", indicator),
            mock.patch.object(recording_tracks.livekit, "track_recorder_token", return_value="test"),
            mock.patch.object(recording_tracks.asyncio, "create_subprocess_exec", launch),
        ):
            async with self.Session() as db:
                await admin.update_recording_tracks_settings(admin.RecordingTracksSettingsIn(enabled=True), self.users["owner"], db)
            result = await self.call(
                recording_api.start_recording, self.star.id, self.room.id, recording_api.StartRecording(), user="owner",
            )
            async with self.Session() as db:
                self.assertEqual((await db.get(RecordingTracks, result.id)).capture_status, "capturing")
                await admin.update_recording_tracks_settings(admin.RecordingTracksSettingsIn(enabled=False), self.users["owner"], db)
            await self.call(recording_api.stop_recording, self.star.id, result.id, user="owner")
            later = await self.call(
                recording_api.start_recording, self.star.id, self.room.id, recording_api.StartRecording(), user="owner",
            )
            async with self.Session() as db:
                self.assertEqual((await db.get(RecordingTracks, result.id)).capture_status, "ready")
                self.assertIsNone(await db.get(RecordingTracks, later.id))
            await self.call(recording_api.stop_recording, self.star.id, later.id, user="owner")
        self.assertEqual(order, ["on", "capture", "off", "on", "off"])

    async def test_http_queue_visibility_result_and_expiration(self):
        from app.main import app

        rid = await self.make_recording()
        await self.call(stars.update_channel, self.star.id, self.room.id, UpdateChannel(access="invite"), user="owner")
        raw = recording_tracks.folder(rid) / "raw"
        raw.mkdir(parents=True)
        (raw / "manifest.json").write_text(json.dumps({"tracks": [{"segments": [{"duration_samples": 960}]}]}))

        async def database():
            async with self.Session() as db:
                yield db

        def headers(user):
            return {"Authorization": "Bearer " + create_access_token(self.users[user].id)}

        async def tool(script, _input, _model_flag, _model, _out_flag, path, *_args):
            root = Path(path)
            root.mkdir()
            self.assertTrue(script.endswith("prepare.py"))
            self.write_speech(root, ("alice", "Алиса", "alice", 2_000_000))

        app.dependency_overrides[get_db] = database
        self.addCleanup(app.dependency_overrides.pop, get_db)
        url = f"/stars/{self.star.id}/recordings/{rid}/speaker-transcript"
        with (
            mock.patch.object(settings, "RECORDING_TRACKS_ENABLED", False),
            mock.patch.object(recording_tracks, "transcription_unavailable_reason", return_value=None),
            mock.patch.object(recording_tracks, "_tool", tool),
            mock.patch.object(transcription, "transcribe_segments", return_value=[transcription.SpeechSegment(0, 1, "Привет")]),
            mock.patch.object(recap_drafts, "configured", return_value=True),
        ):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                self.assertEqual((await client.get(url, headers=headers("bob"))).status_code, 403)
                self.assertEqual((await client.post(url, headers=headers("bob"))).status_code, 403)
                self.assertEqual((await client.post(url, headers=headers("owner"))).status_code, 422)
                confirmed = headers("owner") | {"X-Transcription-Consent": "cloudflare"}
                queued = await client.post(url, headers=confirmed)
                self.assertEqual((queued.status_code, queued.json()["status"]), (202, "queued"))
                duplicate = await client.post(url, headers=confirmed)
                self.assertEqual(duplicate.json()["status"], "queued")
                self.assertTrue(await recording_tracks.run_next(self.Session))
                view = await client.get(url, headers=headers("owner"))
                self.assertEqual((view.json()["status"], view.json()["text"]), ("ready", "Алиса [00:00:02]: Привет\n"))
                async with self.Session() as db:
                    draft = await db.get(RecapDraft, rid)
                # По расшифровке с именами AI готовит черновик итогов.
                self.assertEqual((draft.status, draft.source, draft.requested_by), ("queued", "speakers", self.users["owner"].id))
                self.assertEqual(view.headers["Cache-Control"], "no-store")
                self.assertTrue(view.json()["can_redo"])  # owner — модератор и выше
                self.assertEqual((await client.get(url, headers=headers("bob"))).status_code, 403)
                # Расшифровать заново: речь режется заново, прежние результаты и диалог заменяются.
                self.assertEqual((await client.post(url + "/redo", headers=headers("owner"))).status_code, 422)
                async with self.Session() as db:
                    (await db.get(RecapDraft, rid)).status = "ready"
                    await db.commit()
                redone = await client.post(url + "/redo", headers=confirmed)
                self.assertEqual((redone.status_code, redone.json()["status"], redone.json()["text"]), (202, "queued", ""))
                self.assertFalse((recording_tracks.folder(rid) / "speech").exists())
                self.assertFalse((recording_tracks.folder(rid) / "dialogue").exists())
                self.assertTrue((recording_tracks.folder(rid) / "raw" / "manifest.json").exists())
                self.assertEqual((await client.post(url + "/redo", headers=confirmed)).status_code, 409)
                async with self.Session() as db:
                    self.assertIsNone(await db.get(RecordingTrackChunk, (rid, "speech-1.wav")))
                    self.assertIsNone(await db.get(RecapDraft, rid))
                with mock.patch.object(transcription, "transcribe_segments",
                                       return_value=[transcription.SpeechSegment(0, 1, "Здравствуйте")]):
                    self.assertTrue(await recording_tracks.run_next(self.Session))
                view = await client.get(url, headers=headers("owner"))
                self.assertEqual((view.json()["status"], view.json()["text"]), ("ready", "Алиса [00:00:02]: Здравствуйте\n"))
                async with self.Session() as db:
                    await recordings.sweep(db, datetime.now(timezone.utc) + timedelta(days=91))
                    self.assertIsNone(await db.get(RecordingTrackChunk, (rid, "speech-1.wav")))
                self.assertFalse(recording_tracks.folder(rid).exists())
                self.assertEqual((await client.get(url, headers=headers("owner"))).status_code, 404)

    async def test_real_silero_with_mocked_cloudflare(self):
        raw_fixture = os.environ.get("QUAZAR_TRACKS_TEST_RAW")
        models = os.environ.get("QUAZAR_TRACKS_TEST_MODELS")
        if not raw_fixture or not models:
            self.skipTest("local audio fixture and models are optional")
        rid = await self.make_recording()
        shutil.copytree(raw_fixture, recording_tracks.folder(rid) / "raw")
        async with self.Session() as db:
            job = await db.get(RecordingTracks, rid)
            job.status = "queued"
            job.requested_by = self.users["alice"].id
            await db.commit()
        tools = Path(__file__).resolve().parents[2] / "tools" / "track-recorder"
        with (
            mock.patch.object(settings, "RECORDING_TRACKS_TOOLS", str(tools)),
            mock.patch.object(settings, "RECORDING_TRACKS_MODELS", models),
            mock.patch.object(transcription, "transcribe_segments",
                              return_value=[transcription.SpeechSegment(0, 1, "Речь")]),
        ):
            self.assertTrue(await recording_tracks.run_next(self.Session))
        async with self.Session() as db:
            self.assertEqual((await db.get(RecordingTracks, rid)).status, "ready")
        result = json.loads((recording_tracks.folder(rid) / "dialogue" / "transcript.json").read_text())
        self.assertTrue(result["complete"])
        self.assertEqual({segment["user_id"] for segment in result["segments"]}, {"alice", "bob"})

    def write_speech(self, root, *speakers):
        chunks = []
        for number, (user, name, participant, offset) in enumerate(speakers, 1):
            filename = f"speech-{number}.wav"
            with wave.open(str(root / filename), "wb") as wav:
                wav.setparams((1, 2, 16_000, 0, "NONE", "not compressed"))
                wav.writeframes(bytes(64_000))
            chunks.append({
                "file": filename, "user_id": user, "display_name": name, "participant_id": participant,
                "track_id": participant, "source_file": participant + ".ogg",
                "start_us": offset, "end_us": offset + 2_000_000,
                "source_start_sample": 0, "source_end_sample": 32_000,
            })
        (root / "speech.json").write_text(json.dumps({"version": 1, "sample_rate": 16_000, "chunks": chunks}))

    async def test_cloudflare_resume_uses_only_unfinished_wav_and_preserves_overlaps(self):
        rid = await self.make_recording()
        speech = recording_tracks.folder(rid) / "speech"
        speech.mkdir(parents=True)
        self.write_speech(speech, ("alice", "Алиса", "alice-before", 0), ("bob", "Боб", "bob", 500_000),
                          ("alice", "Алиса", "alice-after", 15_000_000))
        actor = self.users["alice"].id

        async def queue():
            async with self.Session() as db:
                job = await db.get(RecordingTracks, rid)
                job.status, job.requested_by = "queued", actor
                await db.commit()

        await queue()
        # По одному запросу за раз — порядок ответов мока совпадает с порядком кусков.
        sequential = mock.patch.object(recording_tracks, "PARALLEL_REQUESTS", 1)
        sequential.start()
        self.addCleanup(sequential.stop)
        with mock.patch.object(transcription, "transcribe_segments", side_effect=[
            [transcription.SpeechSegment(0.2, 1.4, "Первая")], HTTPException(429, "Лимит Cloudflare исчерпан"),
            [transcription.SpeechSegment(0, 1, "Вернулась")],
        ]) as calls:
            self.assertTrue(await recording_tracks.run_next(self.Session))
            self.assertEqual(calls.await_count, 3)
        async with self.Session() as db:
            job = await db.get(RecordingTracks, rid)
            self.assertEqual((job.status, job.error), ("failed", "Лимит Cloudflare исчерпан"))
        result_path = recording_tracks.folder(rid) / "dialogue" / "transcript.json"
        partial = json.loads(result_path.read_text())
        self.assertEqual((partial["complete"], partial["processed_chunks"]), (False, 2))

        await queue()
        with mock.patch.object(transcription, "transcribe_segments", side_effect=[
            [transcription.SpeechSegment(0, 1, "Перекрытие")],
        ]) as calls:
            self.assertTrue(await recording_tracks.run_next(self.Session))
            self.assertEqual(calls.await_count, 1)
        result = json.loads(result_path.read_text())
        self.assertTrue(result["complete"])
        self.assertEqual([item["start_us"] for item in result["segments"]], [200_000, 500_000, 15_000_000])
        self.assertGreater(result["segments"][0]["end_us"], result["segments"][1]["start_us"])
        self.assertEqual(result["segments"][-1]["participant_id"], "alice-after")
        async with self.Session() as db:
            usage = await db.scalar(select(TranscriptionUsage).where(TranscriptionUsage.bucket == f"user:{actor}"))
            # Пачка кусков — один учётный запрос: 6 с в первый раз и 2 с при повторе.
            self.assertEqual((usage.requests, usage.seconds), (2, 8))

    async def test_chunks_are_recognized_in_parallel_batches(self):
        rid = await self.make_recording()
        speech = recording_tracks.folder(rid) / "speech"
        speech.mkdir(parents=True)
        self.write_speech(speech, *[("alice", "Алиса", f"p{n}", n * 3_000_000) for n in range(5)])
        async with self.Session() as db:
            job = await db.get(RecordingTracks, rid)
            job.status, job.requested_by = "queued", self.users["alice"].id
            await db.commit()
        active = peak = 0

        async def recognize(_audio):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            await asyncio.sleep(0.01)
            active -= 1
            return [transcription.SpeechSegment(0, 1, "Речь")]

        with (mock.patch.object(recording_tracks, "BATCH_SECONDS", 4),
              mock.patch.object(transcription, "transcribe_segments", side_effect=recognize)):
            self.assertTrue(await recording_tracks.run_next(self.Session))
        self.assertEqual(peak, 2)  # пачки по 4 с — по два куска в 2 с
        async with self.Session() as db:
            self.assertEqual((await db.get(RecordingTracks, rid)).status, "ready")
            usage = await db.scalar(select(TranscriptionUsage).where(
                TranscriptionUsage.bucket == f"user:{self.users['alice'].id}"))
            self.assertEqual((usage.requests, usage.seconds), (3, 10))

    async def test_pause_and_resume_reach_the_track_recorder(self):
        class Stdin:
            def __init__(self):
                self.lines = []

            def is_closing(self):
                return False

            def write(self, data):
                self.lines.append(data)

            async def drain(self):
                return None

        class Child:
            def __init__(self):
                self.stdin = Stdin()

        child = Child()
        with mock.patch.dict(recording_tracks._captures, {"rec-1": child}):
            await recording_tracks.set_paused("rec-1", True)
            await recording_tracks.set_paused("rec-1", False)
            await recording_tracks.set_paused("other", True)  # рекордера нет — ничего не делаем
        self.assertEqual(child.stdin.lines, [b"pause\n", b"resume\n"])
