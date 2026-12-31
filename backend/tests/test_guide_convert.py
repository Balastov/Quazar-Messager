"""Рабочая Звезда становится «Путеводной»: общая переписка — архив учителя, у каждого ученика своя Комната.

Нужна PostgreSQL (TEST_DATABASE_URL); без базы тесты пропускаются.
"""

from datetime import timedelta

from sqlalchemy import select

from app.api import guests, star_work
from app.api import guide as teacher
from app.api import guide_convert as convert
from app.api import guide_person as person
from app.api import stars as stars_api
from app.core import guide, voice
from app.models.guide import StarPerson
from app.models.star import Star, StarBooking, StarGuestLink, StarInvite, StarMember, StarMessage
from app.models.user import User
from app.schemas.star import CreateChannel, SendStarMessage
from tests.test_guide import Browser, GuideTest


class ConvertTest(GuideTest):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        async with self.Session() as db:
            (await db.get(User, self.users["owner"].id)).premium_kind = "gift"
            await db.commit()
        async with self.Session() as db:
            self.users["owner"] = await db.get(User, self.users["owner"].id)
        star = await self.make_star(kind="work", name="Уроки")
        self.wid = star.id
        for name in ("alice", "bob"):
            await self.join(self.wid, name)
        room = await self.call(stars_api.create_channel, self.wid, CreateChannel(kind="planet", name="Урок"), user="owner")
        self.common = room.id
        for who, text in (("alice", "секрет Алисы"), ("bob", "секрет Боба")):
            await self.call(stars_api.send_message, self.wid, self.common, SendStarMessage(text=text), user=who)

    def pupil(self, user, **kw):
        return convert.PupilIn(user_id=self.users[user].id, name=user.title(), **kw)

    async def convert(self, *pupils, user="owner"):
        return await self.call(convert.convert, self.wid, convert.ConvertIn(pupils=list(pupils)), user=user)

    async def visit(self, user):
        self.code = (await self.call(teacher.get_guide, self.wid, user="owner")).code
        browser = Browser(self.users[user])
        self.assertEqual((await self.info(browser)).known_as, user.title())
        return await self.open("", browser)

    async def test_plan(self):
        out = await self.call(convert.plan, self.wid, user="owner")
        common = next(c for c in out.channels if c.id == self.common)
        self.assertEqual((common.messages, set(common.authors), common.others),
                         (2, {self.users["alice"].id, self.users["bob"].id}, False))
        self.assertEqual(({m.username for m in out.members}, out.business), ({"alice", "bob"}, True))
        await self.expect_error(403, convert.plan, self.wid, user="alice")
        await self.expect_error(400, convert.plan, self.sid, user="owner")
        async with self.Session() as db:
            (await db.get(User, self.users["bob"].id)).is_superuser = True
            await db.commit()
        await self.expect_error(403, convert.plan, self.wid, user="bob")

    async def test_common_room_becomes_the_archive(self):
        at = guide.now() + timedelta(days=1)
        booking = await self.call(star_work.create_booking, self.wid, self.common, star_work.BookingBody(
            title="Алиса", starts_at=at, ends_at=at + timedelta(hours=1), attendees=[self.users["alice"].id]), user="owner")
        link = await self.call(guests.create_guest_link, self.wid, self.common, guests.CreateGuestLink(hours=5), user="owner")
        detail = await self.convert(self.pupil("alice"), self.pupil("bob"))
        self.assertEqual((detail.kind, detail.floors, [m.user.username for m in detail.members]), ("guide", [], ["owner"]))
        self.assertTrue(all(c.kind == "planet" and c.access == "open" and c.floor_id is None for c in detail.channels))

        rooms = (await self.call(teacher.get_guide, self.wid, user="owner")).rooms
        mine = {r.people[0].name: r.channel_id for r in rooms if r.people}
        self.assertEqual(set(mine), {"Alice", "Bob"})
        self.assertNotIn(self.common, mine.values())
        # Архив учитель читает, ученики о нём не знают; входят по аккаунту, без Очереди.
        kept = await self.call(stars_api.list_messages, self.wid, self.common, limit=50, before_id=None, user="owner")
        self.assertEqual({m.text for m in kept}, {"секрет Алисы", "секрет Боба"})
        alice = await self.visit("alice")
        state = await alice.state()
        self.assertEqual([r.channel_id for r in state.rooms], [mine["Alice"]])
        self.assertEqual(await alice.texts(mine["Alice"]), [])
        await self.refused(404, alice.chat(self.common))
        await self.expect_error(404, stars_api.get_star, self.wid, user="alice")
        async with self.Session() as db:
            moved = await db.get(StarBooking, booking.id)
            self.assertEqual((moved.channel_id, moved.created_by, moved.attendees), (mine["Alice"], self.users["owner"].id, []))
            self.assertTrue((await db.get(StarGuestLink, link.id)).revoked)
            self.assertEqual(list((await db.execute(select(StarInvite).where(StarInvite.star_id == self.wid))).scalars()), [])
        await self.expect_error(400, convert.convert, self.wid, convert.ConvertIn(pupils=[]), user="owner")

    async def test_own_room_with_history_or_without(self):
        own = await self.call(stars_api.create_channel, self.wid, CreateChannel(kind="satellite", name="алиса"), user="owner")
        await self.call(stars_api.send_message, self.wid, own.id, SendStarMessage(text="моё"), user="alice")
        await self.convert(self.pupil("alice", channel_id=own.id, history=True), self.pupil("bob", channel_id=self.common))
        alice, bob = await self.visit("alice"), await self.visit("bob")
        self.assertEqual([(m.text, m.mine) for m in await alice.chat(own.id)], [("моё", True)])
        self.assertEqual(await bob.texts(self.common), [])  # писали и другие, историю не открывали

    async def test_refusals_change_nothing(self):
        await self.expect_error(409, convert.convert, self.wid, convert.ConvertIn(pupils=[self.pupil("carol")]), user="owner")
        await self.expect_error(409, convert.convert, self.wid, convert.ConvertIn(pupils=[self.pupil("alice", channel_id=self.a)]), user="owner")
        await self.expect_error(403, convert.convert, self.wid, convert.ConvertIn(pupils=[]), user="alice")
        await self.hook("participant_joined", self.common, self.users["owner"].id)
        await self.expect_error(409, convert.convert, self.wid, convert.ConvertIn(pupils=[]), user="owner")
        voice.reset()
        async with self.Session() as db:
            (await db.get(User, self.users["owner"].id)).business_kind = None
            await db.commit()
        await self.expect_error(403, convert.convert, self.wid, convert.ConvertIn(pupils=[]), user="owner")
        async with self.Session() as db:
            self.assertEqual((await db.get(Star, self.wid)).kind, "work")
            members = (await db.execute(select(StarMember).where(StarMember.star_id == self.wid))).scalars().all()
            people = (await db.execute(select(StarPerson).where(StarPerson.star_id == self.wid))).scalars().all()
            texts = (await db.execute(select(StarMessage).where(StarMessage.star_id == self.wid, StarMessage.person_id.is_not(None)))).scalars().all()
        self.assertEqual((len(members), people, texts), (3, [], []))


# Родительские тесты уже идут в test_guide.
for _name in [n for n in dir(GuideTest) if n.startswith("test_")]:
    setattr(ConvertTest, _name, None)
del GuideTest
