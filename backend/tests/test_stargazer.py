import asyncio
import json
import unittest
import uuid
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from zoneinfo import ZoneInfo
from unittest import mock

import httpx
from fastapi import Depends, FastAPI, HTTPException, Response
from sqlalchemy import select

from app.api import admin, stars
from app.core import stargazer, stargazer_plan, stargazer_providers
from app.core.config import settings
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.server_settings import ServerSettings
from app.models.meeting_recap import MeetingRecap, RoomMeetingRecap
from app.models.recording import RecordingParticipant, RoomRecording
from app.models.room_visit import RoomVisit
from app.models.star import Star, StarMember, StarMessage
from app.models.star_task import StarTask, StarTaskTime
from app.models.transcription import RecordingTranscript
from app.models.user import User
from app.schemas.star import UpdateChannel, UpdateMemberRole
from tests.stars_base import StarsTestBase


class StargazerTest(StarsTestBase):
    async def test_pilot_never_sends_hidden_rooms_or_other_stars_to_model(self):
        pilot = await self.star_with_roles("work")
        other = await self.make_star("work", name="Другая Звезда")
        public = next(c for c in pilot.channels if c.kind == "satellite")
        room = next(c for c in pilot.channels if c.room_kind == "meeting")
        await self.call(stars.update_channel, pilot.id, room.id, UpdateChannel(access="invite"), user="owner")
        foreign = next(c for c in other.channels if c.kind == "satellite")
        async with self.Session() as db:
            db.add_all([
                StarMessage(star_id=pilot.id, channel_id=public.id, text="Маяк обсуждали во вторник"),
                StarMessage(star_id=pilot.id, channel_id=room.id, text="Маяк: секрет закрытой комнаты"),
                StarMessage(star_id=other.id, channel_id=foreign.id, text="Маяк: секрет другой звезды"),
            ])
            await db.commit()
        complete = mock.AsyncMock(return_value="Во вторник [1]")
        request = stars.StargazerQuestion(question="Что обсуждали про маяк?")
        with TemporaryDirectory() as media, mock.patch.multiple(
            settings, MEDIA_ROOT=media, MEDIA_MARKER="", STARGAZER_STAR_ID=pilot.id,
            STARGAZER_PROVIDER="cloudflare",
        ), mock.patch.object(stargazer, "complete", complete):
            await self.expect_error(404, stars.ask_stargazer, pilot.id, request, user="carol", response=Response())
            await self.expect_error(404, stars.ask_stargazer, other.id, request, user="owner", response=Response())
            response = Response()
            answer = await self.call(stars.ask_stargazer, pilot.id, request, user="alice", response=response)
            self.assertEqual(response.headers["Cache-Control"], "no-store")
            self.assertEqual(answer["answer"], "Во вторник [1]")
            self.assertEqual([source["channel_id"] for source in answer["sources"]], [public.id])
            self.assertEqual([part["text"] for part in complete.call_args.args[1]], ["Маяк обсуждали во вторник"])
            self.assertEqual(list((Path(media) / ".stargazer").iterdir()), [])

    def test_keywords_and_recap_actions(self):
        self.assertEqual(stargazer.keywords('Что "Маяк" или Маяк: сроки?'), '"маяк"* OR "сроки"*')
        recap = RoomMeetingRecap(title="Итоги", decisions="Принято", actions=[{"title": "Подготовить отчёт"}])
        self.assertEqual(stargazer.recap_text(recap), "Итоги\nПринято\nПодготовить отчёт")

    async def test_brovibe_only_sends_to_the_brovibe_chat_endpoint(self):
        requests = []

        def capture(request):
            requests.append(request)
            return httpx.Response(200, json={"choices": [{"message": {"content": "Готово [1]"}}]})

        client = httpx.AsyncClient(transport=httpx.MockTransport(capture))
        with mock.patch.multiple(settings, STARGAZER_PROVIDER="brovibe", STARGAZER_BROVIBE_MODEL="pilot-model"), \
                mock.patch.object(stargazer_providers, "brovibe_key", return_value="test-key"), \
                mock.patch.object(stargazer_providers.httpx, "AsyncClient", return_value=client):
            self.assertEqual(await stargazer.complete("Что решили?", [{"text": "Решили начать"}]), "Готово [1]")
        self.assertEqual(len(requests), 1)
        request = requests[0]
        self.assertEqual(str(request.url), "https://app.brovibe.ru/v1/chat/completions")
        self.assertEqual(request.headers["authorization"], "Bearer test-key")
        body = json.loads(request.content)
        self.assertEqual(body["model"], "pilot-model")
        self.assertNotIn("store", body)
        self.assertIn("Решили начать", body["messages"][1]["content"])

    async def test_without_backup_a_failure_is_retried_once(self):
        stored = {"primary": "brovibe", "backup": None}
        failed = stargazer_providers.TemporaryProviderError(502, "сбой")
        silent = stargazer_providers.TemporaryProviderError(502, "нет ответа")
        silent.no_answer = True
        limit = stargazer_providers.TemporaryProviderError(429, "лимит")
        with mock.patch.object(stargazer_providers, "RETRY_DELAY", 0):
            for answers, calls in (([failed, "ответ"], 2), ([failed, failed], 2), ([silent], 1), ([limit], 1)):
                provider = mock.AsyncMock(side_effect=answers)
                with mock.patch.object(stargazer_providers, "complete", provider):
                    if answers[-1] == "ответ":
                        self.assertEqual(await stargazer_providers.routed_completion(stored, []), "ответ")
                    else:
                        with self.assertRaises(stargazer_providers.TemporaryProviderError):
                            await stargazer_providers.routed_completion(stored, [])
                self.assertEqual(provider.await_count, calls)

    async def test_provider_failure_names_the_code_and_logs_the_reason(self):
        client = httpx.AsyncClient(transport=httpx.MockTransport(
            lambda _: httpx.Response(503, text="no channel for test-key")))
        with mock.patch.multiple(settings, STARGAZER_PROVIDER="brovibe", STARGAZER_BROVIBE_MODEL="pilot-model"), \
                mock.patch.object(stargazer_providers, "brovibe_key", return_value="test-key"), \
                mock.patch.object(stargazer_providers.httpx, "AsyncClient", return_value=client), \
                self.assertLogs(stargazer_providers.log, "WARNING") as logs, \
                self.assertRaises(stargazer_providers.TemporaryProviderError) as failure:
            await stargazer_providers.complete("brovibe", None, [{"role": "user", "content": "Проверка"}])
        self.assertIn("BroVibe, код 503", failure.exception.detail)
        self.assertIn("no channel for ***", logs.output[0])
        self.assertNotIn("test-key", logs.output[0])

    async def test_empty_answer_names_the_finish_reason(self):
        client = httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(200, json={
            "choices": [{"finish_reason": "length", "message": {"content": ""}}], "usage": {"completion_tokens": 4000}})))
        with mock.patch.multiple(settings, STARGAZER_PROVIDER="brovibe", STARGAZER_BROVIBE_MODEL="pilot-model"), \
                mock.patch.object(stargazer_providers, "brovibe_key", return_value="test-key"), \
                mock.patch.object(stargazer_providers.httpx, "AsyncClient", return_value=client), \
                self.assertLogs(stargazer_providers.log, "WARNING") as logs, \
                self.assertRaises(stargazer_providers.TemporaryProviderError) as failure:
            await stargazer_providers.complete("brovibe", None, [{"role": "user", "content": "Проверка"}])
        self.assertIn("код 200, length", failure.exception.detail)
        self.assertIn("finish_reason=length", logs.output[0])

    async def test_admin_settings_encrypt_keys_and_preserve_unedited_key(self):
        body = admin.StargazerSettingsIn(revision=0, primary="brovibe", backup="openai", providers={
            "brovibe": {"model": "pilot", "api_key": "test-key-one"},
            "openai": {"model": "reserve", "api_key": "test-key-two"},
        })
        async with self.Session() as db:
            result = await admin.update_stargazer_settings(body, self.users["owner"], db)
            self.assertNotIn("test-key", result.model_dump_json())
            self.assertEqual((result.primary, result.backup), ("brovibe", "openai"))
            stored = await db.scalar(select(ServerSettings.stargazer))
            self.assertNotIn("test-key", json.dumps(stored))
            with self.assertRaises(HTTPException) as stale:
                await admin.update_stargazer_settings(body, self.users["owner"], db)
            self.assertEqual(stale.exception.status_code, 409)
            await db.rollback()
            await admin.update_stargazer_settings(admin.StargazerSettingsIn(
                revision=result.revision, primary="brovibe", backup=None,
                providers={"brovibe": {"model": "pilot-v2"}},
            ), self.users["owner"], db)
            stored = await db.scalar(select(ServerSettings.stargazer))
            self.assertEqual(stargazer_providers.credentials("brovibe", stored), ("pilot-v2", "test-key-one"))

    async def test_backup_runs_for_temporary_failures_only(self):
        stored = {"primary": "brovibe", "backup": "openai"}
        messages = [{"role": "user", "content": "Проверка"}]
        temporary = stargazer_providers.TemporaryProviderError(429, "лимит")
        for error, expected in [(temporary, ["brovibe", "openai"]), (HTTPException(502), ["brovibe"])]:
            provider = mock.AsyncMock(side_effect=[error, "резерв"])
            with mock.patch.object(stargazer_providers, "complete", provider):
                if error is temporary:
                    self.assertEqual(await stargazer_providers.routed_completion(stored, messages), "резерв")
                else:
                    with self.assertRaises(HTTPException):
                        await stargazer_providers.routed_completion(stored, messages)
            self.assertEqual([call.args[0] for call in provider.call_args_list], expected)



