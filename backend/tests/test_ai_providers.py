"""ИИ-провайдеры в «Чёрная дыра → Настройки сервера»: выбор моделей, ключи (зашифрованы, наружу —
только «…a1b2»), окружение как запасной вариант, проверка. Нужна PostgreSQL (TEST_DATABASE_URL)."""

import json
from unittest import mock

import httpx
from fastapi import FastAPI
from sqlalchemy import select, update

from app.api import admin
from app.core import ai_providers, recap_drafts, transcription
from app.core.config import settings
from app.core.database import get_db
from app.core.security import create_access_token
from app.models.server_settings import ServerSettings
from app.models.user import User
from tests.stars_base import StarsTestBase

ACCOUNT = "a" * 32
OTHER_ACCOUNT = "b" * 32
SPEECH = {"provider": "cloudflare", "model": "@cf/openai/whisper-large-v3-turbo"}
CHAT = {"provider": "cloudflare", "model": "@cf/openai/gpt-oss-120b"}


class AiProvidersTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        async with self.Session() as db:
            await db.execute(update(User).where(User.username == "carol").values(is_superuser=True))
            await db.commit()
        patcher = mock.patch.multiple(settings, CLOUDFLARE_ACCOUNT_ID=ACCOUNT, CLOUDFLARE_API_TOKEN="env-token-0123456789abcd",
                                      CLOUDFLARE_ASR_MODEL=SPEECH["model"], CLOUDFLARE_RECAP_MODEL=CHAT["model"])
        patcher.start()
        self.addCleanup(patcher.stop)
        ai_providers.set_stored(None)
        self.addCleanup(ai_providers.set_stored, None)
        app = FastAPI()
        app.include_router(admin.router)

        async def database():
            async with self.Session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    def headers(self, name="carol"):
        return {"Authorization": f"Bearer {create_access_token(self.users[name].id)}"}

    async def ai(self):
        return (await self.client.get("/admin/settings", headers=self.headers())).json()["ai"]

    async def save(self, token=None, account=ACCOUNT, speech=SPEECH, chat=CHAT, user="carol"):
        return await self.client.put("/admin/settings/ai", headers=self.headers(user), json={
            "cloudflare": {"account_id": account, "api_token": token}, "speech": speech, "chat": chat})

    async def test_environment_until_saved_then_the_panel_wins(self):
        out = await self.ai()
        self.assertEqual(out["source"], "env")
        self.assertEqual(out["cloudflare"], {"account_id": ACCOUNT, "token_hint": "…abcd", "token_unreadable": False})
        self.assertTrue(out["speech"]["ready"] and out["chat"]["ready"])
        self.assertEqual(out["speech"]["options"], [{**SPEECH, "label": "Cloudflare Workers AI · Whisper large v3 turbo"}])

        # Только владельцы ресурса; модели — только из списка; Account ID и ключ — по формату.
        self.assertEqual((await self.save(user="alice")).status_code, 404)
        self.assertEqual((await self.save(chat={"provider": "cloudflare", "model": "@cf/evil/model"})).status_code, 422)
        self.assertEqual((await self.save(chat={"provider": "openai", "model": "gpt"})).status_code, 422)
        self.assertEqual((await self.save(account="../../evil")).status_code, 422)
        self.assertEqual((await self.save(token="нет такого ключа")).status_code, 422)

        # Первое сохранение без ключа забирает ключ из окружения — в базе он только зашифрованный.
        saved = (await self.save(account=OTHER_ACCOUNT)).json()
        self.assertEqual((saved["source"], saved["cloudflare"]["account_id"], saved["cloudflare"]["token_hint"]),
                         ("server", OTHER_ACCOUNT, "…abcd"))
        async with self.Session() as db:
            stored = await db.scalar(select(ServerSettings.ai).where(ServerSettings.id == 1))
        self.assertNotIn("env-token", json.dumps(stored))
        # Окружение больше не главное: убрали ключ оттуда — всё работает.
        with mock.patch.object(settings, "CLOUDFLARE_API_TOKEN", ""):
            self.assertTrue(transcription.configured() and recap_drafts.configured())

        # Новый ключ — в подсказке его хвост; пустое поле при следующем сохранении ключ не стирает.
        self.assertEqual((await self.save(token="panel-token-0123456789wxyz", account=OTHER_ACCOUNT)).json()["cloudflare"]["token_hint"], "…wxyz")
        self.assertEqual((await self.save(account=OTHER_ACCOUNT)).json()["cloudflare"]["token_hint"], "…wxyz")
        # После перезапуска — то же самое из базы.
        ai_providers.set_stored(None)
        async with self.Session() as db:
            await ai_providers.load(db)
        self.assertEqual(ai_providers.cloudflare_keys(), ai_providers.CloudflareKeys(OTHER_ACCOUNT, "panel-token-0123456789wxyz"))

    async def test_requests_go_with_the_saved_account_and_key(self):
        await self.save(account=OTHER_ACCOUNT, token="panel-token-0123456789wxyz")
        seen = []

        def reply(request):
            seen.append((str(request.url), request.headers["authorization"], json.loads(request.content)))
            return httpx.Response(200, json={"success": True, "result": {"response": "готово"}})

        self.assertEqual(await recap_drafts.ask_model("s", "u", transport=httpx.MockTransport(reply)), "готово")
        url, auth, body = seen[0]
        self.assertEqual(url, f"https://api.cloudflare.com/client/v4/accounts/{OTHER_ACCOUNT}/ai/run/{CHAT['model']}")
        self.assertEqual(auth, "Bearer panel-token-0123456789wxyz")
        self.assertEqual(body["messages"], [{"role": "system", "content": "s"}, {"role": "user", "content": "u"}])

        # Проверка из панели: модель отвечает — время и начало ответа; распознавание — секунда тишины.
        seconds, text = await ai_providers.check_chat(transport=httpx.MockTransport(reply))
        self.assertEqual(text, "готово")
        self.assertGreaterEqual(seconds, 0)

        def heard(request):
            seen.append(json.loads(request.content))
            return httpx.Response(200, json={"success": True, "result": {"text": ""}})

        with mock.patch.object(ai_providers, "_silence_flac", return_value=b"fLaC"):
            await ai_providers.check_speech(transport=httpx.MockTransport(heard))
        self.assertEqual((seen[-1]["language"], seen[-1]["audio"]), ("ru", "ZkxhQw=="))

        # Ошибки провайдера — без подробностей и без ключа.
        def fail(request):
            return httpx.Response(500, text="secret upstream details panel-token")

        with self.assertRaises(Exception) as ctx:
            await ai_providers.check_chat(transport=httpx.MockTransport(fail))
        self.assertNotIn("panel-token", str(getattr(ctx.exception, "detail", ctx.exception)))

    async def test_a_key_sealed_with_another_jwt_secret_must_be_entered_again(self):
        await self.save(token="panel-token-0123456789wxyz")
        with mock.patch.object(settings, "JWT_SECRET", "another-secret"):
            out = await self.ai()
            self.assertEqual((out["cloudflare"]["token_hint"], out["cloudflare"]["token_unreadable"]), (None, True))
            self.assertFalse(out["speech"]["ready"] or out["chat"]["ready"])
            self.assertFalse(transcription.configured())
            check = await self.client.post("/admin/settings/ai/check", headers=self.headers(), json={"kind": "chat"})
            self.assertEqual(check.status_code, 409)
