"""deploy/scripts/enable-turns-443.py: переделка listen 443 под stream и соседние скрипты деплоя."""
import importlib.util
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[2] / "deploy" / "scripts"


def load(name: str):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


turns = load("enable-turns-443")
www = load("ensure-www-redirect-nginx")

CERTBOT_SITE = """server {
    listen 80;
    listen [::]:80;
    server_name quazar-msg.ru www.quazar-msg.ru;
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl http2; # managed by Certbot
    listen [::]:443 ssl http2 ipv6only=on; # managed by Certbot
    server_name quazar-msg.ru www.quazar-msg.ru;
    location /api/ {
        if ($request_method = OPTIONS) { return 204; }
        proxy_pass http://127.0.0.1:8002/;
    }
    listen 443 quic;
}
"""


class RewriteListens(unittest.TestCase):
    def test_moves_https_to_backend_and_keeps_one_listen_per_server(self):
        text, names, v6 = turns.rewrite_listens(CERTBOT_SITE, "127.0.0.1:8443")
        self.assertIn("listen 127.0.0.1:8443 ssl http2 proxy_protocol; # quazar-turns: было «listen 443 ssl http2; # managed by Certbot»", text)
        self.assertIn("# quazar-turns: 443 теперь у stream — listen [::]:443 ssl http2 ipv6only=on;", text)
        self.assertIn("    listen 80;\n    listen [::]:80;", text)
        self.assertIn("listen 443 quic;", text, "HTTP/3 — это UDP, stream его не занимает")
        self.assertEqual(names, ["quazar-msg.ru", "www.quazar-msg.ru"])
        self.assertTrue(v6)
        self.assertEqual(turns.active_443(text), [])
        self.assertEqual(turns.rewrite_listens(text, "127.0.0.1:8443")[0], text, "повторный запуск ничего не меняет")

    def test_default_server_from_the_ipv6_line_is_kept(self):
        site = "server {\n  listen [::]:443 ssl default_server;\n  listen 443 ssl;\n  server_name _;\n}\n"
        text, names, _ = turns.rewrite_listens(site, "127.0.0.1:8443")
        self.assertIn("listen 127.0.0.1:8443 ssl default_server proxy_protocol;", text)
        self.assertEqual(text.count("listen 127.0.0.1:8443"), 1)
        self.assertEqual(names, ["_"])

    def test_leftover_detection_and_specific_addresses(self):
        site = "server {\n  listen 176.108.246.144:443 ssl;\n  server_name a.ru;\n}\n"
        self.assertEqual(turns.active_443(site), ["listen 176.108.246.144:443 ssl;"])
        text, _, v6 = turns.rewrite_listens(site, "127.0.0.1:8443")
        self.assertEqual(turns.active_443(text), [])
        self.assertFalse(v6)

    def test_stream_config_routes_turn_by_name(self):
        conf = turns.stream_conf("turn.quazar-msg.ru", "/etc/letsencrypt/live/turn.quazar-msg.ru",
                                 "127.0.0.1:8443", 5349, "127.0.0.1:3478", v6=True)
        self.assertIn("turn.quazar-msg.ru  127.0.0.1:5349;", conf)
        self.assertIn("default  127.0.0.1:8443;", conf)
        self.assertIn("listen [::]:443;", conf)
        self.assertIn("listen 127.0.0.1:5349 ssl proxy_protocol;", conf)
        self.assertIn("proxy_pass 127.0.0.1:3478;", conf)


class TurnsUrl(unittest.TestCase):
    def test_appends_once_and_keeps_other_lines(self):
        with tempfile.TemporaryDirectory() as tmp:
            env = Path(tmp) / ".env.prod"
            env.write_text("A=1\nWEBRTC_TURN_URLS=turn:quazar-msg.ru:3478?transport=udp\nWEBRTC_TURN_CREDENTIAL=s\n")
            url = "turns:turn.quazar-msg.ru:443?transport=tcp"
            self.assertEqual(turns.add_turns_url(env, url), "добавлен")
            self.assertEqual(turns.add_turns_url(env, url), "уже есть")
            self.assertEqual(env.read_text(), "A=1\nWEBRTC_TURN_URLS=turn:quazar-msg.ru:3478?transport=udp,"
                             f"{url}\nWEBRTC_TURN_CREDENTIAL=s\n")
            env.write_text("A=1\n")
            self.assertIn("нет WEBRTC_TURN_URLS", turns.add_turns_url(env, url))


class WwwRedirectAfterMove(unittest.TestCase):
    def test_finds_https_block_on_8443(self):
        moved, _, _ = turns.rewrite_listens(CERTBOT_SITE.replace("    listen 443 quic;\n", ""), "127.0.0.1:8443")
        start, end = www.https_block(moved)
        self.assertIn("127.0.0.1:8443", moved[start:end])
        self.assertIn(www.MARK, www.updated(moved))


if __name__ == "__main__":
    unittest.main()
