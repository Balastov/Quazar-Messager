import json
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI, HTTPException
from httpx import ASGITransport, AsyncByteStream, AsyncClient, MockTransport, Response

from app.api import star_telescope as api
from app.core import secret_box, telescope, telescope_results
from app.models.device import DeviceSession
from app.models.telescope import TelescopeAccount


def conversation(owner="owui-owner"):
    return {
        "id": "chat-id",
        "title": "Старый чат",
        "user_id": owner,
        "write_access": True,
        "chat": {"history": {"currentId": "answer", "messages": {
            "question": {"role": "user", "content": "Первый вопрос", "parentId": None},
            "other": {"role": "assistant", "content": "Чужая ветка", "parentId": "question"},
            "answer": {"role": "assistant", "content": "Первый ответ", "parentId": "question"},
        }}},
    }


def conversation_with_question(owner="owui-owner"):
    data = conversation(owner)
    assistant = data["chat"]["history"]["messages"]["answer"]
    assistant.update(done=False, content="", output=[{
        "type": "function_call", "name": "ask_user", "status": "pending", "call_id": "ask-call",
        "arguments": json.dumps({"questions": [{
            "id": "delivery", "header": "Формат", "question": "Как представить результат?",
            "options": [{"label": "Список", "description": "Краткий список"}, {"label": "Таблица", "description": "По строкам"}],
            "allow_other": False,
        }]}),
    }])
    return data