TODAY = date(2026, 12, 14)  # понедельник
ROOMS = ["Переговорная 1", "Переговорная 2", "Кухня"]


class StargazerPlanTest(unittest.TestCase):
    def tool(self, question):
        plan = stargazer_plan.rules_plan(question, TODAY, ROOMS)
        return [(s.tool, s.since, s.until, s.room, s.title) for s in plan.steps]

    def test_rules_cover_typical_questions(self):
        yesterday = date(2026, 12, 13)
        self.assertEqual(self.tool("Кто вчера посещал «Переговорную 1»?"),
                         [("room_visits", yesterday, yesterday, "Переговорная 1", None)])
        self.assertEqual(self.tool("Кто вчера был в переговорной 2"),
                         [("room_visits", yesterday, yesterday, "Переговорная 2", None)])
        self.assertEqual(self.tool("Какие записи встречи появились за неделю?"),
                         [("recordings", date(2026, 12, 8), TODAY, None, None)])
        self.assertEqual(self.tool('О чём была встреча "Заменить Курсор на GPT"?'),
                         [("meeting", None, None, None, "Заменить Курсор на GPT")])
        self.assertEqual(self.tool("Дай мне итоги встречи «Заменить Курсор на GPT» и состав участников"),
                         [("meeting", None, None, None, "Заменить Курсор на GPT")])
        self.assertEqual(self.tool("Сколько пользователей присоединились к Звезде за 30 дней?"),
                         [("members_joined", date(2026, 11, 15), TODAY, None, None)])
        self.assertEqual(self.tool("Дай итоги последней встречи в переговорной 1"),
                         [("meeting", None, None, "Переговорная 1", None)])
        self.assertEqual(self.tool("Что решили про маяк?")[0][0], "search")

    def test_periods(self):
        period = lambda q: stargazer_plan.period(q, TODAY)  # noqa: E731
        self.assertEqual(period("на прошлой неделе"), (date(2026, 12, 7), date(2026, 12, 13)))
        self.assertEqual(period("на этой неделе"), (TODAY, TODAY))
        self.assertEqual(period("за последние 3 дня"), (date(2026, 12, 12), TODAY))
        self.assertEqual(period("за месяц"), (date(2026, 11, 15), TODAY))
        self.assertEqual(period("12.12"), (date(2026, 12, 12), date(2026, 12, 12)))
        self.assertEqual(period("в пятницу"), (date(2026, 12, 11), date(2026, 12, 11)))
        self.assertEqual(period("что нового"), (None, None))

    def test_model_plan_is_validated(self):
        raw = """Вот план: {"steps": [
            {"tool": "room_visits", "since": "2026-12-13", "until": "2027-01-01", "room": "переговорная 1"},
            {"tool": "drop_tables"}, {"tool": "meeting", "title": ""},
            {"tool": "search", "query": "маяк", "since": "2020-01-01"}]}"""
        plan = stargazer_plan.parse_plan(raw, TODAY, ROOMS)
        self.assertEqual([(s.tool, s.since, s.until, s.room) for s in plan.steps], [
            ("room_visits", date(2026, 12, 13), TODAY, "Переговорная 1"), ("meeting", None, None, None),
            ("search", None, None, None)])
        self.assertIsNone(stargazer_plan.parse_plan("не знаю", TODAY, ROOMS))
        self.assertIsNone(stargazer_plan.parse_plan('{"steps": [{"tool": "x"}]}', TODAY, ROOMS))


class StargazerFactsTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.star = await self.star_with_roles("work")
        self.room = next(c for c in self.star.channels if c.room_kind == "meeting")
        self.tz = ZoneInfo("Europe/Moscow")
        now = datetime.now(timezone.utc)
        yesterday = datetime.combine(datetime.now(self.tz).date() - timedelta(days=1), time(10), self.tz)
        uid = lambda n: self.users[n].id  # noqa: E731
        async with self.Session() as db:
            message = StarMessage(star_id=self.star.id, channel_id=self.room.id, kind="system", text="Запись встречи")
            db.add(message)
            await db.flush()
            rec = RoomRecording(star_id=self.star.id, channel_id=self.room.id, status="finished",
                                title="Заменить Курсор на GPT", started_at=now - timedelta(days=2),
                                ended_at=now - timedelta(days=2) + timedelta(minutes=50), message_id=message.id,
                                started_by=uid("alice"))
            db.add(rec)
            await db.flush()
            self.rec_id = rec.id
            db.add_all([
                RecordingParticipant(recording_id=rec.id, identity=uid("alice"), user_id=uid("alice"), name="alice"),
                RecordingParticipant(recording_id=rec.id, identity=uid("bob"), user_id=uid("bob"), name="bob"),
                MeetingRecap(recording_id=rec.id, title="Переход на GPT", decisions="Переходим с понедельника",
                             actions=[{"id": "1", "title": "Купить подписки", "assignee_id": uid("bob")}]),
                RecordingTranscript(recording_id=rec.id, status="ready", text="[00:00]\nОбсудили переход на GPT"),
                RoomVisit(star_id=self.star.id, channel_id=self.room.id, channel_name=self.room.name,
                          identity=uid("alice"), user_id=uid("alice"), joined_at=yesterday,
                          left_at=yesterday + timedelta(minutes=30)),
                RoomVisit(star_id=self.star.id, channel_id=self.room.id, channel_name=self.room.name,
                          identity=uid("alice"), user_id=uid("alice"), joined_at=yesterday + timedelta(hours=2),
                          left_at=yesterday + timedelta(hours=2, minutes=15)),
                RoomVisit(star_id=self.star.id, channel_id=self.room.id, channel_name=self.room.name,
                          identity="guest-1", guest_name="Пётр (гость)", joined_at=yesterday,
                          left_at=yesterday + timedelta(minutes=5)),
                RoomVisit(star_id=self.star.id, channel_id=self.room.id, channel_name=self.room.name,
                          identity=uid("bob"), user_id=uid("bob"), joined_at=now - timedelta(days=5),
                          left_at=now - timedelta(days=5) + timedelta(minutes=5)),
            ])
            member = await db.get(StarMember, (self.star.id, uid("carol")))
            self.assertIsNone(member)
            old = await db.get(StarMember, (self.star.id, uid("bob")))
            old.joined_at = now - timedelta(days=60)
            await db.commit()

    async def ask(self, user, question, plan_json):
        answers = mock.AsyncMock(side_effect=[plan_json, "Ответ модели"])
        with TemporaryDirectory() as media, mock.patch.multiple(
            settings, MEDIA_ROOT=media, MEDIA_MARKER="", STARGAZER_STAR_ID=self.star.id,
            STARGAZER_PROVIDER="cloudflare",
        ), mock.patch.object(stargazer_providers, "routed_completion", answers):
            body = stars.StargazerQuestion(question=question, tz="Europe/Moscow")
            result = await self.call(stars.ask_stargazer, self.star.id, body, user=user, response=Response())
        return result, json.loads(answers.call_args_list[-1].args[1][1]["content"])

    async def test_visits_only_for_admins(self):
        day = (datetime.now(self.tz).date() - timedelta(days=1)).isoformat()
        plan = json.dumps({"steps": [{"tool": "room_visits", "since": day, "until": day, "room": "Переговорная"}]})
        result, sent = await self.ask("admin", "Кто вчера посещал Переговорную?", plan)
        self.assertEqual(result["answer"], "Ответ модели")
        card = result["cards"][0]
        self.assertEqual(card["type"], "visits")
        self.assertEqual([(p["name"], p["visits"], p["minutes"]) for p in card["people"]],
                         [("alice", 2, 45), ("Пётр (гость)", 1, 5)])
        self.assertEqual(sent["data"][0]["people_count"], 2)
        self.assertEqual(sent["timezone"], "Europe/Moscow")

        result, sent = await self.ask("alice", "Кто вчера посещал Переговорную?", plan)
        self.assertEqual(result["cards"][0]["type"], "notice")
        self.assertEqual(list(sent["data"][0]), ["tool", "denied"])

    async def test_meeting_recap_participants_and_transcript(self):
        plan = json.dumps({"steps": [{"tool": "meeting", "title": "заменить курсор на gpt"}]})
        result, sent = await self.ask("alice", "Итоги встречи «Заменить Курсор на GPT» и участники", plan)
        card = result["cards"][0]
        self.assertEqual((card["type"], card["title"], card["minutes"]), ("meeting", "Заменить Курсор на GPT", 50))
        self.assertEqual(card["participants"], ["alice", "bob"])
        self.assertEqual(card["recap"]["actions"][0], {"title": "Купить подписки", "assignee": "bob", "due_on": None})
        self.assertIn("Обсудили переход", sent["data"][0]["transcript"])
        result, sent = await self.ask("alice", "Итоги последней встречи", json.dumps({"steps": [{"tool": "meeting"}]}))
        self.assertEqual((result["cards"][0]["title"], sent["data"][0]["matched"]),
                         ("Заменить Курсор на GPT", "последняя встреча"))

    async def test_recordings_and_members_with_rule_fallback(self):
        result, _ = await self.ask("alice", "Какие записи встречи появились за неделю?", "не JSON")
        card = result["cards"][0]
        self.assertEqual((card["type"], [i["title"] for i in card["items"]]), ("recordings", ["Заменить Курсор на GPT"]))
        self.assertTrue(card["items"][0]["recap"] and card["items"][0]["transcript"])
        result, sent = await self.ask("alice", "Сколько пользователей присоединились к Звезде за 30 дней?", "")
        card = result["cards"][0]
        # owner, admin, mod, alice — недавно; bob вступил 60 дней назад.
        self.assertEqual((card["type"], card["count"], card["total"]), ("members", 4, 5))
        self.assertEqual(sent["data"][0]["joined_count"], 4)

    async def test_time_logged_on_tasks(self):
        now = datetime.now(timezone.utc)
        other = await self.make_star("work", name="Чужая Звезда")
        async with self.Session() as db:
            logs = [(self.star.id, "Отчёт", "alice", 90, 0), (self.star.id, "Отчёт", "bob", 30, 40),
                    (self.star.id, "Макет", "alice", 15, 0), (other.id, "Секрет", "owner", 600, 0)]
            tasks = {}
            for star_id, title, user, minutes, days in logs:
                if title not in tasks:
                    tasks[title] = StarTask(id=str(uuid.uuid4()), star_id=star_id, title=title, status="open",
                                            estimate_hours=8 if title == "Отчёт" else None)
                    db.add(tasks[title])
                    await db.flush()
                db.add(StarTaskTime(id=str(uuid.uuid4()), task_id=tasks[title].id, user_id=self.users[user].id,
                                    minutes=minutes, comment="Работа", created_at=now - timedelta(days=days)))
            await db.commit()
        # Модель не составила план — вопрос разбирают правила.
        result, sent = await self.ask("bob", "Сколько времени списано на задачи Звезды?", "")
        card = result["cards"][0]
        self.assertEqual((card["type"], card["minutes"], card["count"]), ("task_time", 135, 2))
        self.assertEqual([(i["title"], i["minutes"], i["estimate_hours"]) for i in card["items"]],
                         [("Отчёт", 120, 8), ("Макет", 15, None)])
        self.assertEqual([(p["name"], p["minutes"]) for p in card["people"]], [("alice", 105), ("bob", 30)])
        self.assertNotIn("Секрет", json.dumps(sent, ensure_ascii=False))
        for question, minutes in (("Сколько я списал?", 30), ("Сколько времени списано за неделю?", 105),
                                  ("Сколько времени списано на «Отчёт»?", 120)):
            result, _ = await self.ask("bob", question, "")
            self.assertEqual(result["cards"][0]["minutes"], minutes, question)
        plan = json.dumps({"steps": [{"tool": "task_time", "person": "alice", "title": "макет"}]})
        result, _ = await self.ask("bob", "Сколько alice делала макет?", plan)
        self.assertEqual(result["cards"][0]["minutes"], 15)

    async def test_logged_time_is_spelled_out_when_the_model_fails(self):
        """Приложения 4.2.1 не знают карточку task_time: без пересказа цифры должны быть в тексте."""
        async def ask():
            failed = mock.AsyncMock(side_effect=stargazer_providers.TemporaryProviderError(502, "сбой (BroVibe, код 504)"))
            with mock.patch.multiple(settings, STARGAZER_STAR_ID=self.star.id, STARGAZER_PROVIDER="cloudflare"), \
                    mock.patch.object(stargazer_providers, "routed_completion", failed):
                body = stars.StargazerQuestion(question="Сколько времени списано на задачи Звезды?")
                return (await self.call(stars.ask_stargazer, self.star.id, body, user="bob", response=Response()))["answer"]

        self.assertIn("Время на задачи не списывали.", await ask())
        async with self.Session() as db:
            task = StarTask(id=str(uuid.uuid4()), star_id=self.star.id, title="Отчёт", status="open")
            db.add(task)
            await db.flush()
            db.add(StarTaskTime(id=str(uuid.uuid4()), task_id=task.id, user_id=self.users["alice"].id,
                                minutes=135, comment="Работа"))
            await db.commit()
        answer = await ask()
        for part in ("BroVibe, код 504", "Всего списано 2 ч 15 мин.", "- Отчёт: 2 ч 15 мин", "Списывали: alice (2 ч 15 мин)."):
            self.assertIn(part, answer)

    async def test_open_to_every_member_but_not_visitors(self):
        async with self.Session() as db:
            star = await db.get(Star, self.star.id)
            members = {m.user_id: m for m in await db.scalars(select(StarMember).where(StarMember.star_id == star.id))}
        with mock.patch.multiple(settings, STARGAZER_STAR_ID=star.id, STARGAZER_PROVIDER="cloudflare"):
            self.assertEqual(len(members), 5)
            for member in members.values():
                self.assertTrue(stargazer.enabled(star, member), member.role)
            self.assertFalse(stargazer.enabled(star, StarMember(star_id=star.id, user_id="x", role="visitor")))
            for name in ("owner", "bob"):
                detail = await self.call(stars.get_star, star.id, user=name)
                self.assertTrue(detail.stargazer_enabled)
        with mock.patch.multiple(settings, STARGAZER_STAR_ID="", STARGAZER_PROVIDER="cloudflare"):
            self.assertFalse(stargazer.enabled(star, members[self.users["owner"].id]))

    async def close_meeting(self, hidden=True):
        async with self.Session() as db:
            (await db.get(RoomRecording, self.rec_id)).hidden = hidden
            await db.commit()

    async def test_closed_meeting_never_reaches_outsiders(self):
        """Закрытая встреча: alice и bob — участники, mod и admin Звезды — нет, владелец видит всё."""
        await self.close_meeting()
        async with self.Session() as db:
            db.add(RoomMeetingRecap(room_id=self.room.id, id=str(uuid.uuid4()), title="Бюджет GPT", hidden=True,
                                    decisions="Секретный бюджет GPT", actions=[], created_by=self.users["alice"].id))
            await db.commit()
        plan = json.dumps({"steps": [
            {"tool": "meeting", "title": "заменить курсор на gpt"}, {"tool": "meeting"},
            {"tool": "recordings"}, {"tool": "search", "query": "GPT подписки бюджет"}]})
        for name in ("mod", "admin"):
            result, sent = await self.ask(name, "Что решили?", plan)
            seen = json.dumps([result["cards"], result["sources"], sent["data"], sent["sources"]], ensure_ascii=False)
            for secret in ("Переход на GPT", "Переходим", "Купить подписки", "Обсудили", "Секретный", "Бюджет",
                           "Заменить Курсор", "alice", self.rec_id):
                self.assertNotIn(secret, seen, name)
        for name in ("bob", "owner"):
            result, sent = await self.ask(name, "Что решили?", plan)
            self.assertIn("Переходим", json.dumps(sent, ensure_ascii=False))
        # Итоги без записи видят автор и владелец; bob — участник записи, но не этой встречи.
        self.assertIn("Секретный", json.dumps(sent, ensure_ascii=False))
        _, sent = await self.ask("bob", "Что решили?", plan)
        self.assertNotIn("Секретный", json.dumps(sent, ensure_ascii=False))

    async def test_one_question_per_person_and_others_wait(self):
        release, started = asyncio.Event(), asyncio.Event()
        plan = json.dumps({"steps": [{"tool": "recordings"}]})

        async def slow(_stored, _messages, max_tokens=0, _timeout=0):
            started.set()
            await release.wait()
            return plan if max_tokens == stargazer_providers.PLAN_TOKENS else "Ответ"

        body = stars.StargazerQuestion(question="Какие записи встреч были?")
        with mock.patch.multiple(settings, STARGAZER_STAR_ID=self.star.id, STARGAZER_PROVIDER="cloudflare"), \
                mock.patch.object(stargazer, "_slots", asyncio.Semaphore(1)), \
                mock.patch.object(stargazer_providers, "routed_completion", slow):
            ask = lambda user: self.call(stars.ask_stargazer, self.star.id, body, user=user, response=Response())  # noqa: E731
            first = asyncio.create_task(ask("alice"))
            await started.wait()
            await self.expect_error(429, stars.ask_stargazer, self.star.id, body, user="alice", response=Response())
            second = asyncio.create_task(ask("bob"))
            await asyncio.sleep(0.05)
            self.assertFalse(second.done())
            release.set()
            self.assertEqual([r["answer"] for r in await asyncio.gather(first, second)], ["Ответ", "Ответ"])
        self.assertEqual(stargazer._asking, set())

    async def test_model_failure_still_returns_cards(self):
        answers = mock.AsyncMock(side_effect=[stargazer_providers.TemporaryProviderError(502, "нет"),
                                              stargazer_providers.TemporaryProviderError(502, "нет")])
        with TemporaryDirectory() as media, mock.patch.multiple(
            settings, MEDIA_ROOT=media, MEDIA_MARKER="", STARGAZER_STAR_ID=self.star.id,
            STARGAZER_PROVIDER="cloudflare",
        ), mock.patch.object(stargazer_providers, "routed_completion", answers):
            body = stars.StargazerQuestion(question="Какие записи встреч были за неделю?")
            result = await self.call(stars.ask_stargazer, self.star.id, body, user="alice", response=Response())
        self.assertTrue(result["answer"].startswith("Не удалось получить пересказ от модели: нет."))
        self.assertEqual(result["cards"][0]["type"], "recordings")


