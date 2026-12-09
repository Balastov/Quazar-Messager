"""Повестка встречи в брони: кто правит целиком, кто отмечает пункты, версии, серия.

Тестам с брони нужна PostgreSQL (TEST_DATABASE_URL); разбор чек-листа — без базы.
"""

import json
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from app.api import star_work as work
from app.core import agenda, voice
from tests.stars_base import StarsTestBase
from tests.test_booking_series import next_weekday


class ToggleTest(unittest.TestCase):
    def test_marks_the_line_and_finds_it_after_a_shift(self):
        text = "Итоги\n- [ ] Бюджет\n1. [x] Найм\n> - [ ] В цитате"
        self.assertEqual(agenda.toggle(text, 1, "Бюджет", True), "Итоги\n- [x] Бюджет\n1. [x] Найм\n> - [ ] В цитате")
        self.assertEqual(agenda.toggle(text, 2, "Найм", False), "Итоги\n- [ ] Бюджет\n1. [ ] Найм\n> - [ ] В цитате")
        self.assertEqual(agenda.toggle(text, 3, "В цитате", True).split("\n")[3], "> - [x] В цитате")
        # Повестку поправили — строка сдвинулась, ищем по тексту.
        self.assertEqual(agenda.toggle(text, 0, "Бюджет", True).split("\n")[1], "- [x] Бюджет")
        # Пункта нет или он не один — не угадываем.
        self.assertIsNone(agenda.toggle(text, 1, "Отпуск", True))
        self.assertIsNone(agenda.toggle("- [ ] А\n- [ ] А", 5, "А", True))
        # Обычный пункт списка — не чек-лист.
        self.assertIsNone(agenda.toggle("- Бюджет", 0, "Бюджет", True))

    def test_clean(self):
        self.assertEqual(agenda.clean("\r\n\nПервое\r\nВторое\n\n"), "Первое\nВторое")


class AgendaTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()

        async def push(*_args):
            return 1

        patcher = mock.patch.object(work, "send_push_to_user", push)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.star = await self.star_with_roles(kind="work")
        await self.join(self.star.id, "carol")
        self.room = next(c for c in self.star.channels if c.kind == "planet" and c.room_kind != "lobby")

    def uid(self, name: str) -> str:
        return self.users[name].id

    async def book(self, start: datetime, text: str = "", user: str = "alice", **kwargs) -> work.BookingOut:
        return await self.call(
            work.create_booking, self.star.id, self.room.id,
            work.BookingBody(title="Планёрка", starts_at=start, ends_at=start + timedelta(hours=1), agenda=text, **kwargs),
            user=user,
        )

    async def save(self, booking, text: str, base: int, user: str):
        return await self.call(work.save_agenda, self.star.id, booking.id,
                               work.AgendaBody(text=text, base_version=base), user=user)

    async def check(self, booking, line: int, item: str, checked: bool, user: str):
        return await self.call(work.check_agenda_item, self.star.id, booking.id,
                               work.AgendaCheck(line=line, item=item, checked=checked), user=user)

    async def test_author_and_staff_edit_with_versions(self):
        booking = await self.book(next_weekday(2), "\r\nЦели\r\n- [ ] Бюджет\n")
        self.assertEqual((booking.agenda, booking.agenda_version), ("Цели\n- [ ] Бюджет", 0))

        out = await self.save(booking, "Цели\n- [ ] Бюджет\n- [ ] Найм", 0, "alice")
        self.assertEqual((out.agenda_version, out.agenda_updated_by), (1, self.uid("alice")))
        out = await self.save(booking, out.agenda + "\n- [ ] Отпуска", 1, "mod")
        self.assertEqual(out.agenda_version, 2)
        # Не автор и не модератор — до встречи не правит и не отмечает.
        await self.expect_error(403, work.save_agenda, self.star.id, booking.id,
                                work.AgendaBody(text="x", base_version=2), user="bob")
        await self.expect_error(403, work.check_agenda_item, self.star.id, booking.id,
                                work.AgendaCheck(line=1, item="Бюджет", checked=True), user="bob")
        # Правка от старой версии — 409 и актуальная повестка, ничего не затёрто.
        stale = await self.save(booking, "Моё", 1, "alice")
        self.assertEqual(stale.status_code, 409)
        self.assertIn("Отпуска", json.loads(stale.body)["booking"]["agenda"])
        listed = await self.call(work.list_bookings, self.star.id, user="carol", start=None, end=next_weekday(2) + timedelta(days=1))
        self.assertIn("Отпуска", next(b for b in listed if b.id == booking.id).agenda)

    async def test_during_meeting_host_edits_and_people_inside_check(self):
        now = datetime.now(timezone.utc)
        booking = await self.book(now - timedelta(minutes=5), "- [ ] Бюджет\n- [ ] Найм")
        # bob вошёл первым — главный; carol — просто в комнате; admin вне комнаты, но модератор и выше.
        voice._add(self.star.id, self.room.id, self.uid("bob"))
        voice._add(self.star.id, self.room.id, self.uid("carol"))
        self.assertEqual(voice.host(self.room.id), self.uid("bob"))

        out = await self.save(booking, "Повестка\n- [ ] Бюджет\n- [ ] Найм", 0, "bob")
        self.assertEqual(out.agenda_version, 1)
        await self.expect_error(403, work.save_agenda, self.star.id, booking.id,
                                work.AgendaBody(text="x", base_version=1), user="carol")
        # carol отмечает пункт по старому номеру строки — строки сдвинулись, пункт нашёлся по тексту.
        out = await self.check(booking, 1, "Найм", True, "carol")
        self.assertEqual(out.agenda, "Повестка\n- [ ] Бюджет\n- [x] Найм")
        out = await self.check(booking, 2, "Найм", False, "admin")
        self.assertEqual(out.agenda.split("\n")[2], "- [ ] Найм")
        await self.expect_error(409, work.check_agenda_item, self.star.id, booking.id,
                                work.AgendaCheck(line=0, item="Отпуска", checked=True), user="carol")

        # Вышла из комнаты — не отмечает; встреча давно кончилась — главный уже не правит.
        voice._remove(self.room.id, self.uid("carol"))
        await self.expect_error(403, work.check_agenda_item, self.star.id, booking.id,
                                work.AgendaCheck(line=1, item="Бюджет", checked=True), user="carol")
        with mock.patch.object(work, "_now", return_value=now + timedelta(hours=3)):
            await self.expect_error(403, work.save_agenda, self.star.id, booking.id,
                                    work.AgendaBody(text="x", base_version=out.agenda_version), user="bob")

    async def test_series_meetings_start_with_the_same_agenda_and_tick_separately(self):
        start = next_weekday(1)
        await self.call(
            work.create_booking, self.star.id, self.room.id,
            work.BookingBody(title="Планёрка", starts_at=start, ends_at=start + timedelta(hours=1), tz="Europe/Moscow",
                             repeat=work.RepeatBody(freq="weekly", weekdays=[start.weekday()]), agenda="- [ ] Статусы"),
            user="alice",
        )
        listed = await self.call(work.list_bookings, self.star.id, user="alice", start=None, end=start + timedelta(days=15))
        meetings = [b for b in listed if b.series_id]
        self.assertGreaterEqual(len(meetings), 2)
        self.assertTrue(all(b.agenda == "- [ ] Статусы" for b in meetings))
        await self.check(meetings[0], 0, "Статусы", True, "alice")
        listed = await self.call(work.list_bookings, self.star.id, user="alice", start=None, end=start + timedelta(days=15))
        by_id = {b.id: b for b in listed}
        self.assertEqual((by_id[meetings[0].id].agenda, by_id[meetings[1].id].agenda), ("- [x] Статусы", "- [ ] Статусы"))


if __name__ == "__main__":
    unittest.main()
