"""Запись встреч в комнатах рабочих Звёзд: кто включает, куски по порядку, сообщение в чате комнаты,
завершение при выходе, пропавшие записи и удаление через 90 дней. Нужна PostgreSQL."""

import json
import subprocess
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from fastapi import FastAPI
import httpx

from app.api import recordings as rec_api
from app.api import star_files as files_api
from app.api import stars as api
from app.api import voice as voice_api
from app.core import livekit, recordings, room_visits, star_files, voice
from app.core.config import settings
from app.core.database import get_db
from app.core.security import create_access_token
from app.models.recording import RecordingParticipant, RoomRecording
from app.models.star import StarFile, StarMember
from app.schemas.star import CreateChannel
from sqlalchemy import delete
from tests.stars_base import StarsTestBase
from tests.voice_fakes import FakeRoomService, configure_livekit


class RecordingsTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        configure_livekit(self)
        self.lk = FakeRoomService()
        for patcher in (
            mock.patch.object(livekit, "room_service", self.lk),
            mock.patch.object(settings, "MEDIA_ROOT", tempfile.mkdtemp()),
            mock.patch.object(settings, "MEDIA_MIN_FREE_MB", 0),
            # Сервер без ffmpeg — файлы остаются как есть.
            mock.patch.object(recordings.shutil, "which", lambda _name: None),
            mock.patch.object(voice, "session_factory", self.Session),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.star = await self.star_with_roles("work")
        self.room = next(c for c in self.star.channels if c.kind == "planet" and c.room_kind != "meeting")
        app = FastAPI()
        app.include_router(rec_api.router)
        app.include_router(files_api.router)

        async def database():
            async with self.Session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    def uid(self, name):
        return self.users[name].id

    def bearer(self, name):
        return {"Authorization": "Bearer " + create_access_token(self.uid(name))}

    async def enter(self, user, channel=None):
        channel = channel or self.room
        out = await self.call(voice_api.join_planet, self.star.id, channel.id, user=user)
        self.lk.rooms.setdefault(out.room, set()).add(self.uid(user))
        await voice.handle_webhook(
            {"event": "participant_joined", "room": {"name": out.room}, "participant": {"identity": self.uid(user)}}
        )

    async def leave(self, user, channel=None):
        room = voice.room_name((channel or self.room).id)
        self.lk.rooms.get(room, set()).discard(self.uid(user))
        await voice.handle_webhook(
            {"event": "participant_left", "room": {"name": room}, "participant": {"identity": self.uid(user)}}
        )

    async def start(self, user, channel=None, star=None):
        star_id = (star or self.star).id
        return await self.client.post(f"/stars/{star_id}/planets/{(channel or self.room).id}/recording",
                                      headers=self.bearer(user), json={"label": "21.11 14:00"})

    async def chunk(self, rec_id, kind, seq, data, user="mod"):
        return await self.client.put(f"/stars/{self.star.id}/recordings/{rec_id}/{kind}?seq={seq}",
                                     headers=self.bearer(user), content=data)

    async def stop(self, rec_id, user="mod"):
        return await self.client.post(f"/stars/{self.star.id}/recordings/{rec_id}/stop", headers=self.bearer(user))

    def recording_flag(self, user):
        return any(p.user_id == self.uid(user) and p.recording for p in voice.participants(self.room.id))

    async def feed(self, user):
        return await self.call(api.list_messages, self.star.id, self.room.id, user=user, limit=50, before_id=None)

    async def test_moderators_and_the_host_record_inside_a_work_room(self):
        await self.enter("bob")
        await self.enter("mod")
        # Боб вошёл первым — он главный в комнате и может записывать.
        self.assertEqual(voice.host(self.room.id), self.uid("bob"))
        self.assertEqual((await self.start("owner")).status_code, 409)  # владелец, но не в комнате
        await self.enter("alice")
        self.assertEqual((await self.start("alice")).status_code, 403)  # просто участник
        response = await self.start("mod")
        self.assertEqual(response.status_code, 201, response.text)
        self.assertTrue(self.recording_flag("mod"))
        self.assertTrue(any(e["type"] == "star_voice" and any(p["recording"] for p in e["participants"])
                            for _, e in self.events))
        self.assertEqual((await self.start("bob")).status_code, 409)  # уже идёт
        # Гости по ссылке узнают о записи из метаданных комнаты LiveKit.
        room = voice.room_name(self.room.id)
        meta = json.loads(self.lk.metadata[room])
        self.assertTrue(meta["recording"])
        self.assertEqual(meta["recording_by"], self.uid("mod"))
        # Сколько идёт запись — видят все: время начала в присутствии и в метаданных для гостей.
        since = next(p["recording_since"] for p in voice.presence(self.room.id) if p["recording"])
        self.assertEqual(meta["recording_since"], since)
        self.assertLess(abs((datetime.fromisoformat(since) - datetime.now(timezone.utc)).total_seconds()), 30)
        await self.stop(response.json()["id"])
        self.assertFalse(any(p["recording_since"] for p in voice.presence(self.room.id)))
        self.assertNotIn("recording", json.loads(self.lk.metadata[room]))

    async def test_gaming_stars_do_not_record(self):
        gaming = await self.star_with_roles("gaming")
        planet = next(c for c in gaming.channels if c.kind == "planet")
        out = await self.call(voice_api.join_planet, gaming.id, planet.id, user="owner")
        self.lk.rooms.setdefault(out.room, set()).add(self.uid("owner"))
        await voice.handle_webhook({"event": "participant_joined", "room": {"name": out.room},
                                    "participant": {"identity": self.uid("owner")}})
        self.assertEqual((await self.start("owner", planet, gaming)).status_code, 403)

    async def test_chunks_in_order_then_a_message_with_video_and_audio_in_the_room_chat(self):
        await self.enter("mod")
        rec_id = (await self.start("mod")).json()["id"]
        for seq, part in enumerate((b"AAAA", b"BBBB")):
            self.assertEqual((await self.chunk(rec_id, "video", seq, part)).status_code, 204)
        self.assertEqual((await self.chunk(rec_id, "audio", 0, b"zz")).status_code, 204)
        # Повтор принятого куска — не ошибка, пропуск — 409 с ожидаемым номером.
        self.assertEqual((await self.chunk(rec_id, "video", 1, b"BBBB")).status_code, 204)
        gap = await self.chunk(rec_id, "video", 5, b"CCCC")
        self.assertEqual((gap.status_code, gap.json()["detail"]), (409, {"expected": 2}))
        # Чужую запись дописать нельзя.
        await self.enter("bob")
        self.assertEqual((await self.chunk(rec_id, "video", 2, b"x", user="bob")).status_code, 404)

        self.assertEqual((await self.stop(rec_id)).status_code, 204)
        self.assertFalse(self.recording_flag("mod"))
        message = next(m for m in await self.feed("alice") if m.kind == "recording")
        self.assertEqual(message.recording.status, "finished")
        self.assertEqual(message.recording.video.size, 8)
        self.assertEqual(message.recording.audio.size, 2)
        self.assertIn("видео.webm", message.recording.video.name)
        self.assertIn("21.11 14-00", message.recording.video.name)
        self.assertEqual(star_files.file_path(message.recording.video.id).read_bytes(), b"AAAABBBB")
        # Файлы видят те, кто видит чат комнаты, и они проигрываются прямо в браузере.
        response = await self.client.get(f"/stars/{self.star.id}/files/{message.recording.video.id}", headers=self.bearer("alice"))
        self.assertEqual((response.status_code, response.headers["content-type"]), (200, "video/webm"))
        self.assertEqual((await self.chunk(rec_id, "video", 2, b"late")).status_code, 409)

        # Ссылка на час для плеера: без заголовка входа, с перемоткой (Range → 206).
        link = await self.client.get(f"/stars/{self.star.id}/files/{message.recording.video.id}/link", headers=self.bearer("alice"))
        self.assertEqual(link.status_code, 200)
        url = link.json()["url"]
        part = await self.client.get(url, headers={"Range": "bytes=4-7"})
        self.assertEqual((part.status_code, part.content), (206, b"BBBB"))
        self.assertEqual((await self.client.get(url.replace("&s=", "&s=0"))).status_code, 403)
        expired = await self.client.get(url.split("?")[0] + "?e=1&s=" + url.split("&s=")[1])
        self.assertEqual(expired.status_code, 403)
        self.assertEqual((await self.client.get(f"/stars/{self.star.id}/files/{message.recording.video.id}/link",
                                                headers=self.bearer("carol"))).status_code, 404)

    async def test_recording_metadata_and_room_attendees_are_editable(self):
        await self.enter("mod")
        await self.enter("alice")
        guest_identity = "guest-test-anonymous"
        guest_room = voice.room_name(self.room.id)
        self.lk.rooms.setdefault(guest_room, set()).add(guest_identity)
        await voice.handle_webhook({"event": "participant_joined", "room": {"name": guest_room},
                                    "participant": {"identity": guest_identity}})
        rec_id = (await self.start("mod")).json()["id"]
        # Reconnect and joining while paused still deduplicate by LiveKit identity.
        await self.pause("mod")
        await voice.handle_webhook({"event": "participant_joined", "room": {"name": guest_room},
                                    "participant": {"identity": guest_identity}})
        await self.chunk(rec_id, "video", 0, b"clip")
        await self.stop(rec_id)
        message = next(m for m in await self.feed("alice") if m.kind == "recording")
        out = message.recording.model_dump()
        self.assertEqual(out["title"], "")
        self.assertEqual(out["metadata_version"], 0)
        self.assertEqual({p["user_id"] for p in out["participants"]}, {self.uid("mod"), self.uid("alice"), None})
        self.assertEqual(sum(p["user_id"] is None for p in out["participants"]), 1)

        url = f"/stars/{self.star.id}/recordings/{rec_id}/metadata"
        response = await self.client.put(url, headers=self.bearer("mod"), json={
            "version": 0, "title": "  Планирование  ",
            "participants": [{"id": p["id"], "user_id": p["user_id"], "name": p["name"]}
                             for p in out["participants"] if p["user_id"] != self.uid("alice")]
                         + [{"user_id": self.uid("bob"), "name": "ignored spoof"},
                            {"name": "  Внешний эксперт  "}],
        })
        self.assertEqual(response.status_code, 200, response.text)
        updated = response.json()
        self.assertEqual((updated["title"], updated["metadata_version"]), ("Планирование", 1))
        self.assertNotIn(self.uid("alice"), {p["user_id"] for p in updated["participants"]})
        self.assertEqual(next(p["name"] for p in updated["participants"] if p["user_id"] == self.uid("bob")), "bob")
        self.assertIn("star_recording", [event["type"] for _, event in self.events])
        self.assertEqual((await self.client.put(url, headers=self.bearer("mod"), json={
            "version": 0, "title": "stale", "participants": [],
        })).status_code, 409)
        self.assertEqual((await self.client.put(url, headers=self.bearer("alice"), json={
            "version": 1, "title": "forbidden", "participants": [],
        })).status_code, 403)
        bad_member = await self.client.put(url, headers=self.bearer("mod"), json={
            "version": 1, "title": "x", "participants": [{"user_id": self.uid("carol"), "name": "Carol"}],
        })
        self.assertEqual(bad_member.status_code, 422)
        async with self.Session() as db:
            saved = await db.get(RoomRecording, rec_id)
            self.assertEqual((saved.title, saved.metadata_version), ("Планирование", 1))

    async def test_late_guests_reconcile_and_other_rooms_do_not_change_finished_participants(self):
        other = await self.call(api.create_channel, self.star.id,
                                CreateChannel(kind="planet", name="Другая комната"), user="owner")
        await self.enter("bob", other)
        await self.enter("mod")
        rec_id = (await self.start("mod")).json()["id"]
        await self.enter("alice")
        await self.leave("alice")
        await self.pause("mod")
        identity = "guest-late-anonymous"
        event = {"event": "participant_joined", "room": {"name": voice.room_name(self.room.id)},
                 "participant": {"identity": identity, "name": "Анонимный гость"}}
        await voice.handle_webhook(event)
        await voice.handle_webhook(event)
        # Simulate a missed metadata write before restart; existing open visits must be reconciled too.
        async with self.Session() as db:
            await db.execute(delete(RecordingParticipant).where(RecordingParticipant.recording_id == rec_id,
                                                               RecordingParticipant.identity == identity))
            await db.commit()
            await room_visits.reconcile(db, voice.present(), "server_restart")
        await self.chunk(rec_id, "audio", 0, b"sound")
        await self.stop(rec_id)
        out = next(m.recording for m in await self.feed("owner") if m.kind == "recording")
        self.assertEqual({p.user_id for p in out.participants}, {self.uid("mod"), self.uid("alice"), None})
        guest = next(p for p in out.participants if p.user_id is None)
        self.assertEqual(guest.name, "Анонимный гость")
        self.assertEqual(len(out.participants), 3)
        url = f"/stars/{self.star.id}/recordings/{rec_id}/metadata"
        response = await self.client.put(url, headers=self.bearer("owner"), json={
            "version": 0, "title": "После встречи", "participants": [],
        })
        self.assertEqual(response.status_code, 200, response.text)
        # A reconnect and periodic reconcile after editing cannot restore removed attendees.
        await voice.handle_webhook(event)
        await self.enter("admin")
        async with self.Session() as db:
            await room_visits.reconcile(db, voice.present(), "lost")
            await recordings.sweep(db)
        saved = next(m.recording for m in await self.feed("owner") if m.kind == "recording")
        self.assertEqual((saved.title, saved.participants, saved.metadata_version), ("После встречи", [], 1))

    async def test_metadata_validation_permissions_and_former_members(self):
        await self.enter("bob")
        await self.enter("alice")
        rec_id = (await self.start("bob")).json()["id"]
        url = f"/stars/{self.star.id}/recordings/{rec_id}/metadata"
        valid = {"version": 0, "title": "Title", "participants": []}
        self.assertEqual((await self.client.put(url, headers=self.bearer("bob"), json=valid)).status_code, 404)
        await self.chunk(rec_id, "audio", 0, b"audio", user="bob")
        await self.stop(rec_id, user="bob")
        self.assertEqual((await self.client.put(url, headers=self.bearer("carol"), json=valid)).status_code, 404)
        for payload in ({**valid, "title": "x" * 201},
                        {**valid, "participants": [{"name": "  "}]},
                        {**valid, "participants": [{"name": "x" * 101}]},
                        {**valid, "participants": [{"name": "x", "id": "unknown"}]},
                        {**valid, "participants": [{"name": "x", "user_id": self.uid("mod")}] * 2}):
            response = await self.client.put(url, headers=self.bearer("bob"), json=payload)
            self.assertEqual(response.status_code, 422, response.text)
        out = next(m.recording for m in await self.feed("owner") if m.kind == "recording")
        participants = [p.model_dump() for p in out.participants]
        async with self.Session() as db:
            await db.execute(delete(StarMember).where(StarMember.star_id == self.star.id,
                                                     StarMember.user_id == self.uid("alice")))
            await db.commit()
        # Historical former members are retainable with the same identity/name.
        response = await self.client.put(url, headers=self.bearer("bob"), json={**valid, "participants": participants})
        self.assertEqual(response.status_code, 200, response.text)
        alice = next(p for p in participants if p["user_id"] == self.uid("alice"))
        alice["name"] = "spoofed former member"
        response = await self.client.put(url, headers=self.bearer("mod"), json={
            **valid, "version": 1, "participants": participants,
        })
        self.assertEqual(response.status_code, 422, response.text)
        # Staff can edit someone else's recording without being present.
        response = await self.client.put(url, headers=self.bearer("mod"), json={**valid, "version": 1})
        self.assertEqual(response.status_code, 200, response.text)

    async def test_the_recording_ends_when_its_author_leaves_the_room(self):
        await self.enter("mod")
        rec_id = (await self.start("mod")).json()["id"]
        await self.chunk(rec_id, "audio", 0, b"hello")
        await self.enter("bob")
        await self.leave("mod")
        async with self.Session() as db:
            self.assertEqual((await db.get(RoomRecording, rec_id)).status, "finished")
        self.assertNotIn("recording", json.loads(self.lk.metadata[voice.room_name(self.room.id)]))
        self.assertTrue(any(m.kind == "recording" for m in await self.feed("owner")))

    async def test_nothing_recorded_leaves_no_message(self):
        await self.enter("mod")
        rec_id = (await self.start("mod")).json()["id"]
        await self.stop(rec_id)
        async with self.Session() as db:
            self.assertEqual((await db.get(RoomRecording, rec_id)).status, "empty")
        self.assertFalse(any(m.kind == "recording" for m in await self.feed("owner")))

    async def test_lost_recordings_finish_and_old_ones_are_deleted_after_90_days(self):
        await self.enter("mod")
        rec_id = (await self.start("mod")).json()["id"]
        await self.chunk(rec_id, "video", 0, b"vid")
        # Пока включивший в комнате, тишина в кусках запись не обрывает.
        async with self.Session() as db:
            await recordings.sweep(db, recordings._now() + timedelta(minutes=10))
            self.assertEqual((await db.get(RoomRecording, rec_id)).status, "recording")
        # Пропал из комнаты (вкладку закрыли, а выход ещё не дошёл) — запись завершается.
        voice._planets[self.room.id].participants.pop(self.uid("mod"))
        async with self.Session() as db:
            await recordings.sweep(db, recordings._now() + timedelta(minutes=3))
            rec = await db.get(RoomRecording, rec_id)
            self.assertEqual(rec.status, "finished")
            video_id = rec.video_file_id
        async with self.Session() as db:
            await recordings.sweep(db, recordings._now() + timedelta(days=91))
            self.assertEqual((await db.get(RoomRecording, rec_id)).status, "expired")
            self.assertIsNone(await db.get(StarFile, video_id))
        self.assertFalse(star_files.file_path(video_id).exists())
        message = next(m for m in await self.feed("owner") if m.kind == "recording")
        self.assertEqual((message.recording.status, message.recording.video), ("expired", None))

    async def test_in_progress_files_survive_the_orphan_sweep_and_get_remuxed(self):
        await self.enter("mod")
        rec_id = (await self.start("mod")).json()["id"]
        await self.chunk(rec_id, "video", 0, b"raw")
        async with self.Session() as db:
            rec = await db.get(RoomRecording, rec_id)
            path = star_files.file_path(rec.video_file_id)
            old = path.stat().st_mtime - 2 * star_files.ORPHAN_FILE_GRACE_SEC
            import os
            os.utime(path, (old, old))
            await star_files.sweep(db)
        self.assertTrue(path.exists())

        calls = []

        def fake_ffmpeg(args, **_kwargs):
            calls.append(args)
            Path(args[-1]).write_bytes(b"remuxed")
            return subprocess.CompletedProcess(args, 0)

        with mock.patch.object(recordings.shutil, "which", lambda _name: "/usr/bin/ffmpeg"), \
                mock.patch.object(recordings.subprocess, "run", fake_ffmpeg):
            await self.stop(rec_id)
        self.assertEqual(path.read_bytes(), b"remuxed")
        self.assertIn("-c", calls[0])
        self.assertEqual(calls[0][calls[0].index("-c") + 1], "copy")

    async def test_a_moderator_stops_someone_elses_recording_from_the_room(self):
        await self.enter("bob")  # главный в комнате, не модератор Звезды
        rec_id = (await self.start("bob")).json()["id"]
        await self.chunk(rec_id, "video", 0, b"vid", user="bob")
        url = f"/stars/{self.star.id}/planets/{self.room.id}/recording/stop"
        # Просто участник чужую запись не останавливает.
        self.assertEqual((await self.client.post(url, headers=self.bearer("alice"))).status_code, 403)
        # Модератор — может, даже не заходя в комнату.
        self.assertEqual((await self.client.post(url, headers=self.bearer("mod"))).status_code, 204)
        self.assertFalse(self.recording_flag("bob"))
        async with self.Session() as db:
            rec = await db.get(RoomRecording, rec_id)
            self.assertEqual((rec.status, rec.stopped_by), ("finished", self.uid("mod")))
        self.assertTrue(any(m.kind == "recording" for m in await self.feed("alice")))
        # Включивший узнаёт об этом со следующим куском.
        late = await self.chunk(rec_id, "video", 1, b"more", user="bob")
        self.assertEqual(late.status_code, 409)
        self.assertIn("остановил модератор", late.json()["detail"])
        # Записи больше нет — останавливать нечего.
        self.assertEqual((await self.client.post(url, headers=self.bearer("mod"))).status_code, 404)

    async def test_the_author_stopping_their_own_recording_is_not_a_moderator_stop(self):
        await self.enter("mod")
        rec_id = (await self.start("mod")).json()["id"]
        await self.chunk(rec_id, "audio", 0, b"a")
        url = f"/stars/{self.star.id}/planets/{self.room.id}/recording/stop"
        self.assertEqual((await self.client.post(url, headers=self.bearer("mod"))).status_code, 204)
        late = await self.chunk(rec_id, "audio", 1, b"b")
        self.assertEqual(late.json()["detail"], "Запись уже остановлена")

    async def pause(self, user, action="pause"):
        return await self.client.post(f"/stars/{self.star.id}/planets/{self.room.id}/recording/{action}",
                                      headers=self.bearer(user))

    def presence_of(self, user):
        return next(p for p in voice.presence(self.room.id) if p["user_id"] == self.uid(user))

    async def test_the_recording_is_paused_and_resumed_by_its_author_or_a_moderator(self):
        self.assertEqual((await self.pause("mod")).status_code, 404)  # записи нет
        await self.enter("bob")  # главный в комнате
        await self.enter("alice")
        rec_id = (await self.start("bob")).json()["id"]
        t0 = datetime.now(timezone.utc)
        clock = mock.patch.object(recordings, "_now", lambda: t0)
        clock.start()
        self.addCleanup(clock.stop)
        # Просто участник чужую запись на паузу не ставит.
        self.assertEqual((await self.pause("alice")).status_code, 403)
        self.assertEqual((await self.pause("bob")).status_code, 204)
        mine = self.presence_of("bob")
        self.assertTrue(mine["recording"])
        self.assertEqual(datetime.fromisoformat(mine["recording_paused_at"]), t0)
        self.assertEqual(mine["recording_paused_ms"], 0)
        # Гости по ссылке тоже видят паузу.
        self.assertTrue(json.loads(self.lk.metadata[voice.room_name(self.room.id)])["recording_paused"])
        self.assertTrue(any(e["type"] == "star_voice" and any(p.get("recording_paused_at") for p in e["participants"])
                            for _, e in self.events))
        # Повторное нажатие ничего не ломает; куски, отданные при паузе, принимаются.
        self.assertEqual((await self.pause("bob")).status_code, 204)
        self.assertEqual((await self.chunk(rec_id, "video", 0, b"vid", user="bob")).status_code, 204)
        # Модератор продолжает чужую запись через 90 секунд.
        clock.stop()
        clock = mock.patch.object(recordings, "_now", lambda: t0 + timedelta(seconds=90))
        clock.start()
        self.assertEqual((await self.pause("mod", "resume")).status_code, 204)
        mine = self.presence_of("bob")
        self.assertIsNone(mine["recording_paused_at"])
        self.assertEqual(mine["recording_paused_ms"], 90_000)
        self.assertNotIn("recording_paused", json.loads(self.lk.metadata[voice.room_name(self.room.id)]))
        # Ещё одна пауза — и запись останавливают, не снимая с паузы: пауза тоже засчитана.
        await self.pause("mod")
        clock.stop()
        clock = mock.patch.object(recordings, "_now", lambda: t0 + timedelta(seconds=120))
        clock.start()
        self.assertEqual((await self.stop(rec_id, user="bob")).status_code, 204)
        async with self.Session() as db:
            rec = await db.get(RoomRecording, rec_id)
            self.assertEqual((rec.status, rec.paused_at, rec.paused_seconds), ("finished", None, 120))
        self.assertEqual((await self.pause("bob", "resume")).status_code, 404)

    async def test_the_pause_comes_back_after_a_backend_restart(self):
        await self.enter("mod")
        rec_id = (await self.start("mod")).json()["id"]
        await self.pause("mod")
        await self.chunk(rec_id, "audio", 0, b"a")
        # Перезапуск: присутствие собирается заново, флаги записи пропали.
        participant = next(p for p in voice.participants(self.room.id) if p.user_id == self.uid("mod"))
        participant.recording, participant.recording_since, participant.recording_paused_at = False, None, None
        async with self.Session() as db:
            await recordings.sweep(db)
            rec = await db.get(RoomRecording, rec_id)
        mine = self.presence_of("mod")
        self.assertTrue(mine["recording"])
        self.assertEqual(datetime.fromisoformat(mine["recording_paused_at"]), rec.paused_at)
        # И время записи — с её настоящего начала, а не с перезапуска.
        self.assertEqual(datetime.fromisoformat(mine["recording_since"]), rec.started_at)

    async def test_delete_removes_files_and_transcripts_but_keeps_the_message_and_the_recap(self):
        from app.models.meeting_recap import MeetingRecap, RecapDraft
        from app.models.recording import RecordingTrackChunk, RecordingTracks
        from app.models.transcription import RecordingTranscript

        await self.enter("bob")  # главный в комнате, не модератор Звезды
        rec_id = (await self.start("bob")).json()["id"]
        url = f"/stars/{self.star.id}/recordings/{rec_id}/files"
        await self.chunk(rec_id, "video", 0, b"vid", user="bob")
        await self.chunk(rec_id, "audio", 0, b"aud", user="bob")
        # Пока запись идёт, в чате её ещё нет — удалять нечего.
        self.assertEqual((await self.client.delete(url, headers=self.bearer("bob"))).status_code, 404)
        await self.stop(rec_id, user="bob")
        async with self.Session() as db:
            rec = await db.get(RoomRecording, rec_id)
            video_id, audio_id = rec.video_file_id, rec.audio_file_id
            db.add(RecordingTranscript(recording_id=rec_id, status="ready", text="[00:00]\nпривет"))
            db.add(RecordingTracks(recording_id=rec_id, capture_status="ready", status="ready"))
            await db.flush()
            db.add(RecordingTrackChunk(recording_id=rec_id, file="0001.wav", segments=[]))
            db.add(MeetingRecap(recording_id=rec_id, title="Итоги встречи", decisions="Решили", actions=[]))
            db.add(RecapDraft(recording_id=rec_id, status="queued", source="mixed"))
            await db.commit()
        tracks = Path(settings.MEDIA_ROOT) / "recording_tracks" / rec_id
        tracks.mkdir(parents=True)
        (tracks / "raw.ogg").write_bytes(b"x")

        # Просто участник чужую запись не удаляет, а кто не видит чат комнаты — не видит и записи.
        self.assertEqual((await self.client.delete(url, headers=self.bearer("alice"))).status_code, 403)
        self.assertEqual((await self.client.delete(url, headers=self.bearer("carol"))).status_code, 404)
        with mock.patch.object(api, "_broadcast", mock.AsyncMock()) as broadcast:
            self.assertEqual((await self.client.delete(url, headers=self.bearer("bob"))).status_code, 204)
        self.assertFalse(tracks.exists())
        event = broadcast.call_args.args[2]
        self.assertEqual((event["type"], event["recording"]["status"], event["recording"]["video"]),
                         ("star_recording", "expired", None))
        self.assertEqual(event["recording"]["files_deleted_by"], self.uid("bob"))

        async with self.Session() as db:
            rec = await db.get(RoomRecording, rec_id)
            self.assertEqual((rec.status, rec.files_deleted_by), ("expired", self.uid("bob")))
            self.assertIsNotNone(rec.files_deleted_at)
            for fid in (video_id, audio_id):
                self.assertIsNone(await db.get(StarFile, fid))
                self.assertFalse(star_files.file_path(fid).exists())
            self.assertIsNone(await db.get(RecordingTranscript, rec_id))
            self.assertIsNone(await db.get(RecordingTracks, rec_id))
            # Итоги встречи остаются; черновик, которому не из чего готовиться, — с понятной ошибкой.
            self.assertEqual((await db.get(MeetingRecap, rec_id)).decisions, "Решили")
            draft = await db.get(RecapDraft, rec_id)
            self.assertEqual((draft.status, draft.error), ("failed", "Расшифровку удалили вместе с записью"))
        message = next(m for m in await self.feed("alice") if m.kind == "recording")
        self.assertEqual((message.recording.status, message.recording.video, message.recording.audio),
                         ("expired", None, None))
        self.assertEqual(message.recording.files_deleted_by, self.uid("bob"))
        # Повтор — не ошибка: файлов уже нет.
        self.assertEqual((await self.client.delete(url, headers=self.bearer("bob"))).status_code, 204)

    async def test_a_moderator_deletes_someone_elses_recording(self):
        await self.enter("bob")
        rec_id = (await self.start("bob")).json()["id"]
        await self.chunk(rec_id, "video", 0, b"vid", user="bob")
        await self.stop(rec_id, user="bob")
        url = f"/stars/{self.star.id}/recordings/{rec_id}/files"
        self.assertEqual((await self.client.delete(url, headers=self.bearer("mod"))).status_code, 204)
        async with self.Session() as db:
            rec = await db.get(RoomRecording, rec_id)
            self.assertEqual((rec.status, rec.files_deleted_by), ("expired", self.uid("mod")))
        # И 90-дневная очистка такую запись больше не трогает.
        async with self.Session() as db:
            await recordings.sweep(db, recordings._now() + timedelta(days=91))
            self.assertEqual((await db.get(RoomRecording, rec_id)).files_deleted_by, self.uid("mod"))