class StargazerHistoryTest(StargazerFactsTest):
    async def test_history_lives_on_server_per_account(self):
        plan = json.dumps({"steps": [{"tool": "recordings"}]})
        first, _ = await self.ask("alice", "Какие записи встреч были?", plan)
        self.assertTrue(first["id"])
        planner = mock.AsyncMock(side_effect=[plan, "Второй ответ"])
        with TemporaryDirectory() as media, mock.patch.multiple(
            settings, MEDIA_ROOT=media, MEDIA_MARKER="", STARGAZER_STAR_ID=self.star.id,
            STARGAZER_PROVIDER="cloudflare",
        ), mock.patch.object(stargazer_providers, "routed_completion", planner):
            body = stars.StargazerQuestion(question="А за вчера?", history=[{"question": "подделка", "answer": "x"}])
            await self.call(stars.ask_stargazer, self.star.id, body, user="alice", response=Response())
            # Уточнение видит прошлый вопрос из базы, а не то, что прислал клиент.
            sent = json.loads(planner.call_args_list[0].args[1][1]["content"])
            self.assertEqual([turn["question"] for turn in sent["history"]], ["Какие записи встреч были?"])
            history = await self.call(stars.stargazer_history, self.star.id, user="alice", response=Response())
            self.assertEqual([(h["question"], h["result"]["answer"]) for h in history],
                             [("Какие записи встреч были?", "Ответ модели"), ("А за вчера?", "Второй ответ")])
            self.assertEqual(history[0]["result"]["cards"][0]["type"], "recordings")
            self.assertEqual(await self.call(stars.stargazer_history, self.star.id, user="admin", response=Response()), [])
            # Участник той же Звезды видит только свою (пустую) историю, посторонний — ничего.
            self.assertEqual(await self.call(stars.stargazer_history, self.star.id, user="bob", response=Response()), [])
            await self.expect_error(404, stars.stargazer_history, self.star.id, user="carol", response=Response())
            self.assertIn((self.users["alice"].id, {"type": "stargazer_history", "star_id": self.star.id,
                                                    "id": history[-1]["id"]}), self.events)

            await self.call(stars.clear_stargazer_history, self.star.id, user="alice", response=Response())
            self.assertEqual(await self.call(stars.stargazer_history, self.star.id, user="alice", response=Response()), [])

    async def test_regenerate_rewrites_the_answer_in_place(self):
        plan = json.dumps({"steps": [{"tool": "recordings"}]})
        first, _ = await self.ask("alice", "Какие записи встреч были?", plan)
        second, _ = await self.ask("alice", "А участники?", plan)
        answers = mock.AsyncMock(side_effect=[plan, "Подробный ответ", plan, "Ещё раз"])
        with TemporaryDirectory() as media, mock.patch.multiple(
            settings, MEDIA_ROOT=media, MEDIA_MARKER="", STARGAZER_STAR_ID=self.star.id,
            STARGAZER_PROVIDER="cloudflare",
        ), mock.patch.object(stargazer_providers, "routed_completion", answers):
            result = await self.call(stars.regenerate_stargazer, self.star.id, first["id"],
                                     stars.StargazerRegenerate(mode="details"), user="alice", response=Response())
            self.assertEqual((result["id"], result["answer"]), (first["id"], "Подробный ответ"))
            # Модель видит свой прежний ответ и просьбу переписать его подробнее.
            messages = answers.call_args_list[1].args[1]
            self.assertEqual(messages[-2], {"role": "assistant", "content": "Ответ модели"})
            self.assertIn("подробнее", messages[-1]["content"])
            # Для первого вопроса более ранних нет — второй в контекст не попадает.
            planned = json.loads(answers.call_args_list[0].args[1][1]["content"])
            self.assertEqual(planned["history"], [])

            await self.call(stars.regenerate_stargazer, self.star.id, second["id"],
                            stars.StargazerRegenerate(), user="alice", response=Response())
            self.assertEqual(len(answers.call_args_list[3].args[1]), 2)
            history = await self.call(stars.stargazer_history, self.star.id, user="alice", response=Response())
            self.assertEqual([(h["id"], h["result"]["answer"]) for h in history],
                             [(first["id"], "Подробный ответ"), (second["id"], "Ещё раз")])
            await self.expect_error(404, stars.regenerate_stargazer, self.star.id, first["id"],
                                    stars.StargazerRegenerate(), user="admin", response=Response())

    async def test_saved_answers_follow_current_access(self):
        meeting = json.dumps({"steps": [{"tool": "meeting", "title": "заменить курсор на gpt"}]})
        first, _ = await self.ask("mod", "Итоги встречи про GPT", meeting)
        day = (datetime.now(self.tz).date() - timedelta(days=1)).isoformat()
        visits = json.dumps({"steps": [{"tool": "room_visits", "since": day, "until": day}]})
        await self.ask("admin", "Кто вчера был в комнатах?", visits)

        async def history(user):
            with mock.patch.multiple(settings, STARGAZER_STAR_ID=self.star.id, STARGAZER_PROVIDER="cloudflare"):
                return [h["result"] for h in await self.call(
                    stars.stargazer_history, self.star.id, user=user, response=Response())]

        closed = {"answer": stargazer.CLOSED_ANSWER, "sources": [], "cards": []}
        self.assertEqual((await history("mod"))[0]["cards"][0]["type"], "meeting")
        # Встречу закрыли уже после ответа: модератор в ней не участвовал.
        await self.close_meeting()
        self.assertEqual(await history("mod"), [closed])
        # Ни в уточнения, ни на переписывание старый ответ модели не уходит.
        answers = mock.AsyncMock(side_effect=[meeting, "Не нашёл", meeting, "Не нашёл"])
        with mock.patch.multiple(settings, STARGAZER_STAR_ID=self.star.id, STARGAZER_PROVIDER="cloudflare"), \
                mock.patch.object(stargazer_providers, "routed_completion", answers):
            await self.call(stars.ask_stargazer, self.star.id, stars.StargazerQuestion(question="А подробнее?"),
                            user="mod", response=Response())
            self.assertEqual(json.loads(answers.call_args_list[0].args[1][1]["content"])["history"], [])
            await self.call(stars.regenerate_stargazer, self.star.id, first["id"],
                            stars.StargazerRegenerate(mode="details"), user="mod", response=Response())
            self.assertEqual(len(answers.call_args_list[3].args[1]), 2)
        # Открыли снова — у участников ничего и не пропадало, у остальных ответы возвращаются.
        await self.close_meeting(False)
        self.assertNotIn(closed, await history("mod"))
        # Посещения — только пока человек админ.
        self.assertEqual((await history("admin"))[0]["cards"][0]["type"], "visits")
        await self.call(stars.update_member_role, self.star.id, self.users["admin"].id,
                        UpdateMemberRole(role="member"), user="owner")
        self.assertEqual(await history("admin"), [closed])

    async def test_real_requests_share_the_session_with_the_user(self):
        """По HTTP человек загружен в ту же сессию, что и ответ: откаты в ask не должны ронять запрос (500)."""
        async def session():
            async with self.Session() as db:
                yield db

        async def alice(db=Depends(get_db)):
            return await db.get(User, self.users["alice"].id)

        app = FastAPI()
        app.include_router(stars.router)
        app.dependency_overrides = {get_db: session, get_current_user: alice}
        plan = json.dumps({"steps": [{"tool": "meeting"}]})
        answers = mock.AsyncMock(side_effect=[plan, "Были alice и bob", plan, "Подробнее"])
        url = f"{stars.router.prefix}/{self.star.id}/stargazer"
        with TemporaryDirectory() as media, mock.patch.multiple(
            settings, MEDIA_ROOT=media, MEDIA_MARKER="", STARGAZER_STAR_ID=self.star.id,
            STARGAZER_PROVIDER="cloudflare",
        ), mock.patch.object(stargazer_providers, "routed_completion", answers):
            transport = httpx.ASGITransport(app=app, raise_app_exceptions=True)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                asked = await client.post(url, json={
                    "question": "Кто был на последней встрече и о чём договорились?", "tz": "Europe/Moscow"})
                self.assertEqual((asked.status_code, asked.json()["answer"]), (200, "Были alice и bob"))
                self.assertEqual(asked.json()["cards"][0]["participants"], ["alice", "bob"])
                again = await client.post(f"{url}/{asked.json()['id']}/regenerate", json={"mode": "details"})
                self.assertEqual((again.status_code, again.json()["answer"]), (200, "Подробнее"))

    async def test_history_is_capped_and_dropped_on_leave(self):
        async with self.Session() as db:
            for index in range(stargazer.MAX_HISTORY + 3):
                await stargazer.remember(db, self.star.id, self.users["alice"].id, f"вопрос {index}", {"answer": "ок"})
            items = await stargazer.history(db, self.star.id, self.users["alice"].id)
        self.assertEqual(len(items), stargazer.MAX_HISTORY)
        self.assertEqual(items[-1].question, f"вопрос {stargazer.MAX_HISTORY + 2}")
        await self.call(stars.leave_star, self.star.id, user="alice")
        async with self.Session() as db:
            self.assertEqual(await stargazer.history(db, self.star.id, self.users["alice"].id), [])
