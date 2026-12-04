"""deploy/scripts/install-n8n.py: как сайт n8n встаёт рядом с Quazar в host nginx."""
import ast
import importlib.util
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "deploy" / "scripts" / "install-n8n.py"
spec = importlib.util.spec_from_file_location("install_n8n", SCRIPT)
n8n = importlib.util.module_from_spec(spec)
spec.loader.exec_module(n8n)

# Сайт Quazar после enable-turns-443.py (443 у stream, сайты на 8443 с proxy_protocol).
SPLIT_SITE = """server {
    if ($host = www.quazar-msg.ru) { return 301 https://$host$request_uri; } # managed by Certbot
    listen 80;
    listen [::]:80;
    server_name quazar-msg.ru www.quazar-msg.ru;
}

server {
    listen 127.0.0.1:8443 ssl http2 default_server proxy_protocol; # quazar-turns: было «listen 443 ssl http2; # managed by Certbot»
    # quazar-turns: 443 теперь у stream — listen [::]:443 ssl http2 ipv6only=on;
    server_name quazar-msg.ru www.quazar-msg.ru;
    location / { return 200; }
}
"""

# До enable-turns-443.py — обычный сайт certbot на 443.
PLAIN_SITE = """server {
    listen 443 ssl http2; # managed by Certbot
    listen [::]:443 ssl http2 ipv6only=on; # managed by Certbot
    server_name quazar-msg.ru www.quazar-msg.ru;
}
"""

PADMA = """server {
    listen 127.0.0.1:8443 ssl proxy_protocol;
    server_name padma.ru;
}
"""


class Listens(unittest.TestCase):
    def test_copies_the_split_listen_without_socket_options(self):
        listens = n8n.find_site_listens({"padma": PADMA, "quazar": SPLIT_SITE}, "quazar-msg.ru")
        self.assertEqual(listens, ["127.0.0.1:8443 ssl http2 proxy_protocol"])

    def test_plain_443_keeps_both_addresses(self):
        self.assertEqual(n8n.find_site_listens({"q": PLAIN_SITE}, "quazar-msg.ru"), ["443 ssl http2", "[::]:443 ssl http2"])

    def test_no_https_block_means_stop(self):
        self.assertEqual(n8n.find_site_listens({"q": "server {\n listen 80;\n server_name quazar-msg.ru;\n}\n"}, "quazar-msg.ru"), [])
        self.assertEqual(n8n.find_site_listens({"p": PADMA}, "quazar-msg.ru"), [])


class Files(unittest.TestCase):
    def test_site_proxies_to_local_n8n_with_websocket(self):
        site = n8n.full_site("n8n.quazar-msg.ru", "/var/www/html", ["127.0.0.1:8443 ssl http2 proxy_protocol"],
                             "/etc/letsencrypt/live/n8n.quazar-msg.ru", 5678, "/etc/letsencrypt/options-ssl-nginx.conf")
        self.assertTrue(site.startswith("# quazar-n8n"))
        self.assertIn("listen 127.0.0.1:8443 ssl http2 proxy_protocol;", site)
        self.assertNotIn("default_server", site)
        self.assertIn("location /.well-known/acme-challenge/", site, "продление сертификата идёт по HTTP")
        self.assertIn("return 301 https://$host$request_uri;", site)
        self.assertIn("proxy_pass http://127.0.0.1:5678;", site)
        self.assertIn("proxy_set_header Upgrade $http_upgrade;", site)
        self.assertIn("include /etc/letsencrypt/options-ssl-nginx.conf;", site)
        self.assertNotIn("include", n8n.full_site("d", "/w", ["443 ssl"], "/c", 5678, None))

    def test_compose_listens_only_locally_and_keeps_data_on_hdd(self):
        compose = n8n.compose_file("n8nio/n8n:3.4.4", "n8n.quazar-msg.ru", 5678, "/srv/hdd/n8n", "1g", "Europe/Moscow")
        self.assertIn('- "127.0.0.1:5678:5678"', compose)
        self.assertIn("- /srv/hdd/n8n:/home/node/.n8n", compose)
        self.assertIn("WEBHOOK_URL: https://n8n.quazar-msg.ru/", compose)
        self.assertIn("mem_limit: 1g", compose)
        self.assertIn("name: n8n", compose, "свой compose-проект, не quazar")

    def test_encryption_key_survives_reruns(self):
        first = n8n.env_file(None)
        self.assertRegex(first, r"N8N_ENCRYPTION_KEY=[0-9a-f]{64}\n")
        self.assertEqual(n8n.env_file(first), first)
        self.assertNotEqual(n8n.env_file(None), first)
        # Старый файл без ключа — ключ появится.
        self.assertIn("N8N_ENCRYPTION_KEY=", n8n.env_file("FOO=1\n"))

    def test_meminfo_in_megabytes(self):
        self.assertEqual(n8n.meminfo("MemTotal:        4028500 kB\nMemAvailable:    1520000 kB\n"),
                         {"MemTotal": 3934, "MemAvailable": 1484})

    def test_runs_on_prod_python_3_10(self):
        ast.parse(SCRIPT.read_text(), feature_version=(3, 10))


if __name__ == "__main__":
    unittest.main()
