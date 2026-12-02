"""Идемпотентно: www.quazar-msg.ru → quazar-msg.ru (301) на общем nginx-хосте.

У www и адреса без www у браузера разные хранилища: вошли на одном — на другом снова просит
вход (так терялись входы). Правим живой конфиг (его меняли certbot и ensure-desktop-updates-nginx),
проверяем `nginx -t`, при ошибке возвращаем прежний.
"""
from pathlib import Path
import subprocess

SITE = Path("/etc/nginx/sites-available/quazar-msg.ru")
MARK = "if ($host = www.quazar-msg.ru)"
BLOCK = """    # Один адрес сайта: у www своё хранилище браузера, вход там не виден.
    if ($host = www.quazar-msg.ru) {
        return 301 https://quazar-msg.ru$request_uri;
    }

"""


def updated(text):
    if MARK in text:
        if "return 301 https://quazar-msg.ru$request_uri;" not in text:
            raise ValueError("Unexpected www redirect")
        return text
    # Первая location в HTTPS-блоке: маршрут обновлений, если он уже есть, иначе API.
    for anchor in ("    # Quazar desktop update feed\n", "    location /api/ {"):
        if text.count(anchor) == 1:
            return text.replace(anchor, BLOCK + anchor, 1)
    raise ValueError("Expected one HTTPS API location")


if __name__ == "__main__" and SITE.exists():
    before = SITE.read_text()
    after = updated(before)
    if after != before:
        SITE.with_name(SITE.name + ".before-www-redirect").write_text(before)
        SITE.write_text(after)
        checked = subprocess.run(["nginx", "-t"], capture_output=True, text=True)
        if checked.returncode:
            SITE.write_text(before)
            raise SystemExit(checked.stderr)
        subprocess.run(["systemctl", "reload", "nginx"], check=True)
        print("nginx www redirect enabled")
    else:
        print("nginx www redirect already configured")
