import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock

import httpx
from fastapi import HTTPException, Response
from sqlalchemy import select

from app.api import admin, stars
from app.core import stargazer, stargazer_providers
from app.core.config import settings
from app.models.server_settings import ServerSettings
from app.models.meeting_recap import RoomMeetingRecap
from app.models.star import StarMessage
from app.schemas.star import UpdateChannel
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
            STARGAZER_USER_IDS=self.users["alice"].id, STARGAZER_PROVIDER="cloudflare",
        ), mock.patch.object(stargazer, "complete", complete):
            await self.expect_error(404, stars.ask_stargazer, pilot.id, request, user="bob", response=Response())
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
