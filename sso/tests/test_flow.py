"""Шлюз Б24 → OIDC целиком: OWUI → /authorize → Б24 (подменён) → /bitrix24/callback → /token → /userinfo.

Запуск из sso/: python -m unittest discover -s tests
"""

import base64
import hashlib
import os
import tempfile
import unittest
from urllib.parse import parse_qs, urlsplit

_tmp = tempfile.mkdtemp()
os.environ.update({
    "SSO_ISSUER": "https://quazar.test/sso",
    "SSO_BITRIX24_PORTAL": "https://company.bitrix24.ru/",
    "SSO_BITRIX24_CLIENT_ID": "local.app",
    "SSO_BITRIX24_CLIENT_SECRET": "b24-secret",
    "SSO_OWUI_CLIENT_ID": "owui",
    "SSO_OWUI_CLIENT_SECRET": "owui-secret",
    "SSO_OWUI_REDIRECT_URIS": "https://ai.test/oauth/oidc/callback",
    "SSO_REDIS_URL": "",
    "SSO_SIGNING_KEY_FILE": os.path.join(_tmp, "key.pem"),
})

import httpx  # noqa: E402
import jwt  # noqa: E402

from app import bitrix24, main  # noqa: E402
from app.store import MemoryStore  # noqa: E402

REDIRECT = "https://ai.test/oauth/oidc/callback"
EMPLOYEE = {
    "ID": "5287", "ACTIVE": True, "NAME": "Анна", "LAST_NAME": "Петрова",
    "EMAIL": "Anna@Company.ru", "UF_DEPARTMENT": [12], "PERSONAL_MOBILE": "+79990000000",
}


class FakeBitrix:
    """Портал Б24 и oauth.bitrix.info: код «good» меняется на токен, user.current отдаёт профиль."""

    def __init__(self, profile=None, endpoint="https://company.bitrix24.ru/rest/"):
        self.profile = dict(EMPLOYEE if profile is None else profile)
        self.endpoint = endpoint
        self.token_calls = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.host == "oauth.bitrix.info":
            params = dict(request.url.params)
            self.token_calls.append(params)
            if params.get("code") != "good" or params.get("client_secret") != "b24-secret":
                return httpx.Response(400, json={"error": "invalid_grant"})
            return httpx.Response(200, json={"access_token": "b24-token", "client_endpoint": self.endpoint})
        if request.url.host == "company.bitrix24.ru" and request.url.path == "/rest/user.current":
            return httpx.Response(200, json={"result": self.profile})
        return httpx.Response(404)


def basic(client_id="owui", secret="owui-secret"):
    return "Basic " + base64.b64encode(f"{client_id}:{secret}".encode()).decode()


class FlowTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        main.store = MemoryStore()
        self.b24 = FakeBitrix()
        bitrix24.transport = httpx.MockTransport(self.b24.handler)
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="https://quazar.test")

    async def asyncTearDown(self):
        await self.http.aclose()
        bitrix24.transport = None

    async def start(self, **extra):
        params = {"client_id": "owui", "redirect_uri": REDIRECT, "response_type": "code",
                  "scope": "openid email profile", "state": "owui-state", "nonce": "n-1", **extra}
        resp = await self.http.get("/authorize", params=params)
        self.assertEqual(resp.status_code, 302, resp.text)
        to = urlsplit(resp.headers["location"])
        self.assertEqual(to.hostname, "company.bitrix24.ru")
        self.assertEqual(to.path, "/oauth/authorize/")
        q = parse_qs(to.query)
        self.assertEqual(q["redirect_uri"], ["https://quazar.test/sso/bitrix24/callback"])
        self.assertEqual(q["client_id"], ["local.app"])
        return q["state"][0]

    async def callback(self, state, code="good"):
        return await self.http.get("/bitrix24/callback", params={"code": code, "state": state,
                                                                  "domain": "company.bitrix24.ru"})

    async def sign_in(self, **extra):
        resp = await self.callback(await self.start(**extra))
        self.assertEqual(resp.status_code, 302, resp.text)
        back = urlsplit(resp.headers["location"])
        self.assertEqual(f"{back.scheme}://{back.netloc}{back.path}", REDIRECT)
        q = parse_qs(back.query)
        self.assertEqual(q["state"], ["owui-state"])
        return q["code"][0]

    async def exchange(self, code, auth=None, **extra):
        data = {"grant_type": "authorization_code", "code": code, "redirect_uri": REDIRECT, **extra}
        return await self.http.post("/token", data=data, headers={"Authorization": auth or basic()})

    async def test_discovery_and_jwks(self):
        meta = (await self.http.get("/.well-known/openid-configuration")).json()
        self.assertEqual(meta["issuer"], "https://quazar.test/sso")
        self.assertEqual(meta["authorization_endpoint"], "https://quazar.test/sso/authorize")
        self.assertEqual(meta["jwks_uri"], "https://quazar.test/sso/jwks")
        keys = (await self.http.get("/jwks")).json()["keys"]
        self.assertEqual(len(keys), 1)
        self.assertEqual(keys[0]["alg"], "RS256")
        self.assertNotIn("d", keys[0])

    async def test_full_sign_in_gives_verifiable_id_token_with_bitrix_id(self):
        resp = await self.exchange(await self.sign_in())
        self.assertEqual(resp.status_code, 200, resp.text)
        body = resp.json()
        self.assertEqual(body["token_type"], "Bearer")
        jwk = (await self.http.get("/jwks")).json()["keys"][0]
        key = jwt.PyJWK(jwk).key
        claims = jwt.decode(body["id_token"], key, algorithms=["RS256"], audience="owui",
                            issuer="https://quazar.test/sso")
        self.assertEqual(claims["sub"], "5287")
        self.assertEqual(claims["email"], "anna@company.ru")
        self.assertEqual(claims["name"], "Анна Петрова")
        self.assertEqual(claims["nonce"], "n-1")
        self.assertEqual(jwt.get_unverified_header(body["id_token"])["kid"], jwk["kid"])

        info = await self.http.get("/userinfo", headers={"Authorization": f"Bearer {body['access_token']}"})
        self.assertEqual(info.status_code, 200)
        self.assertEqual(info.json()["sub"], "5287")
        self.assertEqual(info.json()["email"], "anna@company.ru")

    async def test_client_secret_post_works_too(self):
        code = await self.sign_in()
        resp = await self.http.post("/token", data={
            "grant_type": "authorization_code", "code": code, "redirect_uri": REDIRECT,
            "client_id": "owui", "client_secret": "owui-secret"})
        self.assertEqual(resp.status_code, 200, resp.text)

    async def test_wrong_secret_is_rejected(self):
        resp = await self.exchange(await self.sign_in(), auth=basic(secret="nope"))
        self.assertEqual(resp.status_code, 401)
        self.assertEqual(resp.json(), {"error": "invalid_client"})

    async def test_code_is_single_use_and_replay_revokes_token(self):
        code = await self.sign_in()
        first = await self.exchange(code)
        self.assertEqual(first.status_code, 200)
        again = await self.exchange(code)
        self.assertEqual(again.json(), {"error": "invalid_grant"})
        info = await self.http.get("/userinfo", headers={"Authorization": f"Bearer {first.json()['access_token']}"})
        self.assertEqual(info.status_code, 401)

    async def test_redirect_uri_must_match_on_exchange(self):
        resp = await self.exchange(await self.sign_in(), redirect_uri="https://ai.test/other")
        self.assertEqual(resp.json(), {"error": "invalid_grant"})

    async def test_pkce_is_checked_when_used(self):
        verifier = "v" * 50
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        code = await self.sign_in(code_challenge=challenge, code_challenge_method="S256")
        self.assertEqual((await self.exchange(code, code_verifier="w" * 50)).status_code, 400)
        code = await self.sign_in(code_challenge=challenge, code_challenge_method="S256")
        self.assertEqual((await self.exchange(code, code_verifier=verifier)).status_code, 200)

    async def test_unknown_redirect_uri_is_not_followed(self):
        resp = await self.http.get("/authorize", params={
            "client_id": "owui", "redirect_uri": "https://evil.test/cb", "response_type": "code", "scope": "openid"})
        self.assertEqual(resp.status_code, 400)
        self.assertNotIn("location", resp.headers)

    async def test_scope_without_openid_goes_back_with_error(self):
        resp = await self.http.get("/authorize", params={
            "client_id": "owui", "redirect_uri": REDIRECT, "response_type": "code", "scope": "email", "state": "s"})
        self.assertEqual(resp.status_code, 302)
        self.assertEqual(parse_qs(urlsplit(resp.headers["location"]).query)["error"], ["invalid_scope"])

    async def test_inactive_extranet_foreign_portal_and_no_email_are_refused(self):
        cases = [
            {**EMPLOYEE, "ACTIVE": False},
            {**EMPLOYEE, "UF_DEPARTMENT": []},
            {**EMPLOYEE, "EMAIL": ""},
        ]
        for profile in cases:
            self.b24.profile = profile
            resp = await self.callback(await self.start())
            self.assertEqual(resp.status_code, 403, profile)
        self.b24.profile = dict(EMPLOYEE)
        self.b24.endpoint = "https://other.bitrix24.ru/rest/"
        self.assertEqual((await self.callback(await self.start())).status_code, 403)

    async def test_bitrix_failure_and_stale_state(self):
        self.assertEqual((await self.callback(await self.start(), code="bad")).status_code, 502)
        self.assertEqual((await self.callback("unknown")).status_code, 400)
        state = await self.start()
        self.assertEqual((await self.callback(state)).status_code, 302)
        self.assertEqual((await self.callback(state)).status_code, 400)  # state одноразовый

    async def test_user_declined_on_portal(self):
        state = await self.start()
        resp = await self.http.get("/bitrix24/callback", params={"error": "access_denied", "state": state})
        q = parse_qs(urlsplit(resp.headers["location"]).query)
        self.assertEqual(q["error"], ["access_denied"])
        self.assertEqual(q["state"], ["owui-state"])

    async def test_introspection_tells_the_client(self):
        token = (await self.exchange(await self.sign_in())).json()["access_token"]
        resp = await self.http.post("/introspect", data={"token": token}, headers={"Authorization": basic()})
        body = resp.json()
        self.assertTrue(body["active"])
        self.assertEqual(body["client_id"], "owui")
        self.assertEqual(body["sub"], "5287")
        resp = await self.http.post("/introspect", data={"token": "nope"}, headers={"Authorization": basic()})
        self.assertEqual(resp.json(), {"active": False})
        resp = await self.http.post("/introspect", data={"token": token})
        self.assertEqual(resp.status_code, 401)

    async def test_secret_goes_only_to_oauth_bitrix_info(self):
        await self.sign_in()
        self.assertEqual(self.b24.token_calls[0]["client_secret"], "b24-secret")


if __name__ == "__main__":
    unittest.main()
