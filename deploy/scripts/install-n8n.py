#!/usr/bin/env python3
"""n8n на сервере Quazar: отдельный контейнер и сайт n8n.quazar-msg.ru рядом с Quazar.

Запуск на сервере (Ubuntu 22.04, python3 3.10):
    sudo python3 /tmp/install-n8n.py            # поставить или обновить
    sudo python3 /tmp/install-n8n.py --rollback # убрать сайт и остановить контейнер (данные остаются)

Что делает:
  1. Проверяет, ничего не меняя: root, docker и docker compose, HDD смонтирован, память и место,
     A-запись n8n.… совпадает с quazar-msg.ru, порт 5678 свободен, как сайты слушают HTTPS
     (после enable-turns-443.py — 127.0.0.1:8443 с proxy_protocol). Скачивает образ.
  2. Данные n8n — на HDD (/srv/hdd/n8n), compose и .env с ключом шифрования — /opt/n8n.
     Контейнер слушает только 127.0.0.1:5678, память ограничена.
  3. Сертификат Let's Encrypt через HTTP-01 (как у turn.…), затем сайт n8n в nginx
     с той же строкой listen, что у quazar-msg.ru.
  4. Проверяет, что n8n отвечает по HTTPS под своим именем, а quazar-msg.ru — как раньше.
     Не отвечает — сайт убирается, контейнер останавливается.

Quazar и его деплой это не трогает: свой каталог, свой compose-проект, свой файл сайта.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import shlex
import shutil
import socket
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

MARK = "quazar-n8n"
DEFAULT_DOMAIN = "n8n.quazar-msg.ru"
DEFAULT_IMAGE = "n8nio/n8n:3.4.4"
NODE_UID = 1000  # пользователь node в образе n8n


# ---------- чистые функции (покрыты тестами) ----------

def _strip_comment(line: str) -> str:
    return line.split("#", 1)[0].strip()


def https_listens(site: str) -> list[str]:
    """Строки listen HTTPS-блока сайта, без default_server и опций сокета — их можно повторить
    в соседнем server{} на том же адресе. Пусто — сайт не слушает HTTPS."""
    out: list[str] = []
    for raw in site.splitlines():
        code = _strip_comment(raw)
        m = re.match(r"listen\s+([^;]+);", code)
        if not m:
            continue
        parts = m.group(1).split()
        addr, opts = parts[0], parts[1:]
        if "ssl" not in opts:
            continue
        keep = [o for o in opts if o in ("ssl", "http2", "proxy_protocol")]
        line = " ".join([addr] + keep)
        if line not in out:
            out.append(line)
    return out


def find_site_listens(sites: dict[str, str], site_domain: str) -> list[str]:
    """Как слушает HTTPS сайт site_domain (по файлам sites-enabled)."""
    for text in sites.values():
        for block in re.split(r"(?m)^\s*server\s*\{", text)[1:]:
            names = re.search(r"server_name\s+([^;]+);", block)
            if names and site_domain in names.group(1).split():
                listens = https_listens(block)
                if listens:
                    return listens
    return []


def acme_site(domain: str, webroot: str, http_port: int = 80) -> str:
    return f"""# {MARK}: только выпуск и продление сертификата {domain} (HTTP-01).
server {{
    listen {http_port};
    listen [::]:{http_port};
    server_name {domain};

    location /.well-known/acme-challenge/ {{
        root {webroot};
    }}

    location / {{
        return 404;
    }}
}}
"""


def full_site(domain: str, webroot: str, listens: list[str], cert_dir: str, port: int, ssl_options: str | None,
              http_port: int = 80) -> str:
    listen_lines = "\n".join(f"    listen {l};" for l in listens)
    options = f"\n    include {ssl_options};" if ssl_options else ""
    return f"""# {MARK}: n8n — deploy/scripts/install-n8n.py. Файл перезаписывается при повторном запуске.
server {{
    listen {http_port};
    listen [::]:{http_port};
    server_name {domain};

    location /.well-known/acme-challenge/ {{
        root {webroot};
    }}

    location / {{
        return 301 https://$host$request_uri;
    }}
}}