class TelescopeTest(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.access = api.Access("star", "user", "device", telescope.Account(
            quazar_username="account", owui_email="person@example.test",
        ))
        self.db = AsyncMock()
        self.db.get.return_value = object()
        self.device = SimpleNamespace(id="device", user_id="user", revoked_at=None,
                                      expires_at=datetime.fromtimestamp(time.time() + 86400, timezone.utc),
                                      telescope_session=None)
        self.account_row = SimpleNamespace(user_id="user", remembered_session=None)

        async def get_row(model, key):
            if model is TelescopeAccount:
                return self.account_row if key == ("star", "person@example.test") else None
            return self.device if model is DeviceSession else self.db.get.return_value
        self.db.get.side_effect = get_row
        app = FastAPI()
        app.include_router(api.router)
        app.dependency_overrides[api.check_access] = lambda: self.access
        app.dependency_overrides[api.get_db] = lambda: self.db
        self.client = AsyncClient(transport=ASGITransport(app=app), base_url="https://quazar.example.test")
        self.addAsyncCleanup(self.client.aclose)
        api._sessions[self.access.key] = telescope.Session("owui-owner", "test-token", time.time() + 60)
        self.addCleanup(api._sessions.pop, self.access.key, None)
        self.root = "/stars/star/telescope"

        @asynccontextmanager
        async def socket(session):
            self.assertEqual(session.token, "test-token")
            yield "verified-socket-id"

        sockets = patch.object(telescope, "chat_session", socket)
        sockets.start()
        self.addCleanup(sockets.stop)
        config = patch.object(telescope, "pilot_config", return_value=SimpleNamespace(
            owui_base_url="https://owui.example.test", demo_model=telescope.DemoModel(requested_label="qwen-flash"),
        ))
        config.start()
        self.addCleanup(config.stop)
        self.rate_limit = AsyncMock()
        limits = patch.object(api, "rate_limit", self.rate_limit)
        limits.start()
        self.addCleanup(limits.stop)
        for name in ("check_signin_lock", "signin_succeeded"):
            patcher = patch.object(telescope, name, AsyncMock())
            patcher.start()
            self.addCleanup(patcher.stop)

    async def test_history_keeps_only_the_selected_branch(self):
        with patch.object(telescope, "call", AsyncMock(return_value=conversation())):
            result = await self.client.get(self.root + "/chats/chat-id")
        self.assertEqual(result.status_code, 200)
        self.assertEqual([row["id"] for row in result.json()["messages"]], ["question", "answer"])

    async def test_assistant_message_includes_its_saved_model_only(self):
        data = conversation()
        data["chat"]["history"]["messages"]["answer"]["model"] = "private-reasoner"
        with patch.object(telescope, "call", AsyncMock(return_value=data)):
            response = await self.client.get(self.root + "/chats/chat-id")
        assistant = next(message for message in response.json()["messages"] if message["role"] == "assistant")
        user = next(message for message in response.json()["messages"] if message["role"] == "user")
        self.assertEqual(assistant["model"], "private-reasoner")
        self.assertIsNone(user["model"])

    async def test_folder_navigation_lists_only_the_session_owners_folders(self):
        private_folders = [
            {"id": "project", "user_id": "owui-owner", "name": "Проект", "parent_id": None},
            {"id": "stage", "user_id": "owui-owner", "name": "Этап", "parent_id": "project"},
            {"id": "foreign", "user_id": "another-owner", "name": "Чужая папка", "parent_id": None},
        ]
        self.db.scalars.return_value = ["chat-id"]

        async def upstream(path, **request):
            self.assertEqual(request["token"], "test-token")
            if path == "/api/v1/folders/":
                return private_folders
            self.assertEqual(path, "/api/v1/chats/folder/stage/list")
            return [{"id": "chat-id", "title": "Смета"}, {"id": "other-chat", "title": "Чат для подключения"}]

        with patch.object(telescope, "call", upstream):
            folders = await self.client.get(self.root + "/folders")
            listing = await self.client.get(self.root + "/chats", params={"browse": True, "folder_id": "stage"})
            forbidden = await self.client.get(self.root + "/chats", params={"browse": True, "folder_id": "foreign"})
        self.assertEqual(folders.json(), [
            {"id": "project", "name": "Проект", "parent_id": None, "linked": False},
            {"id": "stage", "name": "Этап", "parent_id": "project", "linked": False},
        ])
        self.assertEqual(listing.json()["chats"], [
            {"id": "chat-id", "title": "Смета", "linked": True, "folder_id": "stage"},
            {"id": "other-chat", "title": "Чат для подключения", "linked": False, "folder_id": "stage"},
        ])
        self.assertEqual(forbidden.status_code, 404)

    async def test_folder_created_in_telescope_is_owned_linked_and_unique(self):
        folders = [{"id": "project", "user_id": "owui-owner", "name": "Проект", "parent_id": None},
                   {"id": "foreign", "user_id": "another-owner", "name": "Чужая", "parent_id": None}]
        created = []

        async def upstream(path, **request):
            self.assertEqual(request["token"], "test-token")
            if path == "/api/v1/folders/" and request.get("method") == "POST":
                created.append(request["payload"])
                return {"id": "new-folder", "user_id": "owui-owner", **request["payload"]}
            self.assertEqual(path, "/api/v1/folders/")
            return folders

        with patch.object(telescope, "call", upstream):
            ok = await self.client.post(self.root + "/folders", json={"name": "  Отчёты   2026 ", "parent_id": "project"})
            duplicate = await self.client.post(self.root + "/folders", json={"name": "проект"})
            foreign = await self.client.post(self.root + "/folders", json={"name": "Внутри", "parent_id": "foreign"})
            empty = await self.client.post(self.root + "/folders", json={"name": "   "})
        self.assertEqual(ok.status_code, 201)
        self.assertEqual(ok.json(), {"id": "new-folder", "name": "Отчёты 2026", "parent_id": "project", "linked": True})
        self.assertEqual(created, [{"name": "Отчёты 2026", "parent_id": "project"}])
        statement = self.db.execute.await_args_list[-1].args[0]
        self.assertEqual(statement.table.name, "telescope_folders")
        self.assertEqual(statement.compile().params["folder_id"], "new-folder")
        self.assertEqual(duplicate.status_code, 409)
        self.assertEqual(foreign.status_code, 404)
        self.assertEqual(empty.status_code, 422)

    async def test_folder_list_marks_folders_created_in_telescope(self):
        self.db.scalars.return_value = ["project"]
        folders = [{"id": "project", "user_id": "owui-owner", "name": "Проект", "parent_id": None},
                   {"id": "other", "user_id": "owui-owner", "name": "Другая", "parent_id": None}]
        with patch.object(telescope, "call", AsyncMock(return_value=folders)):
            response = await self.client.get(self.root + "/folders")
        self.assertEqual([(row["id"], row["linked"]) for row in response.json()], [("project", True), ("other", False)])

    async def test_wait_phrases_come_from_the_dictionary_without_owui(self):
        self.db.scalars.return_value = ["I'll be back", "Тортик — это ложь"]
        api._sessions.pop(self.access.key, None)  # фразы видны и до входа в OWUI
        with patch.object(telescope, "call", AsyncMock(side_effect=AssertionError("OWUI не нужен"))):
            response = await self.client.get(self.root + "/phrases")
        self.assertEqual(response.json(), ["I'll be back", "Тортик — это ложь"])

    async def test_owui_forbidding_folders_is_explained(self):
        async def upstream(path, **request):
            if request.get("method") == "POST":
                raise HTTPException(403, "Вход в Open WebUI не подтверждён или доступ закрыт.")
            return []

        with patch.object(telescope, "call", upstream):
            response = await self.client.post(self.root + "/folders", json={"name": "Отчёты"})
        self.assertEqual(response.status_code, 403)
        self.assertIn("нельзя создавать папки", response.json()["detail"])

    async def test_new_chat_is_created_by_owui_from_the_first_message_and_linked(self):
        stored = {}

        async def fake_owui(path, **request):
            self.assertEqual(request["token"], "test-token")
            if path == "/api/models":
                return {"data": [{"id": "qwen-flash", "name": "Qwen Flash"}]}
            if path == "/api/v1/folders/":
                return [{"id": "project", "user_id": "owui-owner", "name": "Проект", "parent_id": None}]
            if path == "/api/chat/completions":
                payload = request["payload"]
                self.assertIsNone(payload["parent_id"])
                self.assertNotIn("chat_id", payload)
                self.assertEqual(payload["session_id"], "verified-socket-id")
                self.assertEqual(payload["folder_id"], "project")
                self.assertEqual(payload["model"], "qwen-flash")
                self.assertEqual(payload["background_tasks"], {"title_generation": True})
                self.assertEqual(payload["messages"], [{"role": "user", "content": "Составь план"}])
                user_message = payload["user_message"]
                self.assertIsNone(user_message["parentId"])
                stored["chat"] = {
                    "id": "fresh-chat", "title": "New Chat", "user_id": "owui-owner", "write_access": True,
                    "folder_id": "project",
                    "chat": {"history": {"currentId": payload["id"], "messages": {
                        user_message["id"]: {**user_message},
                        payload["id"]: {"role": "assistant", "content": "", "done": False,
                                        "parentId": user_message["id"], "model": "qwen-flash"},
                    }}},
                }
                return {"status": True, "run_ids": ["run"], "chat_id": "fresh-chat"}
            self.assertEqual(path, "/api/v1/chats/fresh-chat")
            return stored["chat"]

        with patch.object(telescope, "call", fake_owui):
            response = await self.client.post(self.root + "/chats", json={
                "text": "  Составь план ", "model_id": "qwen-flash", "folder_id": "project",
            })
        self.assertEqual(response.status_code, 201, response.text)
        body = response.json()
        self.assertEqual((body["id"], body["folder_id"], body["generating"]), ("fresh-chat", "project", True))
        self.assertEqual(body["messages"][0]["text"], "Составь план")
        statement = self.db.execute.await_args_list[-1].args[0]
        self.assertEqual(statement.table.name, "telescope_chats")
        self.assertEqual(statement.compile().params["chat_id"], "fresh-chat")

    async def test_new_chat_needs_an_own_folder_and_a_confirmed_chat_id(self):
        async def fake_owui(path, **request):
            if path == "/api/models":
                return {"data": [{"id": "qwen-flash"}]}
            if path == "/api/v1/folders/":
                return [{"id": "foreign", "user_id": "another-owner", "name": "Чужая", "parent_id": None}]
            self.assertEqual(path, "/api/chat/completions")
            return {"status": True}

        with patch.object(telescope, "call", fake_owui):
            foreign = await self.client.post(self.root + "/chats", json={"text": "Привет", "folder_id": "foreign"})
            unconfirmed = await self.client.post(self.root + "/chats", json={"text": "Привет", "model_id": "qwen-flash"})
        self.assertEqual(foreign.status_code, 404)
        self.assertEqual(unconfirmed.status_code, 502)
        self.db.execute.assert_not_awaited()

    async def test_linked_chats_keep_the_original_folder_id(self):
        self.db.scalars.return_value = SimpleNamespace(all=lambda: ["chat-id"])
        stored = {**conversation(), "folder_id": "stage"}
        upstream = AsyncMock(return_value=stored)
        with patch.object(telescope, "call", upstream):
            response = await self.client.get(self.root + "/chats")
        self.assertEqual(response.json()["chats"], [
            {"id": "chat-id", "title": "Старый чат", "linked": True, "folder_id": "stage"},
        ])
        upstream.assert_awaited_once_with("/api/v1/chats/chat-id", token="test-token")

    async def test_model_list_contains_only_models_returned_for_the_signed_in_owui_user(self):
        upstream = AsyncMock(return_value={"data": [
            {"id": "private-model", "name": "Private Model", "owned_by": "owui-owner"},
            {"id": "shared-model", "name": "Shared Model"},
            {"name": "Invalid model"},
        ]})
        with patch.object(telescope, "call", upstream):
            response = await self.client.get(self.root + "/models")
        self.assertEqual(response.json(), [
            {"id": "private-model", "name": "Private Model", "owned_by": "owui-owner"},
            {"id": "shared-model", "name": "Shared Model", "owned_by": None},
        ])
        upstream.assert_awaited_once_with("/api/models", token="test-token")

    async def test_word_output_is_listed_and_streamed_for_its_owner(self):
        stored = conversation()
        answer = stored["chat"]["history"]["messages"]["answer"]
        answer.pop("content")
        answer["output"] = [{
            "type": "function_call_output", "status": "completed", "call_id": "display-file",
            "output": [{"type": "input_text", "text": json.dumps({
                "type": "file", "source": "open_webui", "exists": True,
                "path": "/api/v1/files/test-word/content", "name": "Отчёт.docx",
            })}],
        }]
        docx = telescope_results.DOCX

        class Chunks(AsyncByteStream):
            closed = False

            async def __aiter__(self):
                yield b"PK"
                yield b"word-stream"

            async def aclose(self):
                self.closed = True

        stream = Chunks()

        async def upstream(path, **request):
            if path == "/api/v1/files/test-word":
                return {"id": "test-word", "user_id": "owui-owner", "meta": {"name": "Отчёт.docx"}}
            self.assertEqual(path, "/api/v1/chats/chat-id")
            return stored

        def binary_request(request):
            self.assertEqual(request.url.path, "/api/v1/files/test-word/content")
            self.assertEqual(request.url.params["attachment"], "true")
            self.assertEqual(request.headers["Authorization"], "Bearer test-token")
            return Response(200, headers={"Content-Type": docx, "Content-Length": "13"}, stream=stream)

        owui = AsyncClient(base_url="https://owui.example.test", transport=MockTransport(binary_request))
        url = self.root + "/chats/chat-id"
        with patch.object(telescope, "call", upstream), patch.object(telescope, "http_client", return_value=owui):
            details = await self.client.get(url)
            self.assertEqual(details.json()["messages"][-1]["results"], [{"id": "test-word", "name": "Отчёт.docx"}])
            download = await self.client.get(url + "/messages/answer/results/test-word/download")
        self.assertEqual(download.status_code, 200)
        self.assertEqual(download.content, b"PKword-stream")
        self.assertEqual(download.headers["Content-Type"], docx)
        self.assertEqual(download.headers["X-Accel-Buffering"], "no")
        self.assertEqual(download.headers["Cache-Control"], "private, no-store")
        self.assertIn("filename*=UTF-8''%D0%9E", download.headers["Content-Disposition"])
        self.assertTrue(stream.closed)
        self.assertTrue(owui.is_closed)

    async def test_second_account_cannot_download_a_copied_result_link(self):
        other = api.Access("star", "other", "other-device", telescope.Account(
            quazar_username="other", owui_email="other@example.test",
        ))
        self.access = other
        api._sessions[other.key] = telescope.Session("owui-other", "other-token", time.time() + 60)
        self.addCleanup(api._sessions.pop, other.key, None)
        self.db.get.return_value = None
        url = self.root + "/chats/chat-id/messages/answer/results/test-word/download"
        with patch.object(telescope, "call", AsyncMock()) as upstream:
            response = await self.client.get(url)
            self.assertEqual(response.status_code, 404)
            upstream.assert_not_called()
        self.assertEqual(self.db.get.await_args.args[1]["user_id"], "other")
        self.assertEqual(self.db.get.await_args.args[1]["owui_user_id"], "owui-other")

    async def test_download_rejects_an_unrelated_or_foreign_word_file(self):
        stored = conversation()
        answer = stored["chat"]["history"]["messages"]["answer"]
        answer["files"] = [{"type": "file", "id": "listed-word", "name": "Результат.docx"}]
        answer["content"] = "[Ловушка.docx](https://other.example/api/v1/files/unlisted-word/content)"
        url = self.root + "/chats/chat-id/messages/answer/results"
        upstream = AsyncMock(side_effect=[stored, stored, {
            "id": "listed-word", "user_id": "owui-other", "filename": "Результат.docx",
        }])
        with patch.object(telescope, "call", upstream), patch.object(telescope, "http_client") as download:
            unrelated = await self.client.get(url + "/unlisted-word/download")
            foreign = await self.client.get(url + "/listed-word/download")
        self.assertEqual(unrelated.status_code, 404)
        self.assertEqual(foreign.status_code, 404)
        self.assertEqual(upstream.await_count, 3)
        download.assert_not_called()

    async def test_chat_must_be_linked_and_owned_even_if_owui_allows_reading(self):
        upstream = AsyncMock(return_value=conversation("someone-else"))
        with patch.object(telescope, "call", upstream):
            result = await self.client.get(self.root + "/chats/chat-id")
            self.assertEqual(result.status_code, 404)
            self.db.get.return_value = None
            upstream.reset_mock()
            result = await self.client.get(self.root + "/chats/chat-id")
            self.assertEqual(result.status_code, 404)
            upstream.assert_not_called()

    async def test_stale_parent_cannot_send_into_changed_chat(self):
        upstream = AsyncMock(return_value=conversation())
        with patch.object(telescope, "call", upstream):
            result = await self.client.post(self.root + "/chats/chat-id/messages",
                                            json={"text": "Продолжение", "parent_id": "other"})
        self.assertEqual(result.status_code, 409)
        upstream.assert_awaited_once()

    async def test_pending_question_blocks_a_new_message_on_the_server(self):
        data = conversation()
        data["chat"]["history"]["messages"]["answer"]["output"] = [
            {"type": "function_call", "name": "ask_user", "status": "requires_approval", "call_id": "pending"},
        ]
        upstream = AsyncMock(return_value=data)
        with patch.object(telescope, "call", upstream):
            result = await self.client.post(self.root + "/chats/chat-id/messages",
                                            json={"text": "Продолжение", "parent_id": "answer"})
        self.assertEqual(result.status_code, 409)
        upstream.assert_awaited_once()

    async def test_send_uses_existing_chat_and_verifies_saved_reply(self):
        data = conversation()

        async def fake_owui(path, **request):
            self.assertEqual(request["token"], "test-token")
            if path == "/api/models":
                return {"data": [{"id": "qwen-flash", "name": "qwen/qwen 3.7-flash"}]}
            if path == "/api/chat/completions":
                payload = request["payload"]
                self.assertEqual(payload["session_id"], "verified-socket-id")
                self.assertTrue(payload["stream"])
                self.assertEqual(payload["chat_id"], "chat-id")
                self.assertEqual(payload["parent_id"], "answer")
                self.assertEqual(payload["model"], "qwen-flash")
                self.assertEqual(payload["messages"][-1], {"role": "user", "content": "Продолжение"})
                history = data["chat"]["history"]
                user_message = payload["user_message"]
                history["messages"][user_message["id"]] = user_message
                history["messages"][payload["id"]] = {
                    "role": "assistant", "content": "Новый ответ", "parentId": user_message["id"], "done": True,
                }
                history["currentId"] = payload["id"]
                return {"choices": []}
            self.assertEqual(path, "/api/v1/chats/chat-id")
            return data

        config = SimpleNamespace(demo_model=telescope.DemoModel(requested_label="qwen/qwen 3.7-flash"))
        with patch.object(telescope, "call", fake_owui), patch.object(telescope, "pilot_config", return_value=config):
            result = await self.client.post(self.root + "/chats/chat-id/messages",
                                            json={"text": "Продолжение", "parent_id": "answer"})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["messages"][-1]["text"], "Новый ответ")

    def regenerating_owui(self, data, payloads):
        async def fake_owui(path, **request):
            if path == "/api/models":
                return {"data": [{"id": "qwen-flash"}, {"id": "private-reasoner"}]}
            if path == "/api/chat/completions":
                payload = request["payload"]
                payloads.append(payload)
                history = data["chat"]["history"]
                history["messages"][payload["id"]] = {
                    "role": "assistant", "content": "Другой ответ", "parentId": payload["user_message"]["id"],
                    "done": True, "model": payload["model"],
                }
                history["currentId"] = payload["id"]
                return {}
            self.assertEqual(path, "/api/v1/chats/chat-id")
            return data
        return fake_owui

    async def test_regenerate_adds_a_sibling_answer_to_the_same_question(self):
        data = conversation()
        data["chat"]["history"]["messages"]["answer"]["model"] = "private-reasoner"
        payloads = []
        with patch.object(telescope, "call", self.regenerating_owui(data, payloads)):
            result = await self.client.post(self.root + "/chats/chat-id/regenerate", json={"message_id": "answer"})
        self.assertEqual(result.status_code, 200)
        self.assertEqual([row["text"] for row in result.json()["messages"]], ["Первый вопрос", "Другой ответ"])
        payload, = payloads
        self.assertEqual(payload["user_message"]["id"], "question")
        self.assertIsNone(payload["parent_id"])
        self.assertEqual(payload["chat_id"], "chat-id")
        self.assertEqual(payload["model"], "private-reasoner")
        self.assertNotIn("regeneration_prompt", payload)
        self.assertEqual(payload["messages"], [{"role": "user", "content": "Первый вопрос"}])
        # Старый ответ остаётся в OWUI соседней веткой.
        self.assertIn("answer", data["chat"]["history"]["messages"])

    async def test_regenerate_with_more_or_less_detail_shows_the_old_answer_and_asks_to_rewrite(self):
        for mode, word in (("details", "подробнее"), ("concise", "короче")):
            data = conversation()
            payloads = []
            with patch.object(telescope, "call", self.regenerating_owui(data, payloads)):
                result = await self.client.post(self.root + "/chats/chat-id/regenerate", json={
                    "message_id": "answer", "mode": mode, "model_id": "qwen-flash",
                })
            self.assertEqual(result.status_code, 200)
            payload, = payloads
            self.assertIn(word, payload["regeneration_prompt"])
            self.assertEqual(payload["regeneration_message_id"], "answer")
            self.assertEqual(payload["model"], "qwen-flash")
            self.assertEqual(payload["messages"][-1], {"role": "assistant", "content": "Первый ответ"})

    async def test_regenerate_only_the_last_finished_answer(self):
        data = conversation_with_question()
        payloads = []
        with patch.object(telescope, "call", self.regenerating_owui(data, payloads)):
            asking = await self.client.post(self.root + "/chats/chat-id/regenerate", json={"message_id": "answer"})
        with patch.object(telescope, "call", self.regenerating_owui(conversation(), payloads)):
            stale = await self.client.post(self.root + "/chats/chat-id/regenerate", json={"message_id": "other"})
            wrong_mode = await self.client.post(self.root + "/chats/chat-id/regenerate",
                                                json={"message_id": "answer", "mode": "louder"})
        self.assertEqual(asking.status_code, 409)
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(wrong_mode.status_code, 422)
        self.assertEqual(payloads, [])

    async def test_send_uses_a_user_selected_model_only_if_it_is_still_available(self):
        data = conversation()
        chosen_models = []

        async def fake_owui(path, **request):
            if path == "/api/models":
                return {"data": [{"id": "qwen-flash"}, {"id": "private-reasoner", "name": "Reasoner"}]}
            if path == "/api/chat/completions":
                payload = request["payload"]
                chosen_models.append(payload["model"])
                history = data["chat"]["history"]
                user_message = payload["user_message"]
                history["messages"][user_message["id"]] = user_message
                history["messages"][payload["id"]] = {
                    "role": "assistant", "content": "Ответ", "parentId": user_message["id"], "done": True,
                }
                history["currentId"] = payload["id"]
                return {}
            return data

        config = SimpleNamespace(demo_model=telescope.DemoModel(requested_label="qwen-flash"))
        with patch.object(telescope, "call", fake_owui), patch.object(telescope, "pilot_config", return_value=config):
            selected = await self.client.post(self.root + "/chats/chat-id/messages", json={
                "text": "Продолжение", "parent_id": "answer", "model_id": "private-reasoner",
            })
            rejected = await self.client.post(self.root + "/chats/chat-id/messages", json={
                "text": "Подмена модели", "parent_id": selected.json()["parent_id"], "model_id": "not-owned",
            })
        self.assertEqual(selected.status_code, 200)
        self.assertEqual(rejected.status_code, 422)
        self.assertEqual(chosen_models, ["private-reasoner"])

    async def test_send_can_return_ask_user_before_the_reply_has_text(self):
        stored = conversation()

        async def fake_owui(path, **request):
            if path == "/api/models":
                return {"data": [{"id": "qwen-flash"}]}
            if path == "/api/chat/completions":
                payload = request["payload"]
                response_id = payload["id"]
                output = conversation_with_question()["chat"]["history"]["messages"]["answer"]["output"]
                history = stored["chat"]["history"]
                history["currentId"] = response_id
                history["messages"][response_id] = {
                    "role": "assistant", "content": "", "parentId": "answer", "done": False, "output": output,
                }
                return {"run_ids": ["one"]}
            return stored

        config = SimpleNamespace(demo_model=telescope.DemoModel(requested_label="qwen-flash"))
        with patch.object(telescope, "call", fake_owui), patch.object(telescope, "pilot_config", return_value=config):
            result = await self.client.post(self.root + "/chats/chat-id/messages",
                                            json={"text": "Уточни формат", "parent_id": "answer"})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["question"]["message_id"], result.json()["parent_id"])
        self.assertFalse(result.json()["can_send"])

    async def test_answer_resumes_the_same_reply_and_checks_canonical_options(self):
        stored = conversation_with_question()
        calls = []

        async def fake_owui(path, **request):
            if path.endswith("/resolve"):
                self.assertEqual(path, "/api/v1/chats/chat-id/messages/answer/resolve")
                calls.append(request["payload"])
                message = stored["chat"]["history"]["messages"]["answer"]
                message["output"].append({"type": "function_call_output", "call_id": "ask-call"})
                return {"run_ids": ["resume"]}
            self.assertEqual(path, "/api/v1/chats/chat-id")
            return stored

        url = self.root + "/chats/chat-id"
        with patch.object(telescope, "call", fake_owui):
            before = await self.client.get(url)
            self.assertEqual(before.json()["question"]["call_id"], "ask-call")
            self.assertFalse(before.json()["can_send"])
            blocked = await self.client.post(url + "/messages", json={"parent_id": "answer", "text": "Новое"})
            self.assertEqual(blocked.status_code, 409)

            body = {"message_id": "answer", "call_id": "ask-call", "answers": {
                "delivery": {"type": "option", "option_index": 2},
            }}
            invalid = await self.client.post(url + "/questions/answer", json=body)
            self.assertEqual(invalid.status_code, 422)
            self.assertFalse(calls)

            body["answers"]["delivery"]["option_index"] = 1
            answered = await self.client.post(url + "/questions/answer", json=body)
            self.assertEqual(answered.status_code, 200)
            self.assertIsNone(answered.json()["question"])
            self.assertEqual(answered.json()["parent_id"], "answer")
            self.assertTrue(answered.json()["generating"])
            repeated = await self.client.post(url + "/questions/answer", json=body)
            self.assertEqual(repeated.status_code, 409)
            self.assertEqual(calls, [{"action": "answer", "call_id": "ask-call", "answers": {
                "delivery": {"type": "option", "option_index": 1, "label": "Таблица", "description": "По строкам"},
            }}])

    async def test_document_must_finish_processing_before_being_attached_to_the_original_chat(self):
        data = conversation()
        document = b"Demo budget: 592 rubles"
        file_ref = {"type": "file", "id": "test-file", "url": "test-file", "name": "budget.txt"}
        upstream_status = "pending"

        async def fake_owui(path, **request):
            self.assertEqual(request["token"], "test-token")
            if path == "/api/v1/files/":
                self.assertEqual(request["method"], "POST")
                self.assertEqual(request["files"], {"file": ("budget.txt", document, "text/plain")})
                self.assertTrue(request["params"]["process_in_background"])
                return {"id": "test-file"}
            if path == "/api/v1/files/test-file/process/status":
                return {"status": upstream_status}
            if path == "/api/models":
                return {"data": [{"id": "qwen-flash", "name": "qwen-flash"}]}
            if path == "/api/chat/completions":
                payload = request["payload"]
                self.assertEqual(payload["chat_id"], "chat-id")
                self.assertEqual(payload["files"], [file_ref])
                self.assertEqual(payload["user_message"]["files"], [file_ref])
                history = data["chat"]["history"]
                user_message = payload["user_message"]
                history["messages"][user_message["id"]] = user_message
                history["messages"][payload["id"]] = {
                    "role": "assistant", "content": "592 рубля", "parentId": user_message["id"], "done": True,
                }
                history["currentId"] = payload["id"]
                return {}
            self.assertEqual(path, "/api/v1/chats/chat-id")
            return data

        config = SimpleNamespace(demo_model=telescope.DemoModel(requested_label="qwen-flash"))
        with patch.object(telescope, "call", fake_owui), patch.object(telescope, "pilot_config", return_value=config):
            url = self.root + "/chats/chat-id"
            upload = await self.client.post(url + "/files", headers={"X-Quazar-Filename": "budget.txt"}, content=document)
            self.assertEqual(upload.status_code, 201)
            receipt = upload.json()["receipt"]
            status = await self.client.post(url + "/files/status", json={"receipt": receipt})
            self.assertEqual(status.json(), {"status": "processing"})
            other = await self.client.post(self.root + "/chats/other-chat/files/status", json={"receipt": receipt})
            self.assertEqual(other.status_code, 404)
            request = {"text": "Какой бюджет?", "parent_id": "answer", "attachments": [receipt]}
            sent = await self.client.post(url + "/messages", json=request)
            self.assertEqual(sent.status_code, 409)
            upstream_status = "failed"
            status = await self.client.post(url + "/files/status", json={"receipt": receipt})
            self.assertEqual(status.json(), {"status": "failed"})
            upstream_status = "completed"
            sent = await self.client.post(url + "/messages", json=request)
            self.assertEqual(sent.status_code, 200)
            self.assertEqual(sent.json()["messages"][-2]["files"], ["budget.txt"])
            self.assertEqual(sent.json()["messages"][-1]["text"], "592 рубля")

    async def test_unsupported_empty_and_oversized_documents_are_not_uploaded(self):
        upstream = AsyncMock(return_value=conversation())
        url = self.root + "/chats/chat-id/files"
        with patch.object(telescope, "call", upstream):
            for name, content, status_code in (
                ("budget.exe", b"test", 415),
                ("budget.txt", b"", 422),
                ("budget.txt", b"x" * (10 * 1024 * 1024 + 1), 413),
            ):
                result = await self.client.post(url, headers={"X-Quazar-Filename": name}, content=content)
                self.assertEqual(result.status_code, status_code)
        self.assertTrue(all(call.args == ("/api/v1/chats/chat-id",) for call in upstream.await_args_list))

    async def test_login_rejects_mismatched_email_and_never_returns_owui_token(self):
        path = self.root + "/session"
        with patch.object(telescope, "call", AsyncMock(return_value={
            "email": "other@example.test", "id": "other", "token": "private-token",
        })):
            result = await self.client.post(path, json={"password": "test-password"})
        self.assertEqual(result.status_code, 403)
        self.assertNotIn("private-token", result.text)

        with patch.object(telescope, "call", AsyncMock(return_value={
            "email": "person@example.test", "id": "owui-owner", "token": "private-token",
        })) as signin:
            result = await self.client.post(path, json={"password": "test-password"})
        self.assertEqual(signin.await_args.kwargs["payload"]["email"], "person@example.test")
        self.assertEqual(result.json(), {"connected": True})

    def test_model_selection_requires_an_unambiguous_match(self):
        config = telescope.DemoModel(requested_label="qwen/qwen 3.7-flash")
        candidates = [{"id": "one", "name": config.requested_label}, {"id": "two", "name": config.requested_label}]
        with self.assertRaises(HTTPException) as error:
            telescope.selected_model(candidates, config)
        self.assertEqual(error.exception.status_code, 409)

    async def test_remember_restores_encrypted_session_and_logout_removes_it(self):
        deadline = time.time() + 10 * 86400
        with patch.object(telescope, "call", AsyncMock(return_value={
            "email": "person@example.test", "id": "owui-owner", "token": "private-token", "expires_at": deadline,
        })):
            response = await self.client.post(self.root + "/session", json={"password": "secret", "remember": True})
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(self.device.telescope_session)
        sealed = self.account_row.remembered_session
        self.assertNotIn("private-token", sealed)
        self.assertNotIn("secret", secret_box.open_sealed(sealed))
        api._sessions.pop(self.access.key)
        api.restore_session(self.access, sealed)
        self.assertEqual((await api.session_for(self.access)).token, "private-token")
        self.assertEqual((await api.session_for(self.access)).expires_at, deadline)
        expired = api.Access("star", "user", "device", self.access.account, time.time() - 1)
        with self.assertRaises(HTTPException):
            await api.session_for(expired)
        api.restore_session(self.access, sealed)
        response = await self.client.delete(self.root + "/session")
        self.assertEqual(response.status_code, 204)
        self.assertIsNone(self.account_row.remembered_session)
        self.assertNotIn(self.access.key, api._sessions)

    async def test_temporary_login_clears_remembered_token_and_has_no_four_hour_limit(self):
        self.device.telescope_session = "old-sealed-token"
        self.account_row.remembered_session = "old-account-token"
        deadline = time.time() + 86400
        with patch.object(telescope, "call", AsyncMock(return_value={
            "email": "person@example.test", "id": "owui-owner", "token": "private-token", "expires_at": deadline,
        })):
            response = await self.client.post(self.root + "/session", json={"password": "secret", "remember": False})
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(self.device.telescope_session)
        self.assertIsNone(self.account_row.remembered_session)
        self.assertEqual((await api.session_for(self.access)).expires_at, deadline)

    async def test_remembered_session_follows_the_account_but_not_other_people_or_upstream_expiry(self):
        payload = {"scope": ["star", "user", "account", "person@example.test", "https://owui.example.test"],
                   "user_id": "owui-owner", "token": "private-token", "expires_at": time.time() + 86400,
                   "signed_in_at": time.time()}
        api._sessions.pop(self.access.key)
        phone = api.Access("star", "user", "phone", self.access.account)
        self.addCleanup(api._sessions.pop, phone.key, None)
        self.assertIsNotNone(api.restore_session(phone, secret_box.seal(json.dumps(payload))))
        self.assertEqual((await api.session_for(phone)).token, "private-token")
        stranger = api.Access("star", "someone-else", "phone", self.access.account)
        self.assertIsNone(api.restore_session(stranger, secret_box.seal(json.dumps(payload))))
        self.assertNotIn(stranger.key, api._sessions)
        payload["expires_at"] = time.time() - 1
        self.assertIsNone(api.restore_session(self.access, secret_box.seal(json.dumps(payload))))
        self.assertNotIn(self.access.key, api._sessions)

    async def test_ending_other_quazar_sessions_ends_the_remembered_owui_login(self):
        api._sessions.pop(self.access.key)
        self.assertIsNone(api.restore_session(self.access, self.sealed(signed_in_at=time.time() - 60), time.time()))
        self.assertIsNone(api.restore_session(self.access, self.sealed(), time.time()))
        self.assertIsNotNone(api.restore_session(self.access, self.sealed(signed_in_at=time.time()), time.time() - 60))

    async def test_device_bound_login_moves_to_the_account_once(self):
        api._sessions.pop(self.access.key)
        legacy = self.sealed(scope=["star", "user", "device", "person@example.test", "https://owui.example.test"],
                             last_used=time.time() - 60)
        self.device.telescope_session = legacy
        # Старый вход другого устройства на этом устройстве не поднимается.
        self.assertIsNone(api.restore_session(self.access, legacy))
        self.assertIsNone(api.restore_session(api.Access("star", "user", "phone", self.access.account), legacy, legacy=True))
        await api.restore_remembered(self.access, self.device, datetime.now(timezone.utc), self.db)
        self.assertIsNone(self.device.telescope_session)
        self.assertEqual((await api.session_for(self.access)).token, "private-token")
        moved = json.loads(secret_box.open_sealed(self.account_row.remembered_session))
        self.assertEqual(moved["scope"][2], "account")
        phone = api.Access("star", "user", "phone", self.access.account)
        self.addCleanup(api._sessions.pop, phone.key, None)
        phone_device = SimpleNamespace(telescope_session=None)
        await api.restore_remembered(phone, phone_device, None, self.db)
        self.assertEqual((await api.session_for(phone)).token, "private-token")

    async def test_sign_out_on_one_device_ends_the_login_on_all_devices(self):
        phone = api.Access("star", "user", "phone", self.access.account)
        api._sessions[phone.key] = telescope.Session("owui-owner", "test-token", time.time() + 60, True)
        self.addCleanup(api._sessions.pop, phone.key, None)
        self.account_row.remembered_session = self.sealed()
        response = await self.client.delete(self.root + "/session")
        self.assertEqual(response.status_code, 204)
        self.assertNotIn(phone.key, api._sessions)
        self.assertIsNone(self.account_row.remembered_session)
        await api.restore_remembered(phone, SimpleNamespace(telescope_session=None), None, self.db)
        with self.assertRaises(HTTPException):
            await api.session_for(phone)

    async def test_login_is_rate_limited_before_the_password_reaches_owui(self):
        self.rate_limit.side_effect = HTTPException(429, "Слишком много попыток. Повторите через минуту")
        upstream = AsyncMock()
        with patch.object(telescope, "call", upstream):
            result = await self.client.post(self.root + "/session", json={"password": "guess"})
        self.assertEqual(result.status_code, 429)
        upstream.assert_not_awaited()
        self.assertEqual(self.rate_limit.await_args_list[0].args[1], "telescope-signin-ip")

    async def test_wrong_password_is_counted_and_a_good_one_clears_the_counter(self):
        failure = HTTPException(403, {"message": "Неверный пароль Open WebUI. Повторить вход можно через 10 минут.",
                                      "penalty": "10 минут"})
        with patch.object(telescope, "call", AsyncMock(side_effect=telescope.WrongPassword())), \
                patch.object(telescope, "signin_failed", AsyncMock(return_value=failure)) as failed:
            result = await self.client.post(self.root + "/session", json={"password": "guess"})
        self.assertEqual(result.status_code, 403)
        self.assertEqual(result.json()["detail"]["penalty"], "10 минут")
        failed.assert_awaited_once_with(self.db, "user")
        telescope.signin_succeeded.assert_not_awaited()
        with patch.object(telescope, "call", AsyncMock(return_value={
            "email": "person@example.test", "id": "owui-owner", "token": "private-token",
        })):
            result = await self.client.post(self.root + "/session", json={"password": "right"})
        self.assertEqual(result.status_code, 200)
        telescope.signin_succeeded.assert_awaited_once_with(self.db, "user")

    async def test_owui_rejecting_the_password_is_reported_as_a_wrong_password(self):
        for status in (400, 401, 403):
            client = AsyncClient(base_url="https://owui.example.test",
                                 transport=MockTransport(lambda request, status=status: Response(status, json={})))
            with patch.object(telescope, "http_client", return_value=client):
                with self.assertRaises(telescope.WrongPassword):
                    await telescope.call("/api/v1/auths/signin", method="POST", payload={})

    async def test_login_without_owui_expiry_ends_after_twenty_idle_days(self):
        with patch.object(telescope, "call", AsyncMock(return_value={
            "email": "person@example.test", "id": "owui-owner", "token": "private-token",
        })):
            await self.client.post(self.root + "/session", json={"password": "secret"})
        session = api._sessions[self.access.key]
        self.assertLessEqual(session.deadline(), time.time() + telescope.IDLE_TTL + 1)
        # Пользуется Телескопом — срок сдвигается от последнего обращения.
        api._sessions[self.access.key] = api.replace(session, last_used=time.time() - telescope.IDLE_TTL + 60)
        await api.session_for(self.access)
        self.assertGreater(api._sessions[self.access.key].deadline(), time.time() + telescope.IDLE_TTL - 60)
        # Не пользовался 20 дней — вход заново.
        api._sessions[self.access.key] = api.replace(session, last_used=time.time() - telescope.IDLE_TTL - 1)
        with self.assertRaises(HTTPException) as error:
            await api.session_for(self.access)
        self.assertEqual(error.exception.status_code, 409)

    def sealed(self, **extra):
        return secret_box.seal(json.dumps({
            "scope": ["star", "user", "account", "person@example.test", "https://owui.example.test"],
            "user_id": "owui-owner", "token": "private-token", "expires_at": time.time() + 365 * 86400, **extra,
        }))

    async def test_remembered_login_expires_after_twenty_idle_days_and_is_extended_by_use(self):
        api._sessions.pop(self.access.key)
        self.assertIsNone(api.restore_session(self.access, self.sealed(last_used=time.time() - telescope.IDLE_TTL - 1)))
        self.assertNotIn(self.access.key, api._sessions)

        stale = time.time() - 2 * telescope.TOUCH_INTERVAL
        data = api.restore_session(self.access, self.sealed(last_used=stale))
        await api.touch_remembered(self.access, self.account_row, data, self.db)
        resealed = json.loads(secret_box.open_sealed(self.account_row.remembered_session))
        self.assertGreater(resealed["last_used"], stale + telescope.TOUCH_INTERVAL)
        self.assertEqual(resealed["token"], "private-token")

        # Свежий вход не переписываем на каждый запрос.
        self.account_row.remembered_session = "unchanged"
        data = api.restore_session(self.access, self.sealed(last_used=time.time() - 60))
        await api.touch_remembered(self.access, self.account_row, data, self.db)
        self.assertEqual(self.account_row.remembered_session, "unchanged")

    async def test_remembered_login_from_before_the_idle_limit_starts_counting_now(self):
        api._sessions.pop(self.access.key)
        data = api.restore_session(self.access, self.sealed())
        self.assertIsNotNone(data)
        await api.touch_remembered(self.access, self.account_row, data, self.db)
        resealed = json.loads(secret_box.open_sealed(self.account_row.remembered_session))
        self.assertAlmostEqual(resealed["last_used"], time.time(), delta=5)

    async def test_token_rejected_by_owui_forgets_the_login(self):
        self.account_row.remembered_session = self.sealed(last_used=time.time())
        self.db.execute.return_value = SimpleNamespace(scalar_one_or_none=lambda: "work")
        request = SimpleNamespace(state=SimpleNamespace(device_session_id="device"))
        user = SimpleNamespace(id="user")
        with patch.object(telescope, "account_for", AsyncMock(return_value=self.access.account)):
            dependency = api.check_access("star", user, request, SimpleNamespace(headers={}), self.db)
            access = await dependency.__anext__()
        self.assertEqual((await api.session_for(access)).token, "private-token")
        with self.assertRaises(telescope.SessionRejected):
            await dependency.athrow(telescope.SessionRejected())
        self.assertIsNone(self.account_row.remembered_session)
        self.assertNotIn(access.key, api._sessions)

    async def test_owui_401_with_a_token_asks_to_sign_in_again(self):
        transport = MockTransport(lambda request: Response(401, json={"detail": "expired"}))
        client = AsyncClient(base_url="https://owui.example.test", transport=transport)
        with patch.object(telescope, "http_client", return_value=client):
            with self.assertRaises(telescope.SessionRejected):
                await telescope.call("/api/models", token="old-token")
        client = AsyncClient(base_url="https://owui.example.test", transport=transport)
        with patch.object(telescope, "http_client", return_value=client):
            with self.assertRaises(HTTPException) as error:
                await telescope.call("/api/v1/auths/signin", method="POST", payload={})
        self.assertNotIsInstance(error.exception, telescope.SessionRejected)
        self.assertEqual(error.exception.status_code, 403)
