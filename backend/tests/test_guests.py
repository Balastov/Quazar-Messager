"""Гостевые ссылки в комнаты рабочей Звезды.

Нужна PostgreSQL (TEST_DATABASE_URL); без базы тесты пропускаются.
"""

from unittest import mock

from jose import jwt

from app.api import guests
from app.api import stars as stars_api
from app.api import voice as voice_api
from app.core import livekit, voice
from app.schemas.star import CreateChannel
from tests.stars_base import StarsTestBase
from tests.voice_fakes import LK, FakeRoomService, configure_livekit


class GuestsTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        configure_livekit(self)
        self.lk = FakeRoomService()
        patcher = mock.patch.object(livekit, "room_service", self.lk)
        patcher.start()
        self.addCleanup(patcher.stop)
        guests._joins.clear()
        self.star = await self.star_with_roles(kind="work")
        self.room = next(c for c in self.star.channels if c.room_kind == "meeting")

    async def public(self, fn, *args, **kw):
        async with self.Session() as db:
            return await fn(*args, db=db, **kw)

    async def guest_enters(self, code: str, name: str):
        out = await self.public(guests.guest_join, code, guests.GuestJoinIn(name=name), request=None)
        self.lk.rooms.setdefault(out.room, set()).add(out.identity)
        await voice.handle_webhook({
            "event": "participant_joined", "room": {"name": out.room},
            "participant": {"identity": out.identity, "name": jwt.get_unverified_claims(out.token)["name"]},
        })
        return out

    async def test_link_lifecycle(self):
        link = await self.call(guests.create_guest_link, self.star.id, self.room.id, guests.CreateGuestLink(hours=2), user="alice")
        info = await self.public(guests.guest_info, link.code)
        self.assertEqual(info.room_name, self.room.name)

        out = await self.guest_enters(link.code, "  Пётр   Иванов ")
        claims = jwt.decode(out.token, LK["LIVEKIT_API_SECRET"], algorithms=["HS256"])
        self.assertEqual((claims["name"], claims["video"]["room"]), ("Пётр Иванов (гость)", voice.room_name(self.room.id)))
        self.assertEqual(claims["video"]["canPublishSources"], ["microphone"])
        self.assertTrue(claims["video"]["canSubscribe"])
        self.assertFalse(claims["video"]["canPublishData"])
        self.assertTrue(claims["video"]["canPublish"])
        self.assertTrue(out.identity.startswith(f"guest-{link.id}-"))

        # Гость главным не становится; первый вошедший участник — да.
        self.assertIsNone(voice.host(self.room.id))
        presence = voice.presence(self.room.id)
        self.assertEqual(presence[0]["guest_name"], "Пётр Иванов (гость)")
        self.lk.rooms[out.room].add(self.users["bob"].id)
        await voice.handle_webhook({"event": "participant_joined", "room": {"name": out.room},
                                    "participant": {"identity": self.users["bob"].id}})
        self.assertEqual(voice.host(self.room.id), self.users["bob"].id)

        # Главный может вывести гостя.
        await self.call(voice_api.remove_participant, self.star.id, self.room.id, out.identity, user="bob")
        self.assertIn(("remove_participant", out.room, out.identity), self.lk.calls)

        # Отзыв: ссылка перестаёт работать, гостей по ней выводит.
        again = await self.guest_enters(link.code, "Пётр")
        await self.expect_error(404, guests.revoke_guest_link, self.star.id, link.id, user="carol")  # не в Звезде
        await self.call(guests.revoke_guest_link, self.star.id, link.id, user="alice")
        self.assertIn(("remove_participant", again.room, again.identity), self.lk.calls)
        from fastapi import HTTPException
        with self.assertRaises(HTTPException) as ctx:
            await self.public(guests.guest_info, link.code)
        self.assertEqual(ctx.exception.status_code, 404)

    async def test_guest_turns_camera_on_and_off_with_its_key(self):
        link = await self.call(guests.create_guest_link, self.star.id, self.room.id, guests.CreateGuestLink(hours=2), user="alice")
        out = await self.guest_enters(link.code, "Пётр")
        camera = lambda on, identity=out.identity, secret=out.secret: self.public(  # noqa: E731
            guests.guest_camera, link.code, guests.GuestCameraIn(identity=identity, secret=secret, on=on)
        )
        from fastapi import HTTPException
        # Чужой или поддельный ключ — отказ.
        for identity, secret in ((out.identity, "0" * 64), (f"guest-{link.id}-other", out.secret)):
            with self.assertRaises(HTTPException) as ctx:
                await camera(True, identity, secret)
            self.assertEqual(ctx.exception.status_code, 403)

        await camera(True)
        self.assertEqual([p.user_id for p in voice.cameras(self.room.id)], [out.identity])
        self.assertEqual(self.lk.sources(out.room, out.identity), ["MICROPHONE", "CAMERA"])
        await camera(False)
        self.assertEqual(voice.cameras(self.room.id), [])

        # Микрофон и звук гость выключил сам — участники это видят; с чужим ключом нельзя.
        quiet = lambda secret: self.public(guests.guest_quiet, link.code, guests.GuestQuietIn(  # noqa: E731
            identity=out.identity, secret=secret, mic_off=True, sound_off=False))
        with self.assertRaises(HTTPException) as ctx:
            await quiet("0" * 64)
        self.assertEqual(ctx.exception.status_code, 403)
        await quiet(out.secret)
        self.assertEqual([(p["mic_off"], p["sound_off"]) for p in voice.presence(self.room.id)], [(True, False)])

        # Рука гостя видна участникам, а в метаданных комнаты — и другим гостям; с чужим ключом нельзя.
        hand = lambda secret, up: self.public(guests.guest_hand, link.code, guests.GuestHandIn(  # noqa: E731
            identity=out.identity, secret=secret, up=up))
        with self.assertRaises(HTTPException) as ctx:
            await hand("0" * 64, True)
        self.assertEqual(ctx.exception.status_code, 403)
        await hand(out.secret, True)
        self.assertEqual([p["hand"] for p in voice.presence(self.room.id)], [True])
        await hand(out.secret, False)
        self.assertEqual([p["hand"] for p in voice.presence(self.room.id)], [False])

        # Главный в комнате выключает камеру гостя и не даёт включить снова.
        self.lk.rooms[out.room].add(self.users["bob"].id)
        await voice.handle_webhook({"event": "participant_joined", "room": {"name": out.room},
                                    "participant": {"identity": self.users["bob"].id}})
        await camera(True)
        await self.call(voice_api.block_camera, self.star.id, self.room.id, out.identity,
                        voice_api.CameraBlock(blocked=True), user="bob")
        self.assertEqual(voice.cameras(self.room.id), [])
        with self.assertRaises(HTTPException) as ctx:
            await camera(True)
        self.assertEqual(ctx.exception.status_code, 403)

        # Мест нет — 409.
        await self.call(voice_api.block_camera, self.star.id, self.room.id, out.identity,
                        voice_api.CameraBlock(blocked=False), user="bob")
        with mock.patch.object(voice, "MAX_CAMERAS", 1):
            await self.call(voice_api.start_camera, self.star.id, self.room.id, user="bob")
            with self.assertRaises(HTTPException) as ctx:
                await camera(True)
            self.assertEqual(ctx.exception.status_code, 409)

    async def test_guest_shares_screen_like_members(self):
        from fastapi import HTTPException
        link = await self.call(guests.create_guest_link, self.star.id, self.room.id, guests.CreateGuestLink(hours=2), user="alice")
        out = await self.guest_enters(link.code, "Пётр")
        screen = lambda on, who=out, secret=None: self.public(  # noqa: E731
            guests.guest_screen, link.code, guests.GuestScreenIn(identity=who.identity, secret=secret or who.secret, on=on))
        sharing = lambda: [p.user_id for p in voice.screen_sharers(self.room.id)]  # noqa: E731
        with self.assertRaises(HTTPException) as ctx:
            await screen(True, secret="0" * 64)
        self.assertEqual(ctx.exception.status_code, 403)

        await screen(True)
        self.assertEqual(sharing(), [out.identity])
        self.assertEqual(self.lk.sources(out.room, out.identity), ["MICROPHONE", "SCREEN_SHARE", "SCREEN_SHARE_AUDIO"])
        await screen(False)
        self.assertEqual(sharing(), [])
        self.assertEqual(self.lk.sources(out.room, out.identity), ["MICROPHONE"])

        # Показывают двое: третьему — кто именно, гостя тоже называем.
        for name in ("bob", "alice"):
            self.lk.rooms[out.room].add(self.users[name].id)
            await voice.handle_webhook({"event": "participant_joined", "room": {"name": out.room},
                                        "participant": {"identity": self.users[name].id}})
        await screen(True)
        await self.call(voice_api.start_screen, self.star.id, self.room.id, user="alice")
        other = await self.guest_enters(link.code, "Анна")
        with self.assertRaises(HTTPException) as ctx:
            await screen(True, other)
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertIn("Пётр (гость)", ctx.exception.detail)

        # Чужой показ гостя простой участник не остановит, а главный в комнате — да.
        await self.expect_error(403, voice_api.stop_screen_of, self.star.id, self.room.id, out.identity, user="alice")
        self.assertEqual(voice.host(self.room.id), self.users["bob"].id)
        await self.call(voice_api.stop_screen_of, self.star.id, self.room.id, out.identity, user="bob")
        self.assertEqual(sharing(), [self.users["alice"].id])

    async def test_listen_only_guest_can_watch_tracks_but_cannot_publish(self):
        from app.models.star import StarChannel
        async with self.Session() as db:
            channel = await db.get(StarChannel, self.room.id)
            channel.listen_only = True
            await db.commit()
        link = await self.call(guests.create_guest_link, self.star.id, self.room.id, guests.CreateGuestLink(), user="alice")
        out = await self.guest_enters(link.code, "Зритель")
        claims = jwt.decode(out.token, LK["LIVEKIT_API_SECRET"], algorithms=["HS256"])
        self.assertEqual(claims["video"]["room"], voice.room_name(self.room.id))
        self.assertTrue(claims["video"]["canSubscribe"])
        self.assertFalse(claims["video"]["canPublish"])
        self.assertFalse(claims["video"]["canPublishData"])
        self.assertEqual(claims["video"]["canPublishSources"], [])

    async def test_who_can_invite_guests(self):
        cabinet = await self.call(
            stars_api.create_channel, self.star.id,
            CreateChannel(kind="planet", name="Кабинет Боба", access="personal", cabinet_owner_id=self.users["bob"].id),
            user="owner",
        )
        await self.expect_error(403, guests.create_guest_link, self.star.id, cabinet.id, guests.CreateGuestLink(), user="alice")
        await self.call(guests.create_guest_link, self.star.id, cabinet.id, guests.CreateGuestLink(), user="bob")
        lobby_or_sat = next(c for c in self.star.channels if c.kind == "satellite")
        await self.expect_error(400, guests.create_guest_link, self.star.id, lobby_or_sat.id, guests.CreateGuestLink(), user="owner")
        gaming = await self.make_star(kind="gaming", name="Игры")
        planet = next(c for c in gaming.channels if c.kind == "planet")
        await self.expect_error(400, guests.create_guest_link, gaming.id, planet.id, guests.CreateGuestLink(), user="owner")
        self.assertEqual(len(await self.call(guests.list_guest_links, self.star.id, cabinet.id, user="alice")), 0)
        self.assertEqual(len(await self.call(guests.list_guest_links, self.star.id, cabinet.id, user="bob")), 1)