server {{
{listen_lines}
    server_name {domain};

    ssl_certificate     {cert_dir}/fullchain.pem;
    ssl_certificate_key {cert_dir}/privkey.pem;{options}

    client_max_body_size 32m;

    location / {{
        proxy_pass http://127.0.0.1:{port};
        proxy_http_version 1.1;
        # Редактор n8n держит WebSocket/SSE: Upgrade пропускаем, ответы не буферизуем.
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $http_connection;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }}
}}
"""


def compose_file(image: str, domain: str, port: int, data: str, memory: str, timezone: str) -> str:
    return f"""# {MARK}: ставит и обновляет deploy/scripts/install-n8n.py. Ключ шифрования — в .env рядом.
name: n8n
services:
  n8n:
    image: {image}
    restart: unless-stopped
    ports:
      - "127.0.0.1:{port}:5678"
    env_file: .env
    environment:
      N8N_HOST: {domain}
      N8N_PORT: "5678"
      N8N_PROTOCOL: https
      WEBHOOK_URL: https://{domain}/
      N8N_PROXY_HOPS: "1"
      GENERIC_TIMEZONE: {timezone}
      TZ: {timezone}
      N8N_DIAGNOSTICS_ENABLED: "false"
      EXECUTIONS_DATA_PRUNE: "true"
      EXECUTIONS_DATA_MAX_AGE: "336"
    volumes:
      - {data}:/home/node/.n8n
    mem_limit: {memory}
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
"""


def env_file(existing: str | None) -> str:
    """.env с ключом шифрования: при повторном запуске ключ не меняется (иначе пропадут учётные данные)."""
    if existing:
        m = re.search(r"^N8N_ENCRYPTION_KEY=(\S+)$", existing, flags=re.M)
        if m:
            return existing if existing.endswith("\n") else existing + "\n"
    key = secrets.token_hex(32)
    return f"# {MARK}: без этого ключа n8n не расшифрует сохранённые учётные данные — храните копию.\nN8N_ENCRYPTION_KEY={key}\n"


def meminfo(text: str) -> dict[str, int]:
    """/proc/meminfo → МБ."""
    out = {}
    for line in text.splitlines():
        m = re.match(r"(\w+):\s+(\d+) kB", line)
        if m:
            out[m.group(1)] = int(m.group(2)) // 1024
    return out


# ---------- работа с сервером ----------

def run(cmd: list[str], **kw) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


class Host:
    def __init__(self, args: argparse.Namespace):
        self.args = args
        self.nginx_dir = Path(args.nginx_dir)
        self.available = self.nginx_dir / "sites-available" / args.domain
        self.enabled = self.nginx_dir / "sites-enabled" / args.domain
        self.dir = Path(args.dir)
        self.cert_dir = Path(args.letsencrypt_dir) / "live" / args.domain

    def docker(self, *a: str, **kw) -> subprocess.CompletedProcess:
        return run(shlex.split(self.args.docker_cmd) + list(a), **kw)

    def compose(self, *a: str) -> subprocess.CompletedProcess:
        return self.docker("compose", "-f", str(self.dir / "docker-compose.yml"), *a)

    def nginx_test(self) -> subprocess.CompletedProcess:
        return run(shlex.split(self.args.nginx_cmd) + ["-t"])

    def reload(self) -> subprocess.CompletedProcess:
        return run(shlex.split(self.args.reload_cmd))

    def ours(self, path: Path) -> bool:
        try:
            return MARK in path.read_text().splitlines()[0]
        except (OSError, IndexError):
            return False

    def write_site(self, text: str) -> None:
        self.available.parent.mkdir(parents=True, exist_ok=True)
        self.available.write_text(text)
        if not self.enabled.exists():
            self.enabled.symlink_to(self.available)

    def remove_site(self) -> None:
        for path in (self.enabled, self.available):
            if path.is_symlink() or (path.exists() and self.ours(path)):
                path.unlink()

    def sites(self) -> dict[str, str]:
        out = {}
        folder = self.nginx_dir / "sites-enabled"
        for path in sorted(folder.glob("*")) if folder.exists() else []:
            if path.name == self.args.domain:
                continue
            try:
                out[str(path)] = path.read_text()
            except OSError:
                pass
        return out


def answers(name: str, path: str, port: int, cafile: str | None) -> tuple[int | None, str]:
    """HTTPS-запрос к 127.0.0.1:port с именем name (SNI и Host). (код ответа, ошибка)."""
    context = ssl.create_default_context(cafile=cafile)
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=10) as raw:
            with context.wrap_socket(raw, server_hostname=name) as tls:
                tls.sendall(f"GET {path} HTTP/1.1\r\nHost: {name}\r\nConnection: close\r\n\r\n".encode())
                head = tls.recv(4096).decode("latin-1")
        m = re.match(r"HTTP/\d(?:\.\d)? (\d{3})", head)
        return (int(m.group(1)) if m else None), ("" if m else head[:200])
    except (OSError, ssl.SSLError) as err:
        return None, str(err)


def wait_local(port: int, seconds: int) -> bool:
    """n8n поднялся на 127.0.0.1:port (healthz или хотя бы ответ без 5xx)."""
    deadline = time.time() + seconds
    while time.time() < deadline:
        for path in ("/healthz", "/"):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=5) as r:
                    if r.status < 500:
                        return True
            except urllib.error.HTTPError as err:
                if err.code < 500 and path == "/":
                    return True
            except (OSError, ValueError):
                pass
        time.sleep(3)
    return False


def port_busy(port: int) -> bool:
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(("127.0.0.1", port)) == 0


def stop(msg: str, untouched: bool = False) -> int:
    print(f"==> Стоп: {msg}", file=sys.stderr)
    if untouched:
        print("    На сервере ничего не изменено.", file=sys.stderr)
    return 1


def preflight(host: Host) -> tuple[str | None, list[str]]:
    """Проверки без изменений. (ошибка, строки listen)."""
    a = host.args
    if not a.lab and os.geteuid() != 0:
        return "нужен root: sudo python3 " + sys.argv[0], []
    for cmd, what in ((["version", "--format", "{{.Server.Version}}"], "docker"), (["compose", "version"], "docker compose")):
        r = host.docker(*cmd)
        if r.returncode:
            return f"{what} не отвечает: {(r.stderr or r.stdout).strip()[:300]}", []
    if not a.lab:
        if not os.path.ismount(a.data_mount):
            return f"{a.data_mount} не смонтирован — данные n8n легли бы на системный диск", []
        try:
            ours, site = socket.gethostbyname(a.domain), socket.gethostbyname(a.site_domain)
        except OSError as err:
            return f"имя {a.domain} не находится в DNS ({err}). Создайте A-запись {a.domain.split('.')[0]} → IP сервера и подождите", []
        if ours != site:
            return f"{a.domain} указывает на {ours}, а {a.site_domain} — на {site}. Поправьте A-запись", []
    mem = {}
    try:
        mem = meminfo(Path("/proc/meminfo").read_text())
    except OSError:
        pass
    if mem:
        print(f"    Память: всего {mem.get('MemTotal', 0)} МБ, свободно {mem.get('MemAvailable', 0)} МБ")
        if mem.get("MemAvailable", 0) < a.min_free_mb:
            return f"свободно меньше {a.min_free_mb} МБ памяти — n8n потеснил бы Quazar", []
    data_root = Path(a.data)
    probe = data_root if data_root.exists() else data_root.parent
    free_gb = shutil.disk_usage(probe).free / 1024 ** 3
    print(f"    Место под данные ({probe}): свободно {free_gb:.1f} ГБ")
    if free_gb < 2:
        return f"на {probe} меньше 2 ГБ свободно", []
    compose_path = host.dir / "docker-compose.yml"
    running = compose_path.exists() and bool(host.compose("ps", "-q").stdout.strip())
    if port_busy(a.port) and not running:
        return f"порт 127.0.0.1:{a.port} уже занят чем-то другим (--port)", []
    if host.available.exists() and not host.ours(host.available):
        return f"{host.available} уже есть и он не наш — разберитесь вручную", []
    listens = find_site_listens(host.sites(), a.site_domain)
    if not listens:
        return f"не нашёл HTTPS-блок {a.site_domain} в {host.nginx_dir}/sites-enabled — не знаю, как слушать", []
    print(f"    HTTPS слушаем так же, как {a.site_domain}: " + "; ".join(listens))
    checked = host.nginx_test()
    if checked.returncode:
        return "nginx -t не проходит ещё до изменений — сначала почините nginx:\n" + checked.stderr, []
    print(f"==> Скачиваю образ {a.image} (может занять пару минут)")
    pulled = host.docker("pull", a.image)
    if pulled.returncode:
        return f"образ {a.image} не скачался: {(pulled.stderr or pulled.stdout).strip()[-400:]}", []
    return None, listens


def ensure_cert(host: Host) -> str | None:
    a = host.args
    if (host.cert_dir / "fullchain.pem").exists():
        print(f"    Сертификат {a.domain} уже есть")
        return None
    if not host.available.exists():
        host.write_site(acme_site(a.domain, a.webroot, a.http_port))
        checked = host.nginx_test()
        if checked.returncode:
            host.remove_site()
            return "nginx -t не прошёл с сайтом для сертификата:\n" + checked.stderr
        host.reload()
    print(f"==> Выпускаю сертификат {a.domain}")
    issued = run(shlex.split(a.certbot_cmd) + ["certonly", "--webroot", "-w", a.webroot, "-d", a.domain,
                 "--non-interactive", "--agree-tos", "--keep-until-expiring",
                 "--register-unsafely-without-email", "--deploy-hook", a.reload_cmd])
    if issued.returncode or not (host.cert_dir / "fullchain.pem").exists():
        return "certbot не выдал сертификат:\n" + (issued.stdout + issued.stderr)[-1500:]
    return None


def install(host: Host) -> int:
    a = host.args
    print(f"==> Проверки ({a.domain})")
    err, listens = preflight(host)
    if err:
        return stop(err, untouched=True)
    site_before, why = answers(a.site_domain, "/", a.https_port, a.cafile)
    print(f"    {a.site_domain} сейчас отвечает: {site_before or why}")

    print("==> Данные и контейнер")
    data = Path(a.data)
    data.mkdir(parents=True, exist_ok=True)
    if not a.lab:
        os.chown(data, NODE_UID, NODE_UID)
    os.chmod(data, 0o700)
    host.dir.mkdir(parents=True, exist_ok=True)
    env_path = host.dir / ".env"
    old_env = env_path.read_text() if env_path.exists() else None
    env_path.write_text(env_file(old_env))
    os.chmod(env_path, 0o600)
    (host.dir / "docker-compose.yml").write_text(compose_file(a.image, a.domain, a.port, str(data), a.memory, a.timezone))
    up = host.compose("up", "-d")
    if up.returncode:
        return stop("docker compose up не прошёл: " + (up.stderr or up.stdout)[-800:] + "\n    Сайт ещё не добавлен — достаточно разобраться с контейнером.")
    if not wait_local(a.port, a.start_timeout):
        logs = host.compose("logs", "--tail", "30").stdout
        host.compose("down")
        return stop(f"n8n не ответил на 127.0.0.1:{a.port} за {a.start_timeout} с — контейнер остановлен. Последние строки лога:\n{logs}")
    print(f"    n8n отвечает на 127.0.0.1:{a.port}")

    had_site = host.available.exists()
    err = ensure_cert(host)
    if err:
        if not had_site:
            host.remove_site()
            host.reload()
        host.compose("down")
        return stop(err + "\n    Контейнер остановлен, сайт для сертификата убран.")

    print("==> Сайт в nginx")
    ssl_options = str(Path(a.letsencrypt_dir) / "options-ssl-nginx.conf")
    host.write_site(full_site(a.domain, a.webroot, listens, str(host.cert_dir), a.port,
                              ssl_options if Path(ssl_options).exists() else None, a.http_port))
    checked = host.nginx_test()
    if checked.returncode:
        host.remove_site()
        host.reload()
        host.compose("down")
        return stop("nginx -t не прошёл с сайтом n8n — сайт убран, контейнер остановлен:\n" + checked.stderr)
    host.reload()
    time.sleep(1)

    print("==> Проверка снаружи (через 443 этого сервера)")
    code, why = answers(a.domain, "/healthz", a.https_port, a.cafile)
    site_after, why_site = answers(a.site_domain, "/", a.https_port, a.cafile)
    broken_site = site_before is not None and site_after is None
    if code is None or code >= 500 or broken_site:
        host.remove_site()
        host.reload()
        host.compose("down")
        detail = why or f"код {code}"
        if broken_site:
            detail += f"; {a.site_domain} перестал отвечать ({why_site})"
        return stop(f"{a.domain} не отвечает по HTTPS ({detail}). Сайт убран, контейнер остановлен.")
    print(f"    https://{a.domain}/healthz → {code}; {a.site_domain} → {site_after}")
    print(f"""
