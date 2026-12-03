"""Quazar как MCP-коннектор: регистрация приложения → «Разрешить» → код с PKCE → ключ → инструменты."""

import base64
import hashlib
import json
import secrets
from urllib.parse import parse_qs, urlsplit

from sqlalchemy import select

import httpx

from app.core import agent_oauth, agents, livekit
from app.core.database import get_db
from app.core.security import create_access_token
from app.main import app
from app.models.star import StarAudit
from app.models.star_task import StarTask
from tests.stars_base import StarsTestBase
from tests.voice_fakes import FakeRoomService, configure_livekit
from unittest import mock

REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect"


class AgentMcpTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        agents.reset_for_tests()
        agent_oauth.reset_for_tests()
        configure_livekit(self)
        patcher = mock.patch.object(livekit, "room_service", FakeRoomService())
        patcher.start()
        self.addCleanup(patcher.stop)
        self.star = await self.star_with_roles("work")
        self.other = await self.make_star("work", name="Другая")
        self.sat = next(c for c in self.star.channels if c.kind == "satellite")
        self.room = next(c for c in self.star.channels if c.kind == "planet" and c.room_kind == "meeting")

        async def database():
            async with self.Session() as db:
                yield db
        app.dependency_overrides[get_db] = database
        self.addCleanup(app.dependency_overrides.clear)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="https://quazar-msg.ru")
        self.addAsyncCleanup(self.client.aclose)
        self.alice = {"Authorization": f"Bearer {create_access_token(self.users['alice'].id)}"}

    async def register(self, redirect=REDIRECT, name="ChatGPT"):
        r = await self.client.post("/mcp/oauth/register", json={
            "client_name": name, "redirect_uris": [redirect], "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"]})
        self.assertEqual(r.status_code, 201, r.text)
        return r.json()["client_id"]

    async def authorize(self, client_id, scopes=("rooms", "tasks"), redirect=REDIRECT):
        verifier = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        r = await self.client.post("/mcp/oauth/authorize", headers=self.alice, json={
            "client_id": client_id, "redirect_uri": redirect, "state": "st-1", "code_challenge": challenge,
            "code_challenge_method": "S256", "star_ids": [self.star.id], "scopes": list(scopes)})
        self.assertEqual(r.status_code, 200, r.text)
        query = parse_qs(urlsplit(r.json()["redirect_to"]).query)
        self.assertEqual(query["state"], ["st-1"])
        self.assertEqual(query["iss"], ["https://quazar-msg.ru"])
        return query["code"][0], verifier

    async def connect_mcp(self, scopes=("rooms", "tasks")):
        client_id = await self.register()
        code, verifier = await self.authorize(client_id, scopes)
        r = await self.client.post("/mcp/oauth/token", data={
            "grant_type": "authorization_code", "code": code, "code_verifier": verifier, "client_id": client_id,
            "redirect_uri": REDIRECT})
        self.assertEqual(r.status_code, 200, r.text)
        return client_id, r.json()

    async def rpc(self, token, method, params=None, id_=1):
        r = await self.client.post("/mcp", headers={"Authorization": f"Bearer {token}"},
                                   json={"jsonrpc": "2.0", "id": id_, "method": method, "params": params or {}})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    async def test_discovery_and_401_point_to_the_oauth_metadata(self):
        r = await self.client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})
        self.assertEqual(r.status_code, 401)
        self.assertIn('resource_metadata="https://quazar-msg.ru/.well-known/oauth-protected-resource/api/mcp"',
                      r.headers["www-authenticate"])
        resource = (await self.client.get("/.well-known/oauth-protected-resource/api/mcp")).json()
        self.assertEqual(resource["resource"], "https://quazar-msg.ru/api/mcp")
        self.assertEqual(resource["authorization_servers"], ["https://quazar-msg.ru"])
        server = (await self.client.get("/.well-known/oauth-authorization-server")).json()
        self.assertEqual(server["authorization_endpoint"], "https://quazar-msg.ru/oauth/agent")
        self.assertEqual(server["token_endpoint"], "https://quazar-msg.ru/api/mcp/oauth/token")
        self.assertEqual(server["code_challenge_methods_supported"], ["S256"])
        self.assertEqual((await self.client.get("/mcp")).status_code, 405)

    async def test_registration_accepts_only_https_or_localhost_redirects(self):
        for bad in ("http://evil.example/cb", "javascript:alert(1)", "https://x.example/cb#frag", "ftp://x/cb"):
            r = await self.client.post("/mcp/oauth/register", json={"redirect_uris": [bad]})
            self.assertEqual(r.status_code, 400, bad)
            self.assertEqual(r.json()["error"], "invalid_redirect_uri")
        await self.register("http://localhost:33418/callback", name="Claude Code")
        await self.register("http://127.0.0.1:5000/cb", name="")
        r = await self.client.post("/mcp/oauth/register", json={"redirect_uris": [REDIRECT],
                                                                "token_endpoint_auth_method": "private_key_jwt"})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.json()["error"], "invalid_client_metadata")

    async def test_client_with_secret_like_claude_ai(self):
        """Claude.ai регистрируется как client_secret_post: секрет выдаём один раз и проверяем при обмене."""
        claude = "https://claude.ai/api/mcp/auth_callback"
        r = await self.client.post("/mcp/oauth/register", json={
            "client_name": "Claude", "redirect_uris": [claude], "token_endpoint_auth_method": "client_secret_post",
            "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"], "scope": "rooms tasks"})
        self.assertEqual(r.status_code, 201, r.text)
        info = r.json()
        self.assertEqual(info["token_endpoint_auth_method"], "client_secret_post")
        client_id, secret = info["client_id"], info["client_secret"]
        server = (await self.client.get("/.well-known/oauth-authorization-server")).json()
        self.assertIn("client_secret_post", server["token_endpoint_auth_methods_supported"])

        def form(code, verifier, **extra):
            return {"grant_type": "authorization_code", "code": code, "code_verifier": verifier,
                    "client_id": client_id, "redirect_uri": claude, **extra}

        # Без секрета или с чужим — нет ключа, и код сгорает.
        code, verifier = await self.authorize(client_id, redirect=claude)
        r = await self.client.post("/mcp/oauth/token", data=form(code, verifier, client_secret="wrong"))
        self.assertEqual((r.status_code, r.json()["error"]), (401, "invalid_client"))
        r = await self.client.post("/mcp/oauth/token", data=form(code, verifier, client_secret=secret))
        self.assertEqual(r.json()["error"], "invalid_grant")
        code, verifier = await self.authorize(client_id, redirect=claude)
        r = await self.client.post("/mcp/oauth/token", data=form(code, verifier))
        self.assertEqual(r.status_code, 401)

        code, verifier = await self.authorize(client_id, redirect=claude)
        r = await self.client.post("/mcp/oauth/token", data=form(code, verifier, client_secret=secret))
        self.assertEqual(r.status_code, 200, r.text)
        tokens = r.json()
        self.assertFalse((await self.rpc(tokens["access_token"], "tools/call",
                                         {"name": "whoami", "arguments": {}}))["result"].get("isError"))

        # Refresh: тоже с секретом — в форме или в заголовке Basic.
        refresh = {"grant_type": "refresh_token", "refresh_token": tokens["refresh_token"]}
        r = await self.client.post("/mcp/oauth/token", data={**refresh, "client_id": client_id})
        self.assertEqual(r.status_code, 401)
        basic = base64.b64encode(f"{client_id}:{secret}".encode()).decode()
        r = await self.client.post("/mcp/oauth/token", data=refresh, headers={"Authorization": f"Basic {basic}"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertNotEqual(r.json()["access_token"], tokens["access_token"])

    async def test_consent_page_checks_the_client_and_redirect(self):
        client_id = await self.register()
        ok = await self.client.get("/mcp/oauth/client", params={"client_id": client_id, "redirect_uri": REDIRECT})
        self.assertEqual(ok.json(), {"name": "ChatGPT", "host": "chatgpt.com"})
        bad = await self.client.get("/mcp/oauth/client", params={"client_id": client_id,
                                                                 "redirect_uri": "https://evil.example/cb"})
        self.assertEqual(bad.status_code, 400)
        # «Отмена» возвращает в приложение с access_denied, кода нет.
        r = await self.client.post("/mcp/oauth/authorize", headers=self.alice, json={
            "client_id": client_id, "redirect_uri": REDIRECT, "state": "s", "code_challenge": "a" * 43,
            "code_challenge_method": "S256", "allow": False})
        query = parse_qs(urlsplit(r.json()["redirect_to"]).query)
        self.assertEqual(query["error"], ["access_denied"])
        self.assertNotIn("code", query)
        # Чужая Звезда не подходит; без входа — нельзя.
        r = await self.client.post("/mcp/oauth/authorize", headers=self.alice, json={
            "client_id": client_id, "redirect_uri": REDIRECT, "code_challenge": "a" * 43,
            "code_challenge_method": "S256", "star_ids": ["nope"]})
        self.assertEqual(r.status_code, 422)
        r = await self.client.post("/mcp/oauth/authorize", json={
            "client_id": client_id, "redirect_uri": REDIRECT, "code_challenge": "a" * 43,
            "code_challenge_method": "S256", "star_ids": [self.star.id]})
        self.assertIn(r.status_code, (401, 403))

    async def test_code_needs_the_verifier_and_works_once(self):
        client_id = await self.register()
        code, verifier = await self.authorize(client_id)
        wrong = await self.client.post("/mcp/oauth/token", data={
            "grant_type": "authorization_code", "code": code, "code_verifier": "x" * 50, "client_id": client_id})
        self.assertEqual(wrong.json()["error"], "invalid_grant")
        # Неверный verifier сжигает код: подобрать его нельзя.
        again = await self.client.post("/mcp/oauth/token", data={
            "grant_type": "authorization_code", "code": code, "code_verifier": verifier, "client_id": client_id})
        self.assertEqual(again.json()["error"], "invalid_grant")
        # Код коннектора не меняется на ключ как код из промпта.
        code, _ = await self.authorize(client_id)
        r = await self.client.post("/agent/v1/exchange", json={"code": code})
        self.assertEqual(r.status_code, 401)

    async def test_tools_act_as_the_user_within_the_granted_scopes(self):
        _, tokens = await self.connect_mcp(scopes=("rooms", "tasks"))
        key = tokens["access_token"]
        self.assertTrue(key.startswith("qza.") and tokens["refresh_token"].startswith("qzr."))
        init = await self.rpc(key, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                                  "clientInfo": {"name": "t", "version": "1"}})
        self.assertEqual(init["result"]["protocolVersion"], "2025-06-18")
        self.assertEqual(init["result"]["serverInfo"]["name"], "quazar")
        note = await self.client.post("/mcp", headers={"Authorization": f"Bearer {key}"},
                                      json={"jsonrpc": "2.0", "method": "notifications/initialized"})
        self.assertEqual(note.status_code, 202)

        names = {t["name"] for t in (await self.rpc(key, "tools/list"))["result"]["tools"]}
        self.assertIn("create_task", names)
        self.assertNotIn("post_message", names)
        self.assertNotIn("book_room", names)

        who = (await self.rpc(key, "tools/call", {"name": "whoami", "arguments": {}}))["result"]
        self.assertFalse(who["isError"])
        self.assertEqual(who["structuredContent"]["agent_name"], "ChatGPT")
        self.assertEqual(who["structuredContent"]["stars"], [{"id": self.star.id, "name": self.star.name}])

        star = (await self.rpc(key, "tools/call", {"name": "get_star", "arguments": {"star_id": self.star.id}}))["result"]
        self.assertIn(self.room.id, [r["id"] for r in star["structuredContent"]["rooms"]])

        made = (await self.rpc(key, "tools/call", {"name": "create_task", "arguments": {
            "star_id": self.star.id, "title": "Подготовить отчёт", "assignee_id": self.users["bob"].id}}))["result"]
        self.assertFalse(made["isError"], made)
        async with self.Session() as db:
            task = (await db.execute(select(StarTask).where(StarTask.title == "Подготовить отчёт"))).scalar_one()
            self.assertEqual(task.created_by, self.users["alice"].id)
            audit = (await db.execute(select(StarAudit).where(StarAudit.action == "agent_action"))).scalars().all()
            self.assertTrue(audit)

        denied = (await self.rpc(key, "tools/call", {"name": "post_message", "arguments": {
            "star_id": self.star.id, "channel_id": self.sat.id, "text": "hi"}}))["result"]
        self.assertTrue(denied["isError"])
        other = (await self.rpc(key, "tools/call", {"name": "get_star", "arguments": {"star_id": self.other.id}}))["result"]
        self.assertTrue(other["isError"])
        self.assertIn("403", other["content"][0]["text"])
        bad = (await self.rpc(key, "tools/call", {"name": "create_task", "arguments": {"star_id": self.star.id}}))["result"]
        self.assertTrue(bad["isError"])
        self.assertIn("title", bad["content"][0]["text"])
        unknown = await self.rpc(key, "nope/method")
        self.assertEqual(unknown["error"]["code"], -32601)

    async def test_refresh_rotates_keys_and_revoking_cuts_access(self):
        client_id, tokens = await self.connect_mcp()
        listed = (await self.client.get("/agents", headers=self.alice)).json()
        self.assertEqual([g["name"] for g in listed], ["ChatGPT"])
        r = await self.client.post("/mcp/oauth/token", data={"grant_type": "refresh_token",
                                                             "refresh_token": tokens["refresh_token"],
                                                             "client_id": client_id})
        self.assertEqual(r.status_code, 200, r.text)
        fresh = r.json()
        self.assertNotEqual(fresh["access_token"], tokens["access_token"])
        old = await self.client.post("/mcp", headers={"Authorization": f"Bearer {tokens['access_token']}"},
                                     json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
        self.assertEqual(old.status_code, 401)
        reuse = await self.client.post("/mcp/oauth/token", data={"grant_type": "refresh_token",
                                                                 "refresh_token": tokens["refresh_token"]})
        self.assertEqual(reuse.json()["error"], "invalid_grant")
        self.assertEqual((await self.rpc(fresh["access_token"], "ping"))["result"], {})

        await self.client.delete(f"/agents/{listed[0]['id']}", headers=self.alice)
        gone = await self.client.post("/mcp", headers={"Authorization": f"Bearer {fresh['access_token']}"},
                                      json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
        self.assertEqual(gone.status_code, 401)
        refresh = await self.client.post("/mcp/oauth/token", data={"grant_type": "refresh_token",
                                                                   "refresh_token": fresh["refresh_token"]})
        self.assertEqual(refresh.json()["error"], "invalid_grant")

    async def test_batch_requests_are_answered_together(self):
        _, tokens = await self.connect_mcp()
        r = await self.client.post("/mcp", headers={"Authorization": f"Bearer {tokens['access_token']}"},
                                   content=json.dumps([{"jsonrpc": "2.0", "id": 1, "method": "ping"},
                                                       {"jsonrpc": "2.0", "method": "notifications/initialized"},
                                                       {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}]))
        self.assertEqual([a["id"] for a in r.json()], [1, 2])

