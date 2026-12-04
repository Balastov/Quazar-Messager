"""Черновик итогов встречи от ИИ: разбор ответа модели, очередь, права и лимиты."""
import json
import unittest
from datetime import date, datetime, timezone
from types import SimpleNamespace
from unittest import mock

import httpx
from fastapi import HTTPException

from app.api import meeting_recaps as recaps
from app.core import recap_drafts as drafts
from app.core.config import settings
from app.models.meeting_recap import RecapDraft
from app.models.recording import RoomRecording
from app.models.star import StarMessage
from app.models.transcription import RecordingTranscript, TranscriptionUsage
from tests.stars_base import StarsTestBase

DAY = date(2026, 12, 4)  # пятница


class ParseReply(unittest.TestCase):
    def test_reply_formats_of_workers_ai(self):
        self.assertEqual(drafts.reply_text({"result": {"response": "x"}}), "x")
        self.assertEqual(json.loads(drafts.reply_text({"result": {"response": {"title": "T"}}})), {"title": "T"})
        self.assertEqual(drafts.reply_text({"result": {"choices": [{"message": {"content": "y"}}]}}), "y")
        output = [{"type": "reasoning", "content": [{"type": "reasoning_text", "text": "думаю"}]},
                  {"type": "message", "content": [{"type": "output_text", "text": "z"}]}]
        self.assertEqual(drafts.reply_text({"result": {"output": output}}), "z")
        with self.assertRaises(ValueError):
            drafts.reply_text({"result": {}})

    def test_json_is_found_inside_fences_and_chatter(self):
        self.assertEqual(drafts.first_json_object('```json\n{"a": 1}\n```'), {"a": 1})
        self.assertEqual(drafts.first_json_object('Вот итоги: {"a": {"b": "}"}} — готово'), {"a": {"b": "}"}})
        with self.assertRaises(ValueError):
            drafts.first_json_object("нет json")

    def test_clean_keeps_only_what_the_editor_accepts(self):
        raw = {
            "title": "  Планёрка   по   релизу " + "х" * 200,
            "decisions": ["Выходим в пятницу", "• Тесты — обязательно", ""],
            "actions": [
                {"title": "Проверить сборку", "assignee_id": "u-bob", "due_on": "2026-12-11"},
                {"title": "Позвонить подрядчику", "assignee_id": "чужой", "due_on": "2027-12-31"},
                {"title": "", "assignee_id": "u-bob"},
                {"title": "Старый срок", "due_on": "2026-11-01"},
                "мусор",
            ] + [{"title": f"Ещё {i}"} for i in range(12)],
        }
        clean = drafts.clean(raw, {"u-bob"}, DAY, "Итоги встречи")
        self.assertEqual(len(clean["title"]), drafts.MAX_TITLE)
        self.assertTrue(clean["title"].startswith("Планёрка по релизу"))
        self.assertEqual(clean["decisions"], "• Выходим в пятницу\n• Тесты — обязательно")
        self.assertEqual(len(clean["actions"]), drafts.MAX_ACTIONS)
        first, second, third = clean["actions"][:3]
        self.assertEqual((first["assignee_id"], first["due_on"]), ("u-bob", "2026-12-11"))
        self.assertEqual((second["assignee_id"], second["due_on"]), (None, None), "чужой id и срок через год — нет")
        self.assertEqual((third["title"], third["due_on"]), ("Старый срок", None))
        self.assertEqual(len({a["id"] for a in clean["actions"]}), drafts.MAX_ACTIONS)
        self.assertEqual(drafts.clean({}, set(), DAY, "Итоги встречи"),
                         {"title": "Итоги встречи", "decisions": "", "actions": []})

    def test_long_transcripts_keep_start_and_end(self):
        text = "н" * 200_000 + "СЕРЕДИНА" + "к" * 200_000
        clipped = drafts.clip(text)
        self.assertLessEqual(len(clipped), drafts.MAX_TRANSCRIPT_CHARS + 100)
        self.assertNotIn("СЕРЕДИНА", clipped)
        self.assertIn("сокращена", clipped)


