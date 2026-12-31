"""«Путеводная»: ссылка одна на всех, а ученик видит только свою Комнату; Очередь, «Следующий», расписание.

Нужна PostgreSQL (TEST_DATABASE_URL); без базы тесты пропускаются.
"""

import tempfile
import uuid
from datetime import timedelta
from unittest import mock

from fastapi import HTTPException, Response
from sqlalchemy import select, update
from starlette.requests import Request

from app.api import admin, guest_chat, guests, room_activities, star_files, star_play, star_work
from app.api import guide as teacher
from app.api import guide_person as person
from app.api import stars as stars_api
from app.core import guide, livekit, notify, star_unread, voice
from app.core.config import settings
from app.models.guide import StarPersonDevice, StarQueueEntry, StarRoomAccess
from app.models.room_visit import RoomVisit
from app.models.star import StarMessage
from app.models.user import User
from app.schemas.room_activity import BoardItemBody
from app.schemas.star import CreateChannel, CreateInvite, CreateStar, SendStarMessage, UpdateChannel
from tests.stars_base import StarsTestBase
from tests.test_guest_chat import Upload
from tests.voice_fakes import FakeRoomService, configure_livekit


class Browser:
    """Cookie и User-Agent одного браузера; user — кто в нём вошёл в Quazar."""

    def __init__(self, user=None, agent="Mozilla/5.0 (iPhone) Safari/605", ip="10.0.0.1"):
        self.user, self.agent, self.ip, self.cookies = user, agent, ip, {}

    def request(self):
        cookie = "; ".join(f"{k}={v}" for k, v in self.cookies.items())
        return Request({"type": "http", "client": (self.ip, 1), "headers": [
            (b"user-agent", self.agent.encode()), (b"cookie", cookie.encode())]})

    def keep(self, response):
        for name, value in response.raw_headers:
            if name == b"set-cookie":
                assert b"HttpOnly" in value and b"Secure" in value
                k, _, v = value.decode().partition(";")[0].partition("=")
                self.cookies[k] = v


class Pupil:
    """Браузер с открытой страницей ученика."""

    def __init__(self, test, code: str, key: person.Key):
        self.test, self.code, self.key = test, code, key

    @property
    def id(self) -> str:
        return self.key.identity

    async def ask(self, fn, body=person.Key, *args, **fields):
        return await self.test.public(fn, self.code, *args, body(**self.key.model_dump(), **fields))

    async def state(self):
        return await self.ask(person.state)

    async def knock(self, channel_id=None):
        body = person.KnockIn(**self.key.model_dump(), channel_id=channel_id)
        return await self.test.public(person.knock, self.code, body, Response())

    async def connect(self):
        """Страница видит «впустили» и подключается."""
        out = await self.ask(person.join)
        room = out.room.removeprefix("planet:") if ":" in out.room else voice.channel_from_room(out.room)
        await self.test.hook("participant_joined", room, self.id, "x")
        return room

    async def chat(self, channel_id, **kw):
        return (await self.ask(person.messages, person.ChatIn, channel_id=channel_id, **kw)).messages

    async def texts(self, channel_id):
        return [m.text for m in await self.chat(channel_id)]

    async def say(self, channel_id, text="", **kw):
        return await self.ask(person.send, person.SendIn, channel_id=channel_id, text=text, **kw)


class GuideTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        configure_livekit(self)
        self.lk = FakeRoomService()
        media = tempfile.TemporaryDirectory()
        self.addCleanup(media.cleanup)
        self.pushed: list = []
        for patcher in (mock.patch.object(livekit, "room_service", self.lk),
                        mock.patch.object(settings, "MEDIA_ROOT", media.name),
                        mock.patch.object(notify, "push_later", lambda ids, payload: self.pushed.append((ids, payload)))):
            patcher.start()
            self.addCleanup(patcher.stop)
        person._opened.clear()
        guest_chat._sent.clear()
        async with self.Session() as db:
            await db.execute(update(User).where(User.username == "owner").values(business_kind="gift"))
            await db.commit()
        self.star = await self.make_star(kind="guide")
        self.sid = self.star.id
        self.anya_room = await self.add("Аня")
        self.borya_room = await self.add("Боря")
        self.a, self.b = self.anya_room.channel_id, self.borya_room.channel_id
        self.code = (await self.cabinet()).code
        self.anya = await self.met("Аня", self.anya_room.people[0].id)
        self.borya = await self.met("Боря", self.borya_room.people[0].id)
        self.pushed.clear()

    # --- помощники ---

    async def public(self, fn, *args, **kw):
        async with self.Session() as db:
            return await fn(*args, db=db, **kw)

    async def refused(self, status_code: int, call):
        with self.assertRaises(HTTPException) as ctx:
            await call
        self.assertEqual(ctx.exception.status_code, status_code, ctx.exception.detail)

    async def hook(self, event, channel_id, identity, name=""):
        room = voice.room_name(channel_id)
        people = self.lk.rooms.setdefault(room, set())
        (people.add if event == "participant_joined" else people.discard)(identity)
        await voice.handle_webhook({"event": event, "room": {"name": room}, "participant": {"identity": identity, "name": name}})

    async def add(self, *names):
        return await self.call(teacher.add_room, self.sid, teacher.NewRoom(names=list(names)), user="owner")

    async def info(self, browser=None, code=None):
        browser = browser or Browser()
        return await self.public(person.info, code or self.code, browser.request(), browser.user)

    async def open(self, name="", browser=None, other=False):
        """Открыть ссылку Звезды и представиться."""
        browser, response = browser or Browser(), Response()
        person._opened.clear()
        key = await self.public(person.open_link, self.code, person.OpenIn(name=name, other=other), browser.request(), response, browser.user)
        browser.keep(response)
        return Pupil(self, self.code, key)

    async def met(self, name, person_id, browser=None, other=False):
        """Представился, учитель отметил, кто это, — дальше устройство узнаём."""
        pupil = await self.open(name, browser, other)
        await pupil.knock()
        await self.decide("same", name, person_id=person_id)
        await pupil.ask(person.leave)
        return pupil

    async def cabinet(self):
        return await self.call(teacher.get_guide, self.sid, user="owner")

    async def go(self, channel_id):
        """Учитель идёт в Комнату, как это делает сайт: запрос, потом голос."""
        uid = self.users["owner"].id
        for old in voice.channels_with_user(self.sid, uid):
            await self.hook("participant_left", old, uid)
        await self.call(teacher.enter, self.sid, teacher.RoomBody(channel_id=channel_id), user="owner")
        await self.hook("participant_joined", channel_id, uid)

    async def end(self, channel_id):
        await self.call(teacher.end, self.sid, teacher.RoomBody(channel_id=channel_id), user="owner")

    async def decide(self, choice, name=None, **fields):
        entry = next(q for q in (await self.cabinet()).queue if name in (None, q.name))
        return await self.call(teacher.decide, self.sid, entry.id, teacher.Decision(choice=choice, **fields), user="owner")

    async def tell(self, channel_id, text, **kw):
        return await self.call(stars_api.send_message, self.sid, channel_id, SendStarMessage(text=text, **kw), user="owner")

    async def book(self, channel_id, start, minutes=60, **kw):
        at = guide.now() + timedelta(minutes=start)
        body = star_work.BookingBody(title="Урок", starts_at=at, ends_at=at + timedelta(minutes=minutes), **kw)
        return await self.call(star_work.create_booking, self.sid, channel_id, body, user="owner")

    async def lesson(self, pupil, channel_id):
        await self.go(channel_id)
        await pupil.knock()
        await pupil.connect()

    # --- кому можно ---

    async def test_only_with_business(self):
        await self.expect_error(403, stars_api.create_star, CreateStar(name="Моя", kind="guide"), user="alice")
        self.assertFalse((await self.call(stars_api.get_limits, user="alice")).can_create_guide)
        async with self.Session() as db:
            # Premium и «Бизнес» — разные подписки.
            await admin.grant_premium(self.users["alice"].id, admin.PremiumGrantBody(), me=self.users["owner"], db=db)
        async with self.Session() as db:
            self.users["alice"] = await db.get(User, self.users["alice"].id)
        self.assertFalse((await self.call(stars_api.get_limits, user="alice")).can_create_guide)
        async with self.Session() as db:
            out = await admin.grant_business(self.users["alice"].id, admin.PremiumGrantBody(months=1), me=self.users["owner"], db=db)
        self.assertEqual((out.business_kind, out.premium_kind, out.premium_until), ("gift", "gift", None))
        self.assertIsNotNone(out.business_until)
        async with self.Session() as db:
            self.users["alice"] = await db.get(User, self.users["alice"].id)
        self.assertTrue((await self.call(stars_api.get_limits, user="alice")).can_create_guide)
        star = await self.call(stars_api.create_star, CreateStar(name="Моя", kind="guide"), user="alice")
        self.assertEqual((star.kind, star.channels, star.floors), ("guide", [], []))
        # Сняли «Бизнес» — Premium и уже созданная Звезда остаются, новую не создать.
        async with self.Session() as db:
            out = await admin.revoke_business(self.users["alice"].id, me=self.users["owner"], db=db)
        self.assertEqual((out.business_kind, out.premium_kind), (None, "gift"))
        async with self.Session() as db:
            self.users["alice"] = await db.get(User, self.users["alice"].id)
        await self.expect_error(403, stars_api.create_star, CreateStar(name="Ещё", kind="guide"), user="alice")
        await self.call(teacher.get_guide, star.id, user="alice")

    async def test_old_apps_do_not_get_it(self):
        self.assertEqual(await self.call(stars_api.list_stars, user="owner"), [])
        self.assertEqual([s.id for s in await self.call(stars_api.list_stars, user="owner", with_guide=True)], [self.sid])
        await self.anya.say(self.a, "привет")
        async with self.Session() as db:
            self.assertEqual(await star_unread.unread_for(db, self.users["owner"].id, with_guide=False), [])
            self.assertEqual([u.channel_id for u in await star_unread.unread_for(db, self.users["owner"].id)], [self.a])

    async def test_nobody_else_can_get_inside(self):
        await self.expect_error(400, stars_api.create_invite, self.sid, CreateInvite(), user="owner")
        await self.expect_error(400, stars_api.create_channel, self.sid, CreateChannel(kind="planet", name="Ещё"), user="owner")
        await self.expect_error(400, stars_api.create_channel, self.sid, CreateChannel(kind="satellite", name="чат"), user="owner")
        await self.expect_error(400, guests.create_guest_link, self.sid, self.a, guests.CreateGuestLink(hours=1), user="owner")
        await self.expect_error(400, star_play.new_temporary_planet, self.sid, star_play.TempPlanetBody(), user="owner")
        await self.expect_error(400, stars_api.update_channel, self.sid, self.a, UpdateChannel(access="invite"), user="owner")
        await self.expect_error(404, teacher.get_guide, self.sid, user="alice")
        self.assertEqual((await self.call(stars_api.update_channel, self.sid, self.a, UpdateChannel(name="Аня, 7 класс"), user="owner")).name, "Аня, 7 класс")

    # --- чужого не видно ---

    async def test_pupil_gets_nothing_from_another_room(self):
        secret = await self.tell(self.b, "диагноз Бори")
        file = await self.call(star_files.upload_file, self.sid, self.b, Upload(b"secret"), user="owner", name="анализы.txt")
        await self.tell(self.b, "", file_id=file.id)
        mine = await self.borya.ask(person.messages, person.ChatIn, channel_id=self.b)
        self.assertIn("диагноз Бори", [m.text for m in mine.messages])

        room = {"channel_id": self.b}
        await self.refused(404, self.anya.ask(person.messages, person.ChatIn, **room))
        await self.refused(404, self.anya.ask(person.files, person.RoomIn, **room))
        await self.refused(404, self.anya.ask(person.board, person.RoomIn, **room))
        await self.refused(404, self.anya.ask(person.send, person.SendIn, text="привет", **room))
        await self.refused(404, self.public(person.file_link, self.code, file.id, person.RoomIn(**self.anya.key.model_dump(), **room)))
        # Файл другой Комнаты через свою — тоже нет.
        await self.refused(404, self.public(person.file_link, self.code, file.id, person.RoomIn(**self.anya.key.model_dump(), channel_id=self.a)))
        await self.refused(404, self.public(
            person.upload, self.code, Upload(b"x"), identity=self.anya.id, secret=self.anya.key.secret, channel_id=self.b, name="x.txt"))
        # Ответ на чужое сообщение не раскрывает цитату.
        async with self.Session() as db:
            db.add(StarMessage(star_id=self.sid, channel_id=self.a, sender_id=self.users["owner"].id, text="смотри", reply_to_id=secret.id))
            await db.commit()
        got = await self.anya.chat(self.a)
        self.assertEqual([(m.text, m.reply_to) for m in got], [("смотри", None)])
        # В «своём» состоянии нет ни имён, ни Комнат других.
        text = (await self.anya.state()).model_dump_json()
        self.assertNotIn("Боря", text)
        self.assertNotIn(self.b, text)

    async def test_keys_are_personal(self):
        forged = person.Key(identity=self.borya.id, secret=self.anya.key.secret)
        await self.refused(410, self.public(person.state, self.code, forged))
        await self.refused(410, self.public(person.state, self.code, person.Key(identity="guest-p" + str(uuid.uuid4()), secret="x")))
        self.assertEqual((await self.anya.state()).name, "Аня")
        async with self.Session() as db:
            hashes = list((await db.execute(select(StarPersonDevice.key_hash))).scalars())
        self.assertNotIn(self.anya.key.secret, hashes)

    async def test_two_lessons_in_a_row_leave_no_trace(self):
        await self.lesson(self.anya, self.a)
        await self.anya.say(self.a, "моё домашнее")
        await self.tell(self.a, "оценка Ани")
        await self.borya.knock()
        waiting = await self.borya.state()
        self.assertEqual((waiting.status, waiting.busy), ("waiting", True))
        self.assertNotIn("Аня", waiting.model_dump_json())
        # Аня ещё в Комнате — «Следующий» выводит её и впускает Борю.
        q = await self.cabinet()
        self.assertEqual(q.next_id, q.queue[0].id)
        await self.go(self.b)
        self.assertIn(("remove_participant", voice.room_name(self.a), self.anya.id), self.lk.calls)
        self.assertEqual((await self.borya.state()).status, "admitted")
        await self.borya.connect()
        self.assertEqual(await self.borya.texts(self.b), [])
        self.assertEqual(await self.anya.texts(self.a), ["моё домашнее", "оценка Ани"])
        # Старым токеном Аня в Комнату Бори не попадёт, а в свою — только через Очередь.
        for room in (self.b, self.a):
            await self.hook("participant_joined", room, self.anya.id)
            self.assertNotIn(self.anya.id, [p.user_id for p in voice.participants(room)])
        self.assertEqual((await self.anya.knock()).status, "waiting")

    async def test_history_between_lessons(self):
        sent = await self.anya.say(self.a, "вопрос по задаче")
        self.assertEqual((sent.author, sent.mine), ("Аня", True))
        await self.tell(self.a, "ответ")
        got = await self.anya.chat(self.a)
        self.assertEqual([(m.text, m.mine) for m in got], [("вопрос по задаче", True), ("ответ", False)])
        # Учителю — уведомление, как о Спутнике.
        self.assertTrue(any(self.users["owner"].id in ids for ids, p in self.pushed if p["title"].startswith("Аня")))
        page = await self.anya.ask(person.messages, person.ChatIn, channel_id=self.a, before=got[1].created_at)
        self.assertEqual([m.text for m in page.messages], ["вопрос по задаче"])

    async def test_files(self):
        upload = await self.public(person.upload, self.code, Upload(b"hw"), identity=self.anya.id,
                                   secret=self.anya.key.secret, channel_id=self.a, name="дз.txt")
        await self.anya.say(self.a, "", file_id=upload.file.id, file_key=upload.key)
        self.assertEqual([m.file.name for m in await self.anya.ask(person.files, person.RoomIn, channel_id=self.a)], ["дз.txt"])
        link = await self.public(person.file_link, self.code, upload.file.id, person.RoomIn(**self.anya.key.model_dump(), channel_id=self.a))
        self.assertIn(upload.file.id, link.url)
        self.assertEqual(await self.borya.ask(person.files, person.RoomIn, channel_id=self.b), [])

    async def test_board(self):
        async def put(who, room, text, item=None, revision=0):
            item = item or uuid.uuid4()
            body = person.BoardIn(**who.key.model_dump(), channel_id=room, item=BoardItemBody(kind="note", text=text, revision=revision))
            return await self.public(person.put_item, self.code, item, body)

        await self.refused(409, put(self.anya, self.a, "рано"))
        await self.lesson(self.anya, self.a)
        note = await put(self.anya, self.a, "задача")
        owner_note = await self.call(room_activities.put_board_item, self.sid, self.a, uuid.uuid4(), BoardItemBody(kind="note", text="ответ"), user="owner")
        out = await self.anya.ask(person.board, person.RoomIn, channel_id=self.a)
        self.assertEqual(([i["text"] for i in out.items], out.editable), (["задача", "ответ"], True))
        await self.refused(404, put(self.anya, self.b, "чужая"))
        # Гость на одну встречу видит только то, что появилось при нём, и чужое не поправит.
        mum = await self.open("Мама")
        await mum.knock()
        await self.decide("one", channel_id=self.a)
        await mum.connect()
        self.assertEqual((await mum.ask(person.board, person.RoomIn, channel_id=self.a)).items, [])
        await self.refused(404, put(mum, self.a, "взлом", uuid.UUID(owner_note["id"]), owner_note["revision"]))
        edited = await put(self.anya, self.a, "задача 2", uuid.UUID(note["id"]), note["revision"])
        self.assertEqual(edited["created_at"], note["created_at"])
        await self.public(person.delete_item, self.code, uuid.UUID(note["id"]),
                          person.BoardDeleteIn(**self.anya.key.model_dump(), channel_id=self.a, revision=edited["revision"]))
        await self.end(self.a)
        await self.refused(409, put(self.anya, self.a, "после урока"))
        self.assertEqual(len((await self.anya.ask(person.board, person.RoomIn, channel_id=self.a)).items), 1)

    # --- новое устройство ---

    async def test_link_itself_opens_nothing(self):
        await self.tell(self.a, "личное")
        info = await self.info()
        self.assertEqual((info.known_as, info.star_id), (None, self.sid))
        await self.refused(422, self.open())
        other = await self.open("Кто-то")
        state = await other.state()
        self.assertEqual((state.approved, state.rooms, state.name), (False, [], "Кто-то"))
        self.assertNotIn("Аня", state.model_dump_json())
        for fn, body in ((person.messages, person.ChatIn), (person.files, person.RoomIn), (person.board, person.RoomIn),
                         (person.send, person.SendIn)):
            await self.refused(403, other.ask(fn, body, channel_id=self.a))
        await self.refused(403, other.ask(person.join))
        self.assertEqual((await other.knock()).status, "waiting")
        await self.go(self.a)  # учитель вошёл — незнакомца это не впускает
        self.assertEqual((await other.state()).status, "waiting")
        q = (await self.cabinet()).queue[0]
        self.assertEqual((q.name, q.channel_id, q.known), ("Кто-то", None, False))
        self.assertIsNone((await self.cabinet()).next_id)
        await self.decide("no")
        self.assertEqual((await other.state()).status, "refused")
        await self.refused(403, other.knock())

    async def test_teacher_says_who_it_is(self):
        await self.tell(self.a, "личное")
        anya_id = self.anya_room.people[0].id
        phone = await self.open("Анечка")
        await phone.knock()
        await self.decide("same", person_id=anya_id)
        state = await phone.state()
        self.assertEqual((state.approved, state.name, state.status, state.channel_id), (True, "Аня", "waiting", self.a))
        self.assertEqual(await phone.texts(self.a), ["личное"])
        devices = next(p for r in (await self.cabinet()).rooms for p in r.people if p.id == anya_id).devices
        self.assertEqual([(d.guest_name, d.label, d.account) for d in devices],
                         [("Аня", "Safari · iPhone", False), ("Анечка", "Safari · iPhone", False)])
        # Ошиблись: «Отвязать» закрывает только это устройство.
        await self.call(teacher.unlink_device, self.sid, devices[1].id, user="owner")
        await self.refused(410, phone.chat(self.a))
        self.assertEqual(await self.anya.texts(self.a), ["личное"])

    async def test_new_pupil_from_the_queue(self):
        vera = await self.open("Вера")
        await vera.knock()
        out = await self.decide("pupil")
        room = next(r for r in out.rooms if r.people[0].name == "Вера")
        q = out.queue[0]
        self.assertEqual((q.channel_id, q.known, out.next_id), (room.channel_id, True, q.id))
        self.assertEqual(len(out.rooms), 3)
        await self.go(room.channel_id)
        self.assertEqual((await vera.state()).status, "admitted")
        # Чужую Звезду или Комнату решением не открыть.
        gleb = await self.open("Глеб")
        await gleb.knock()
        await self.refused(404, self.decide("same", "Глеб", person_id=str(uuid.uuid4())))
        await self.refused(404, self.decide("all", "Глеб"))

    async def test_browser_is_recognised_after_it_forgot_the_page(self):
        """Safari стирает записанное страницей — остаётся cookie."""
        browser = Browser()
        pupil = await self.met("Аня", self.anya_room.people[0].id, browser)
        self.assertEqual((await self.info(browser)).known_as, "Аня")
        again = await self.open("", browser)
        self.assertEqual(again.id, pupil.id)
        # Общий планшет: «Это не я» — снова знакомимся, и ничего Аниного не видно.
        brother = await self.open("Боря", browser, other=True)
        self.assertFalse((await brother.state()).approved)
        browser.cookies = {k: v[:-1] + "x" for k, v in browser.cookies.items()}
        self.assertIsNone((await self.info(browser)).known_as)

    async def test_account_is_recognised_everywhere(self):
        alice = self.users["alice"]
        await self.met("Аня", self.anya_room.people[0].id, Browser(alice))
        laptop = Browser(alice, "Mozilla/5.0 (Windows) Chrome/140")
        self.assertEqual((await self.info(laptop)).known_as, "Аня")
        self.assertTrue((await (await self.open("", laptop)).state()).approved)
        # Брат с того же аккаунта: аккаунт остаётся Аниным, а он — сам по себе.
        await self.met("Боря", self.borya_room.people[0].id, laptop, other=True)
        self.assertEqual((await self.info(Browser(alice))).known_as, "Аня")
        self.assertIsNone((await self.info(Browser(self.users["bob"]))).known_as)
        # Отвязали одно устройство аккаунта — забыли его на всех.
        people = {p.name: p for r in (await self.cabinet()).rooms for p in r.people}
        await self.call(teacher.unlink_device, self.sid, next(d.id for d in people["Аня"].devices if d.account), user="owner")
        self.assertIsNone((await self.info(Browser(alice))).known_as)
        self.assertEqual((await self.anya.state()).name, "Аня")

    async def test_guest_for_one_meeting(self):
        await self.lesson(self.anya, self.a)
        await self.tell(self.a, "до мамы")
        old = await self.call(star_files.upload_file, self.sid, self.a, Upload(b"old"), user="owner", name="прошлое.txt")
        await self.tell(self.a, "", file_id=old.id)
        mum = await self.open("Мама")
        await mum.knock()
        await self.decide("one", channel_id=self.a)
        await self.tell(self.a, "при маме")
        # Прошлых файлов нет ни в списке, ни по прямому запросу.
        self.assertEqual(await mum.ask(person.files, person.RoomIn, channel_id=self.a), [])
        await self.refused(404, self.public(person.file_link, self.code, old.id, person.RoomIn(**mum.key.model_dump(), channel_id=self.a)))
        self.assertEqual((await mum.state()).status, "admitted")
        await mum.connect()
        self.assertEqual(await mum.texts(self.a), ["при маме"])
        # Связь оборвалась у Ани, внутри мама — разовый гость: Аня возвращается через Очередь.
        await self.hook("participant_left", self.a, self.anya.id)
        self.assertEqual((await self.anya.knock()).status, "waiting")
        self.assertEqual((await self.cabinet()).queue[0].reason, "returning")
        await self.go(self.a)
        await self.anya.connect()
        await self.end(self.a)
        await self.tell(self.a, "после встречи")
        await self.refused(404, mum.chat(self.a))
        self.assertEqual((await mum.state()).status, "idle")
        # Пришла снова — опять решает учитель, а старое ей не показываем и в Очереди.
        self.assertEqual((await mum.knock()).status, "waiting")
        q = next(q for q in (await self.cabinet()).queue if q.name == "Мама")
        self.assertEqual((q.known, q.channel_id), (False, self.a))
        await self.refused(404, mum.chat(self.a))
        await self.decide("one", "Мама")
        self.assertEqual(await mum.texts(self.a), ["при маме"])

    async def test_from_now_on_and_whole_history(self):
        await self.lesson(self.anya, self.a)
        await self.tell(self.a, "раньше")
        for name, choice, seen in (("Папа", "now", ["позже"]), ("Мама", "all", ["раньше", "позже"])):
            guest = await self.open(name)
            await guest.knock()
            await self.decide(choice, channel_id=self.a)
            if choice == "now":
                await self.tell(self.a, "позже")
            self.assertEqual(await guest.texts(self.a), seen)
        room = next(r for r in (await self.cabinet()).rooms if r.channel_id == self.a)
        self.assertEqual([(p.name, p.history) for p in room.people], [("Аня", True), ("Папа", False), ("Мама", True)])

    async def test_new_room_for_everyone(self):
        await self.lesson(self.anya, self.a)
        await self.tell(self.a, "личное Ани")
        await self.borya.say(self.b, "личное Бори")
        mum = await self.open("Мама")
        await mum.knock()
        out = await self.decide("new", channel_id=self.a)
        room = out.channel_id
        self.assertNotIn(room, (self.a, None))
        await self.go(room)
        for who in (self.anya, mum):
            self.assertEqual((await who.state()).status, "admitted")
            self.assertEqual(await who.connect(), room)
            self.assertEqual((await who.state()).status, "inside")
            self.assertEqual(await who.texts(room), [])
        await self.refused(404, mum.chat(self.a))
        self.assertEqual(await self.anya.texts(self.a), ["личное Ани"])
        self.assertEqual({r.channel_id for r in (await self.anya.state()).rooms}, {self.a, room})

    async def test_replaced_link(self):
        browser = Browser()
        await self.met("Аня", self.anya_room.people[0].id, browser)
        stranger = await self.open("Кто-то")
        await stranger.knock()
        old = self.code
        out = await self.call(teacher.replace_link, self.sid, user="owner")
        self.assertNotEqual(out.code, old)
        self.assertEqual(out.queue, [])
        await self.refused(404, self.info(code=old))
        await self.refused(410, stranger.state())
        # Знакомых узнаём и по новой.
        self.assertEqual((await self.info(browser, out.code)).known_as, "Аня")
        self.assertTrue((await self.anya.state()).approved)

    async def test_removed_person_and_room(self):
        room = (await self.call(teacher.add_person, self.sid, self.a, teacher.NewPerson(name="Папа"), user="owner")).rooms[0]
        dad = await self.met("Папа", room.people[1].id)
        await self.anya.say(self.a, "останется")
        await self.call(teacher.remove_person, self.sid, self.a, self.anya_room.people[0].id, user="owner")
        await self.refused(410, self.anya.state())
        async with self.Session() as db:
            kept = (await db.execute(select(StarMessage).where(StarMessage.channel_id == self.a))).scalars().one()
        self.assertEqual((kept.bot_name, kept.person_id), ("Аня", None))
        await self.call(stars_api.delete_channel, self.sid, self.a, user="owner")
        await self.refused(410, dad.state())
        self.assertEqual([r.channel_id for r in (await self.cabinet()).rooms], [self.b])

    # --- Очередь ---

    async def test_direct_entry_only_to_the_teacher_with_own_people(self):
        self.assertEqual((await self.anya.knock()).status, "waiting")  # учителя нет
        await self.go(self.a)
        self.assertEqual((await self.anya.state()).status, "admitted")
        await self.anya.connect()
        await self.hook("participant_left", self.a, self.anya.id)
        self.assertEqual((await self.anya.knock()).status, "admitted")  # обрыв: учитель внутри один
        await self.anya.connect()
        await self.hook("participant_left", self.a, self.anya.id)
        await self.hook("participant_left", self.a, self.users["owner"].id)
        self.assertEqual((await self.anya.knock()).status, "waiting")

    async def test_family_joins_each_other(self):
        family = await self.add("Вера", "Глеб")
        vera, gleb = [await self.met(p.name, p.id) for p in family.people]
        await self.lesson(vera, family.channel_id)
        self.assertEqual((await gleb.knock()).status, "admitted")
        self.assertEqual((await gleb.state()).rooms[0].others, ["Вера"])

    async def test_schedule_goes_first(self):
        await self.book(self.b, 10)
        await self.anya.knock()
        await self.borya.knock()
        cabinet = await self.cabinet()
        self.assertEqual([(q.name, q.reason) for q in cabinet.queue], [("Аня", "early"), ("Боря", "schedule")])
        self.assertEqual(cabinet.next_id, cabinet.queue[1].id)
        await self.go(self.b)
        await self.borya.connect()
        await self.end(self.b)
        # Урок был — вернулся он уже не по графику.
        await self.hook("participant_left", self.b, self.users["owner"].id)
        await self.borya.knock()
        q = next(q for q in (await self.cabinet()).queue if q.name == "Боря")
        self.assertEqual(q.reason, "again")

    async def test_queue_forgets_closed_pages(self):
        await self.anya.knock()
        async with self.Session() as db:
            await db.execute(update(StarQueueEntry).values(seen_at=guide.now() - timedelta(minutes=5)))
            await db.commit()
        self.assertEqual((await self.cabinet()).queue, [])
        await self.anya.state()  # страница снова ожила — место прежнее
        self.assertEqual(len((await self.cabinet()).queue), 1)
        await self.anya.ask(person.leave)
        self.assertEqual((await self.cabinet()).queue, [])
        await self.borya.knock()
        async with self.Session() as db:
            await db.execute(update(StarQueueEntry).values(seen_at=guide.now() - timedelta(hours=1)))
            await db.commit()
            self.assertEqual(await guide.sweep(db), 1)

    async def test_queue_survives_restart(self):
        await self.anya.knock()
        voice.reset()
        self.assertEqual([q.name for q in (await self.cabinet()).queue], ["Аня"])

    async def test_once_access_closes_when_everyone_leaves(self):
        await self.lesson(self.anya, self.a)
        mum = await self.open("Мама")
        await mum.knock()
        await self.decide("one", channel_id=self.a)
        await mum.connect()
        for who in (self.users["owner"].id, self.anya.id, mum.id):
            await self.hook("participant_left", self.a, who)
        await self.refused(404, mum.chat(self.a))
        async with self.Session() as db:
            self.assertEqual(list((await db.execute(select(StarRoomAccess.until).where(StarRoomAccess.once.is_(True), StarRoomAccess.until.is_(None)))).scalars()), [])
            visits = list((await db.execute(select(RoomVisit).where(RoomVisit.person_id.is_not(None)))).scalars())
        self.assertEqual(len(visits), 2)

    # --- расписание ---

    async def test_teacher_has_one_meeting_at_a_time(self):
        await self.book(self.a, 60)
        error = await self.expect_error(
            409, star_work.create_booking, self.sid, self.b,
            star_work.BookingBody(title="Урок", starts_at=guide.now() + timedelta(minutes=90), ends_at=guide.now() + timedelta(minutes=120)),
            user="owner")
        self.assertIn("У вас в это время встреча", error.detail)
        booking = await self.book(self.b, 130, record=True)
        self.assertFalse(booking.record)
        self.assertEqual((await self.borya.state()).rooms[0].starts_at, booking.starts_at)
        self.assertEqual({r.channel_id: r.next_meeting is not None for r in (await self.cabinet()).rooms}, {self.a: True, self.b: True})

    async def test_opening_rate(self):
        browser = Browser()
        person._opened.clear()
        for i in range(person.IP_RATE + 1):
            call = self.public(person.open_link, self.code, person.OpenIn(name="Кто-то"), browser.request(), Response(), None)
            await (self.refused(429, call) if i == person.IP_RATE else call)
        for i in range(person.MAX_UNKNOWN):
            await (await self.open(f"Кто-то {i}")).knock()
        await self.refused(429, self.open("Ещё"))
        # Знакомым чужая толпа не мешает.
        self.assertEqual((await self.anya.knock()).status, "waiting")
