"""Идемпотентно: www.quazar-msg.ru → quazar-msg.ru (301) на общем nginx-хосте.

У www и адреса без www у браузера разные хранилища: вошли на одном — на другом снова просит
вход (так терялись входы). Правим живой конфиг (его меняли certbot и ensure-desktop-updates-nginx),
проверяем `nginx -t`, при ошибке возвращаем прежний.

Деплой из-за этого скрипта не останавливается: непонятный конфиг — предупреждение и выход 0.
Своё правило узнаём только по метке MARK: в HTTP-блоке certbot держит похожее
`if ($host = www.quazar-msg.ru) { return 301 https://$host… }` — это его переход на HTTPS, не наше.
"""
from pathlib import Path
import re
import subprocess
import sys

SITE = Path("/etc/nginx/sites-available/quazar-msg.ru")
MARK = "# quazar: www -> quazar-msg.ru"
BLOCK = f"""    {MARK} (у www своё хранилище браузера, вход там не виден)
    if ($host = www.quazar-msg.ru) {{
        return 301 https://quazar-msg.ru$request_uri;
    }}

"""


def https_block(text):
    """Границы server-блока, где слушают 443: (начало, конец) или None.
    После enable-turns-443.py сайт слушает 127.0.0.1:8443 (443 — у stream)."""
    found = re.search(r"listen\s+(?:443|127\.0\.0\.1:8443)\b", text)
    if not found:
        return None
    at = found.start()
    start = text.rfind("server {", 0, at)
    if start < 0:
        return None
    depth = 0
    for i in range(start, len(text)):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                return start, i + 1
    return None


def updated(text):
    if MARK in text:
        return text
    bounds = https_block(text)
    if not bounds:
        raise ValueError("HTTPS server block not found")
    start, end = bounds
    block = text[start:end]
    # Первая location в HTTPS-блоке: маршрут обновлений, если он уже есть, иначе API.
    for anchor in ("    # Quazar desktop update feed\n", "    location /api/ {"):
        if block.count(anchor) == 1:
            return text[:start] + block.replace(anchor, BLOCK + anchor, 1) + text[end:]
    raise ValueError("Expected one HTTPS API location")


if __name__ == "__main__" and SITE.exists():
    before = SITE.read_text()
    try:
        after = updated(before)
    except ValueError as err:
        print(f"==> WARN: www redirect not added: {err}", file=sys.stderr)
        raise SystemExit(0)
    if after != before:
        SITE.with_name(SITE.name + ".before-www-redirect").write_text(before)
        SITE.write_text(after)
        checked = subprocess.run(["nginx", "-t"], capture_output=True, text=True)
        if checked.returncode:
            SITE.write_text(before)
            print(f"==> WARN: www redirect rolled back, nginx -t failed:\n{checked.stderr}", file=sys.stderr)
            raise SystemExit(0)
        subprocess.run(["systemctl", "reload", "nginx"], check=True)
        print("nginx www redirect enabled")
    else:
        print("nginx www redirect already configured")
