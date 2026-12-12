import json
import time
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI, HTTPException
from httpx import ASGITransport, AsyncClient

from app.api import star_telescope as api
from app.core import telescope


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

    async def test_history_keeps_only_the_selected_branch(self):
        with patch.object(telescope, "call", AsyncMock(return_value=conversation())):
            result = await self.client.get(self.root + "/chats/chat-id")
        self.assertEqual(result.status_code, 200)
        self.assertEqual([row["id"] for row in result.json()["messages"]], ["question", "answer"])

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