def model_reply(content: dict | str):
    text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)
    return {"success": True, "result": {"choices": [{"message": {"content": text}}]}}


class RecapDraftsTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        patcher = mock.patch.multiple(settings, CLOUDFLARE_ACCOUNT_ID="a" * 32, CLOUDFLARE_API_TOKEN="private-secret",
                                      RECAP_DRAFTS_PER_DAY=40)
        patcher.start(); self.addCleanup(patcher.stop)
        self.star = await self.star_with_roles("work")
        self.room = next(c for c in self.star.channels if c.kind == "planet")
        async with self.Session() as db:
            rec = RoomRecording(star_id=self.star.id, channel_id=self.room.id, started_by=self.users["alice"].id,
                                status="finished", started_at=datetime(2026, 12, 4, 9, 0, tzinfo=timezone.utc))
            db.add(rec); await db.flush()
            message = StarMessage(star_id=self.star.id, channel_id=self.room.id, sender_id=self.users["alice"].id,
                                  kind="recording", ref_id=rec.id, text="Запись встречи")
            db.add(message); await db.flush()
            rec.message_id = message.id
            await db.commit()
            self.rec_id = rec.id
        self.args = (self.star.id, self.rec_id)
        self.requests: list[dict] = []
        self.replies: list[dict] = []
        self.consent = SimpleNamespace(headers={"x-recap-consent": "cloudflare"})

    def transport(self):
        def handle(request: httpx.Request) -> httpx.Response:
            self.requests.append({"url": str(request.url), "auth": request.headers.get("authorization"),
                                  "body": json.loads(request.content)})
            return httpx.Response(200, json=self.replies.pop(0))
        return httpx.MockTransport(handle)

    async def transcribed(self, text="Боб: проверю сборку к среде.\nАлиса: решили выходить в пятницу."):
        async with self.Session() as db:
            db.add(RecordingTranscript(recording_id=self.rec_id, requested_by=self.users["alice"].id,
                                       status="ready", text=text, total_seconds=60, processed_seconds=60))
            await db.commit()

    async def run_queue(self):
        await drafts.process(self.Session, self.rec_id, transport=self.transport())

    async def test_ready_transcript_gives_a_checked_draft_for_editors_only(self):
        await self.transcribed()
        async with self.Session() as db:
            await drafts.enqueue(db, self.rec_id, self.users["alice"].id, "mixed")
        bob = self.users["bob"].id
        self.replies.append(model_reply({
            "title": "Релиз", "decisions": "• Выходим в пятницу",
            "actions": [{"title": "Проверить сборку", "assignee_id": bob, "due_on": "2026-12-09"}],
        }))
        await self.run_queue()

        sent = self.requests[0]
        self.assertTrue(sent["url"].endswith("/accounts/" + "a" * 32 + "/ai/run/@cf/openai/gpt-oss-120b"))
        self.assertEqual(sent["auth"], "Bearer private-secret")
        prompt = sent["body"]["messages"][1]["content"]
        self.assertIn("Дата встречи: 2026-12-04, пятница", prompt)
        self.assertIn(f"{bob} — bob / @bob", prompt)
        self.assertIn("проверю сборку к среде", prompt)
        self.assertNotIn(self.users["carol"].id, prompt, "не участник Звезды")

        view = await self.call(recaps.get_ai_draft, *self.args, user="alice")
        self.assertEqual((view.status, view.source, view.available), ("ready", "mixed", True))
        self.assertEqual(view.draft.title, "Релиз")
        self.assertEqual(view.draft.actions[0].assignee_id, bob)
        self.assertEqual(str(view.draft.actions[0].due_on), "2026-12-09")
        await self.expect_error(403, recaps.get_ai_draft, *self.args, user="bob")
        self.assertEqual((await self.call(recaps.get_ai_draft, *self.args, user="mod")).status, "ready")
        # Черновик — только подсказка: итоги не сохранены, задач нет.
        self.assertIsNone((await self.call(recaps.get_recap, *self.args, user="alice")).recap)

    async def test_speaker_draft_is_not_replaced_by_a_mixed_one_unless_asked(self):
        await self.transcribed()
        async with self.Session() as db:
            db.add(RecapDraft(recording_id=self.rec_id, status="ready", source="speakers",
                              content={"title": "По участникам", "decisions": "", "actions": []}))
            await db.commit()
            await drafts.enqueue(db, self.rec_id, self.users["alice"].id, "mixed")
            self.assertEqual((await db.get(RecapDraft, self.rec_id)).status, "ready")
        await self.expect_error(422, recaps.request_ai_draft, *self.args, SimpleNamespace(headers={}), user="alice")
        await self.expect_error(403, recaps.request_ai_draft, *self.args, self.consent, user="bob")
        view = await self.call(recaps.request_ai_draft, *self.args, self.consent, user="alice")
        self.assertEqual((view.status, view.source), ("queued", "mixed"))
        again = await self.call(recaps.request_ai_draft, *self.args, self.consent, user="alice")
        self.assertEqual(again.status, "queued", "повторный запрос не ставит второй раз")

    async def test_no_transcript_no_draft(self):
        view = await self.call(recaps.get_ai_draft, *self.args, user="alice")
        self.assertEqual((view.status, view.available, view.enabled), ("idle", False, True))
        await self.expect_error(409, recaps.request_ai_draft, *self.args, self.consent, user="alice")
        with mock.patch.object(settings, "CLOUDFLARE_API_TOKEN", ""):
            self.assertFalse((await self.call(recaps.get_ai_draft, *self.args, user="alice")).enabled)
            async with self.Session() as db:
                await drafts.enqueue(db, self.rec_id, self.users["alice"].id, "mixed")
                self.assertIsNone(await db.get(RecapDraft, self.rec_id), "без Cloudflare очередь не растёт")

    async def test_bad_format_is_retried_once_then_reported(self):
        await self.transcribed()
        async with self.Session() as db:
            await drafts.enqueue(db, self.rec_id, self.users["alice"].id, "mixed")
        self.replies += [model_reply("не json"), model_reply('{"title": "Со второй попытки"}')]
        await self.run_queue()
        self.assertEqual((await self.call(recaps.get_ai_draft, *self.args, user="alice")).draft.title, "Со второй попытки")
        self.assertIn("Верни только JSON", self.requests[1]["body"]["messages"][1]["content"])

        self.replies += [model_reply("нет"), model_reply("опять нет")]
        await self.call(recaps.request_ai_draft, *self.args, self.consent, user="alice")
        await self.run_queue()
        view = await self.call(recaps.get_ai_draft, *self.args, user="alice")
        self.assertEqual(view.status, "failed")
        self.assertIn("не по формату", view.error)
        self.assertEqual(view.draft.title, "Со второй попытки", "прежний черновик не пропадает")

    async def test_daily_limit(self):
        await self.transcribed()
        async with self.Session() as db:
            db.add(TranscriptionUsage(day=datetime.now(timezone.utc).date(), bucket="recap-drafts", seconds=0, requests=40))
            await db.commit()
            await drafts.enqueue(db, self.rec_id, self.users["alice"].id, "mixed")
        await self.run_queue()
        self.assertEqual(self.requests, [], "сверх лимита в Cloudflare не ходим")
        view = await self.call(recaps.get_ai_draft, *self.args, user="alice")
        self.assertEqual(view.status, "failed")
        self.assertIn("лимит", view.error)

    async def test_provider_errors_do_not_leak(self):
        await self.transcribed()
        async with self.Session() as db:
            await drafts.enqueue(db, self.rec_id, self.users["alice"].id, "mixed")

        def fail(request):
            return httpx.Response(500, text="secret upstream details")
        await drafts.process(self.Session, self.rec_id, transport=httpx.MockTransport(fail))
        view = await self.call(recaps.get_ai_draft, *self.args, user="alice")
        self.assertEqual(view.error, "ИИ не смог подготовить черновик. Попробуйте позже")
        with self.assertRaises(HTTPException):
            with mock.patch.object(settings, "CLOUDFLARE_RECAP_MODEL", "@cf/evil/model"):
                await drafts.ask_model("s", "u")


if __name__ == "__main__":
    unittest.main()