==> Готово: https://{a.domain}
    Откройте адрес СЕЙЧАС и создайте аккаунт владельца: пока его нет, страницу настройки
    может открыть любой, кто зайдёт первым.
    Данные: {data}. Ключ шифрования: {env_path} — сохраните копию в надёжном месте.
    Обновить n8n: поменять версию — sudo python3 {sys.argv[0]} --image n8nio/n8n:<версия>.
    Убрать: sudo python3 {sys.argv[0]} --rollback (данные и ключ остаются).""")
    return 0


def rollback(host: Host) -> int:
    print(f"==> Убираю сайт {host.args.domain} и останавливаю n8n (данные остаются)")
    host.remove_site()
    checked = host.nginx_test()
    if checked.returncode:
        print("    Внимание: nginx -t не проходит:\n" + checked.stderr, file=sys.stderr)
    else:
        host.reload()
    if (host.dir / "docker-compose.yml").exists():
        down = host.compose("down")
        print("    Контейнер остановлен" if not down.returncode else "    docker compose down: " + down.stderr[-300:])
    print(f"    Данные: {host.args.data}, ключ: {host.dir / '.env'} — не тронуты.")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--rollback", action="store_true", help="убрать сайт и остановить контейнер (данные остаются)")
    p.add_argument("--domain", default=DEFAULT_DOMAIN)
    p.add_argument("--site-domain", default="quazar-msg.ru", help="с него берём listen и сверяем IP в DNS")
    p.add_argument("--image", default=DEFAULT_IMAGE)
    p.add_argument("--port", type=int, default=5678, help="локальный порт n8n (127.0.0.1)")
    p.add_argument("--memory", default="1g", help="лимит памяти контейнера")
    p.add_argument("--timezone", default="Europe/Moscow")
    p.add_argument("--dir", default="/opt/n8n")
    p.add_argument("--data", default="/srv/hdd/n8n")
    p.add_argument("--data-mount", default="/srv/hdd")
    p.add_argument("--min-free-mb", type=int, default=500)
    p.add_argument("--start-timeout", type=int, default=180)
    p.add_argument("--https-port", type=int, default=443, help="куда стучимся для проверки")
    p.add_argument("--http-port", type=int, default=80, help="порт HTTP для сертификата и редиректа")
    p.add_argument("--nginx-dir", default="/etc/nginx")
    p.add_argument("--nginx-cmd", default="nginx")
    p.add_argument("--reload-cmd", default="systemctl reload nginx")
    p.add_argument("--letsencrypt-dir", default="/etc/letsencrypt")
    p.add_argument("--webroot", default="/var/www/html")
    p.add_argument("--certbot-cmd", default="certbot")
    p.add_argument("--docker-cmd", default="docker")
    p.add_argument("--cafile", default=None, help="для проверки с самоподписанным сертификатом (стенд)")
    p.add_argument("--lab", action="store_true", help="стенд: без root, DNS, HDD и chown")
    args = p.parse_args(argv)
    host = Host(args)
    return rollback(host) if args.rollback else install(host)


if __name__ == "__main__":
    sys.exit(main())
