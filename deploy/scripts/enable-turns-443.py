#!/usr/bin/env python3
"""TURN по TLS на 443 (turns:turn.quazar-msg.ru:443) на общем хосте с одним системным nginx.

Зачем: UDP и порт 3478 режут VPN, корпоративные и некоторые мобильные сети, а 443 с TLS выглядит
как обычный HTTPS и проходит почти везде.

Как: 443 занимают сайты (Quazar, Padma, mispring), поэтому nginx на 443 сначала читает имя сервера
из TLS-приветствия (stream + ssl_preread, сам TLS не трогает):
  turn.quazar-msg.ru → 127.0.0.1:5349 — nginx снимает TLS сертификатом turn.… и шлёт TCP в coturn :3478;
  всё остальное      → 127.0.0.1:8443 — те же сайты, что раньше; адрес клиента передаётся PROXY-протоколом
                        и восстанавливается (real_ip_header proxy_protocol), логи и X-Real-IP прежние.

Запуск на сервере (один раз; повторный запуск ничего не ломает):
  cd /opt/quazar && sudo python3 deploy/scripts/enable-turns-443.py
Откат к конфигу nginx до первого запуска:
  sudo python3 deploy/scripts/enable-turns-443.py --rollback

Перед запуском: A-запись turn.quazar-msg.ru → IP сервера. Скрипт сам получает сертификат,
делает копию /etc/nginx, проверяет `nginx -t`, после перезапуска открывает каждый сайт и coturn
через новый 443 — если сайт не открылся, возвращает прежний конфиг.
"""
from __future__ import annotations

import argparse
import glob
import os
import re
import shutil
import socket
import ssl
import struct
import subprocess
import sys
import tarfile
import time
from pathlib import Path

MARK = "quazar-turns"
DEFAULT_DOMAIN = "turn.quazar-msg.ru"

LISTEN = re.compile(r"^(?P<indent>\s*)listen\s+(?P<args>[^;#]+);(?P<tail>.*)$")
SERVER_OPEN = re.compile(r"^\s*server\s*\{")


def _code(line: str) -> str:
    """Строка без комментария (кавычки с # в nginx-конфигах сайтов не встречаются)."""
    return line.split("#", 1)[0]


def _is_443(addr: str, port: int = 443) -> tuple[bool, bool]:
    """(слушает TCP-порт port, это IPv6). Адрес — первый аргумент listen."""
    if addr == str(port):
        return True, False
    if addr.startswith("["):
        return addr.endswith(f"]:{port}"), True
    return addr.endswith(f":{port}"), False


def rewrite_listens(text: str, backend: str, port: int = 443) -> tuple[str, list[str], bool]:
    """listen 443 → listen <backend> … proxy_protocol. Возвращает (текст, server_name изменённых
    блоков, был ли IPv6 на 443). В каждом server-блоке остаётся один listen (иначе дубль адреса),
    остальные 443 закомментированы с меткой; default_server переносится на оставшийся."""
    lines = text.split("\n")
    blocks: list[dict] = []  # {"listens": [(index, params, v6)], "names": [...]}
    stack: list[dict | None] = []
    had_v6 = False
    for i, line in enumerate(lines):
        code = _code(line)
        current = next((b for b in reversed(stack) if b is not None), None)
        m = LISTEN.match(line)
        if m and current is not None and MARK not in line:
            parts = m.group("args").split()
            ok, v6 = _is_443(parts[0], port)
            if ok and "quic" not in parts[1:]:
                current["listens"].append((i, parts[1:], v6))
                had_v6 |= v6
        names = re.match(r"^\s*server_name\s+([^;]+);", code)
        if names and current is not None:
            current["names"] += names.group(1).split()
        opens, closes = code.count("{"), code.count("}")
        if opens:
            block = {"listens": [], "names": []} if SERVER_OPEN.match(code) else None
            if block is not None:
                blocks.append(block)
            stack.append(block)
            stack.extend([None] * (opens - 1))
        for _ in range(closes):
            if stack:
                stack.pop()
    changed_names: list[str] = []
    for block in blocks:
        if not block["listens"]:
            continue
        changed_names += block["names"]
        first, *rest = block["listens"]
        index, params, _ = first
        keep = [p for p in params if not p.startswith("ipv6only")]
        if any("default_server" in p for _, p, _ in rest) and "default_server" not in keep:
            keep.append("default_server")
        if "proxy_protocol" not in keep:
            keep.append("proxy_protocol")
        indent = LISTEN.match(lines[index]).group("indent")
        was = lines[index].strip()
        lines[index] = f"{indent}listen {backend} {' '.join(keep)}; # {MARK}: было «{was}»"
        for index, _, _ in rest:
            line = lines[index]
            indent = LISTEN.match(line).group("indent")
            lines[index] = f"{indent}# {MARK}: {port} теперь у stream — {line.strip()}"
    return "\n".join(lines), changed_names, had_v6


def active_443(text: str, port: int = 443) -> list[str]:
    """Оставшиеся listen на TCP 443 (не quic) — после переделки их быть не должно."""
    found = []
    for line in text.split("\n"):
        m = LISTEN.match(_code(line) + ";") if "listen" in _code(line) else None
        if not m:
            continue
        parts = m.group("args").split()
        ok, _ = _is_443(parts[0], port)
        if ok and "quic" not in parts[1:]:
            found.append(line.strip())
    return found


def stream_conf(domain: str, cert_dir: str, backend: str, tls_port: int, coturn: str, v6: bool, port: int = 443) -> str:
    v6_line = f"    listen [::]:{port};\n" if v6 else ""
    return f"""# {MARK}: сгенерировано deploy/scripts/enable-turns-443.py — не правьте руками.
# TLS на {port} делим по имени сервера (SNI): {domain} → coturn, остальное → сайты.
map $ssl_preread_server_name $quazar_443_upstream {{
    {domain}  127.0.0.1:{tls_port};
    default  {backend};
}}

server {{
    listen {port};
{v6_line}    ssl_preread on;
    proxy_pass $quazar_443_upstream;
    # Адрес клиента — сайтам (real_ip_header proxy_protocol) и TLS-части TURN.
    proxy_protocol on;
    proxy_connect_timeout 5s;
    # Сквозное соединение: WebSocket и долгие загрузки держит HTTP-уровень, здесь не обрываем.
    proxy_timeout 24h;
}}

# TURN по TLS: снимаем TLS и отдаём coturn обычный TCP (TURN over TCP на {coturn}).
server {{
    listen 127.0.0.1:{tls_port} ssl proxy_protocol;
    ssl_certificate     {cert_dir}/fullchain.pem;
    ssl_certificate_key {cert_dir}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:quazar_turns:1m;
    proxy_pass {coturn};
    proxy_connect_timeout 5s;
    # Клиент обновляет выделение раз в несколько минут; молчание дольше часа — соединение мёртвое.
    proxy_timeout 1h;
}}
"""


REALIP_CONF = f"""# {MARK}: адрес клиента приходит от stream на 443 PROXY-протоколом (см. streams-enabled/quazar-443.conf).
set_real_ip_from 127.0.0.1;
real_ip_header proxy_protocol;
"""

STREAM_INCLUDE = f"""
# {MARK}: TLS на 443 делится по имени сервера — см. deploy/scripts/enable-turns-443.py
stream {{
    include {{streams}}/*.conf;
}}
"""


def acme_site(domain: str, webroot: str) -> str:
    return f"""# {MARK}: только выпуск и продление сертификата {domain} (HTTP-01).
server {{
    listen 80;
    listen [::]:80;
    server_name {domain};

    location /.well-known/acme-challenge/ {{
        root {webroot};
    }}

    location / {{
        return 404;
    }}
}}
"""


def stun_over_tls(domain: str, host: str = "127.0.0.1", port: int = 443, cafile: str | None = None) -> bool:
    """STUN Binding Request через TLS с SNI turn.… — ответ coturn значит, что вся цепочка работает."""
    context = ssl.create_default_context(cafile=cafile)
    request = struct.pack("!HHI12s", 0x0001, 0, 0x2112A442, os.urandom(12))
    with socket.create_connection((host, port), timeout=5) as raw:
        with context.wrap_socket(raw, server_hostname=domain) as tls:
            tls.sendall(request)
            head = tls.recv(20)
    return len(head) >= 8 and struct.unpack("!HHI", head[:8])[0] == 0x0101 and struct.unpack("!HHI", head[:8])[2] == 0x2112A442


def site_answers(name: str, host: str = "127.0.0.1", port: int = 443) -> str | None:
    """Код ответа сайта через новый 443 или None (не открылся)."""
    try:
        out = subprocess.run(
            ["curl", "-ksS", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "10",
             "--resolve", f"{name}:{port}:{host}", f"https://{name}:{port}/"],
            capture_output=True, text=True,
        )
    except FileNotFoundError:
        return "curl?"
    code = out.stdout.strip()
    return code if code and code != "000" and not code.startswith("5") else None


def run(cmd: list[str], **kw) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


class Host:
    def __init__(self, args):
        self.nginx_dir = Path(args.nginx_dir)
        self.nginx = args.nginx_cmd.split()
        self.restart = args.restart_cmd.split()
        self.backups = Path(args.backup_dir)
        self.args = args

    def test(self) -> subprocess.CompletedProcess:
        return run(self.nginx + ["-t"])

    def backup(self) -> Path:
        self.backups.mkdir(parents=True, exist_ok=True)
        path = self.backups / f"nginx-before-turns-{time.strftime('%Y%m%d-%H%M%S')}.tgz"
        with tarfile.open(path, "w:gz") as tar:
            tar.add(self.nginx_dir, arcname=self.nginx_dir.name)
        return path

    def first_backup(self) -> Path | None:
        found = sorted(self.backups.glob("nginx-before-turns-*.tgz"))
        return found[0] if found else None

    def restore(self, path: Path) -> None:
        aside = self.nginx_dir.with_name(f"{self.nginx_dir.name}.turns-undone-{time.strftime('%Y%m%d-%H%M%S')}")
        shutil.move(str(self.nginx_dir), aside)
        with tarfile.open(path) as tar:
            # Ссылки sites-enabled → /etc/nginx/sites-available абсолютные: фильтр «data» их не пустит.
            if hasattr(tarfile, "tar_filter"):
                tar.extractall(self.nginx_dir.parent, filter="tar")
            else:
                tar.extractall(self.nginx_dir.parent)
        print(f"==> Конфиг nginx возвращён из {path} (снятый лежит в {aside})")

    def restart_nginx(self) -> bool:
        done = run(self.restart)
        if done.returncode:
            print(done.stderr, file=sys.stderr)
        return done.returncode == 0

    def site_files(self) -> list[Path]:
        files = []
        for pattern in ("sites-enabled/*", "conf.d/*.conf"):
            for p in sorted(self.nginx_dir.glob(pattern)):
                real = p.resolve()
                if real.is_file() and real not in files:
                    files.append(real)
        return files


def check_modules(host: Host) -> str | None:
    info = run(host.nginx + ["-V"])
    flags = info.stderr + info.stdout
    if "--with-stream_ssl_preread_module" not in flags:
        return "nginx собран без stream_ssl_preread — нужен пакет nginx из Ubuntu/Debian или nginx.org"
    if "--with-stream=dynamic" in flags:
        loaded = any("ngx_stream_module" in Path(f).read_text(errors="ignore")
                     for f in glob.glob(str(host.nginx_dir / "modules-enabled" / "*")))
        main = (host.nginx_dir / "nginx.conf").read_text()
        if not loaded and "ngx_stream_module" not in main:
            return "модуль stream не подключён: sudo apt install libnginx-mod-stream"
    elif "--with-stream" not in flags:
        return "nginx собран без модуля stream"
    return None


def ensure_cert(host: Host, domain: str) -> str | None:
    """Выпустить сертификат turn.… через HTTP-01, если его ещё нет. Ошибка — текст."""
    live = Path(host.args.letsencrypt_dir) / "live" / domain
    if (live / "fullchain.pem").exists():
        return None
    if host.args.no_certbot:
        return f"нет сертификата {live}/fullchain.pem (запуск с --no-certbot)"
    try:
        ours = socket.gethostbyname(domain)
        site = socket.gethostbyname(host.args.site_domain)
    except OSError as err:
        return f"имя {domain} не находится в DNS ({err}). Создайте A-запись {domain} → IP сервера"
    if ours != site:
        return f"{domain} указывает на {ours}, а {host.args.site_domain} — на {site}. Поправьте A-запись"
    available = host.nginx_dir / "sites-available" / domain
    enabled = host.nginx_dir / "sites-enabled" / domain
    if not available.exists():
        available.write_text(acme_site(domain, host.args.webroot))
    if not enabled.exists():
        enabled.symlink_to(available)
    checked = host.test()
    if checked.returncode:
        return "nginx -t не прошёл после добавления сайта для сертификата:\n" + checked.stderr
    run(["systemctl", "reload", "nginx"])
    issued = run(["certbot", "certonly", "--webroot", "-w", host.args.webroot, "-d", domain,
                  "--non-interactive", "--agree-tos", "--keep-until-expiring",
                  "--register-unsafely-without-email", "--deploy-hook", "systemctl reload nginx"])
    if issued.returncode or not (live / "fullchain.pem").exists():
        return "certbot не выдал сертификат:\n" + issued.stdout + issued.stderr
    return None


def add_turns_url(env_file: Path, url: str) -> str:
    """Дописать turns-адрес в WEBRTC_TURN_URLS (.env.prod); секреты не печатаем."""
    if not env_file.exists():
        return f"нет {env_file} — добавьте {url} в WEBRTC_TURN_URLS вручную"
    text = env_file.read_text()
    m = re.search(r"^WEBRTC_TURN_URLS=(.*)$", text, flags=re.M)
    if not m:
        return f"в {env_file} нет WEBRTC_TURN_URLS — TURN не настроен (docs/WEBRTC-TURN.md)"
    urls = [u.strip() for u in m.group(1).strip().strip('"').split(",") if u.strip()]
    if url in urls:
        return "уже есть"
    urls.append(url)
    env_file.write_text(text[: m.start()] + "WEBRTC_TURN_URLS=" + ",".join(urls) + text[m.end():])
    return "добавлен"


def enable(host: Host) -> int:
    a = host.args
    problem = check_modules(host)
    if problem:
        print(f"==> Стоп: {problem}", file=sys.stderr)
        return 1
    main_path = host.nginx_dir / "nginx.conf"
    main = main_path.read_text()
    streams = host.nginx_dir / "streams-enabled"
    if re.search(r"^\s*stream\s*\{", main, flags=re.M) and MARK not in main:
        print(f"==> Стоп: в {main_path} уже есть свой блок stream — добавьте в него "
              f"«include {streams}/*.conf;» и запустите снова", file=sys.stderr)
        return 1
    if not re.search(r"include\s+\S*conf\.d/\*\.conf", main):
        print(f"==> Стоп: {main_path} не подключает conf.d/*.conf — некуда положить real_ip", file=sys.stderr)
        return 1

    problem = ensure_cert(host, a.domain)
    if problem:
        print(f"==> Стоп: {problem}", file=sys.stderr)
        return 1

    # Сначала считаем всё в памяти: какие сайты на 443 и что ответят до переделки.
    planned: dict[Path, str] = {}
    names: list[str] = []
    had_v6 = False
    for path in host.site_files():
        before = path.read_text()
        after, changed, v6 = rewrite_listens(before, a.backend, a.port)
        if after != before:
            planned[path] = after
            names += changed
            had_v6 |= v6
    rerun = not planned and (streams / "quazar-443.conf").exists()
    if rerun:
        # Повторный запуск: сайты уже на 8443 — берём их имена оттуда же.
        for path in host.site_files():
            text = path.read_text()
            if a.backend in text:
                names += [n for group in re.findall(r"^\s*server_name\s+([^;]+);", text, flags=re.M) for n in group.split()]
        had_v6 = "[::]:" in (streams / "quazar-443.conf").read_text()
    elif not planned:
        print("==> Стоп: не нашёл ни одного сайта на 443", file=sys.stderr)
        return 1
    outside = [str(p) for p in planned if host.nginx_dir.resolve() not in p.resolve().parents]
    if outside:
        print("==> Стоп: эти конфиги лежат вне " + str(host.nginx_dir) + " — копия и откат их не вернут:\n  "
              + "\n  ".join(outside) + "\n  Перенесите их в sites-available или поправьте listen вручную.", file=sys.stderr)
        return 1
    sites = sorted({n for n in names if n != "_" and "*" not in n and not n.startswith("~") and "." in n})
    answered = {name: site_answers(name, port=a.port) for name in sites}
    for path, text in planned.items():
        if "$server_port" in text:
            print(f"    Внимание: {path} использует $server_port — теперь там 8443, а не 443")

    backup = host.backup()
    print(f"==> Копия конфига nginx: {backup}")
    for path, text in planned.items():
        path.write_text(text)
        print(f"    {path}: {a.port} → {a.backend} (proxy_protocol)")
    leftovers = [f"{p}: {line}" for p in [*host.site_files(), main_path] for line in active_443(p.read_text(), a.port)]
    if leftovers:
        host.restore(backup)
        print("==> Стоп: остались listen 443, которые скрипт не понял:\n  " + "\n  ".join(leftovers), file=sys.stderr)
        return 1

    (host.nginx_dir / "conf.d" / "quazar-proxy-protocol.conf").write_text(REALIP_CONF)
    streams.mkdir(exist_ok=True)
    cert_dir = str(Path(a.letsencrypt_dir) / "live" / a.domain)
    (streams / "quazar-443.conf").write_text(
        stream_conf(a.domain, cert_dir, a.backend, a.tls_port, a.coturn, had_v6, a.port))
    if MARK not in main:
        main_path.write_text(main.rstrip("\n") + "\n" + STREAM_INCLUDE.replace("{streams}", str(streams)))

    checked = host.test()
    if checked.returncode:
        host.restore(backup)
        print("==> Стоп: nginx -t не прошёл, всё возвращено:\n" + checked.stderr, file=sys.stderr)
        return 1
    print("==> nginx -t: OK. Перезапускаю nginx (443 переходит к stream; пауза ~1 с)")
    if not host.restart_nginx():
        host.restore(backup)
        host.restart_nginx()
        print("==> Стоп: nginx не перезапустился, конфиг возвращён", file=sys.stderr)
        return 1
    time.sleep(1)

    broken = []
    for name in sites:
        code = site_answers(name, port=a.port)
        print(f"    https://{name}/ → {code or 'НЕ ОТКРЫЛСЯ'}" + ("" if answered[name] else " (и до переделки не открывался)"))
        if code is None and answered[name]:
            broken.append(name)
    if broken:
        host.restore(backup)
        host.restart_nginx()
        print(f"==> Стоп: не открылись {', '.join(broken)} — вернул прежний nginx", file=sys.stderr)
        return 1

    try:
        turn_ok = stun_over_tls(a.domain, port=a.port, cafile=a.cafile)
    except OSError as err:
        turn_ok = False
        print(f"    TURN по TLS: {err}")
    print(f"    turns:{a.domain}:{a.port} → coturn: {'отвечает' if turn_ok else 'НЕ ОТВЕЧАЕТ (запущен ли coturn?)'}")

    url = f"turns:{a.domain}:{a.port}?transport=tcp"
    print(f"==> {a.env_file}: {url} — {add_turns_url(Path(a.env_file), url)}")
    print("==> Готово. Чтобы backend раздал новый адрес клиентам:\n"
          "    docker compose -f docker-compose.prod.yml --env-file .env.prod up -d backend")
    return 0 if turn_ok else 2


def rollback(host: Host) -> int:
    first = host.first_backup()
    if not first:
        print("==> Нет копии nginx-before-turns-*.tgz — откатывать нечего", file=sys.stderr)
        return 1
    host.restore(first)
    checked = host.test()
    if checked.returncode:
        print(checked.stderr, file=sys.stderr)
        return 1
    ok = host.restart_nginx()
    print("==> nginx перезапущен со старым конфигом" if ok else "==> nginx не перезапустился")
    print("    Уберите turns:… из WEBRTC_TURN_URLS в .env.prod и перезапустите backend.")
    return 0 if ok else 1


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--rollback", action="store_true", help="вернуть nginx к копии до первого запуска")
    p.add_argument("--domain", default=DEFAULT_DOMAIN)
    p.add_argument("--site-domain", default="quazar-msg.ru", help="с его IP сверяем A-запись turn.…")
    p.add_argument("--port", type=int, default=443)
    p.add_argument("--backend", default="127.0.0.1:8443", help="куда переезжают сайты")
    p.add_argument("--tls-port", type=int, default=5349, help="локальный порт TLS-части TURN")
    p.add_argument("--coturn", default="127.0.0.1:3478")
    p.add_argument("--nginx-dir", default="/etc/nginx")
    p.add_argument("--nginx-cmd", default="nginx")
    p.add_argument("--restart-cmd", default="systemctl restart nginx")
    p.add_argument("--backup-dir", default="/root")
    p.add_argument("--letsencrypt-dir", default="/etc/letsencrypt")
    p.add_argument("--webroot", default="/var/www/html")
    p.add_argument("--no-certbot", action="store_true")
    p.add_argument("--cafile", default=None, help="для проверки TURN с самоподписанным сертификатом (тесты)")
    p.add_argument("--env-file", default=str(Path(__file__).resolve().parents[2] / ".env.prod"))
    args = p.parse_args(argv)
    host = Host(args)
    return rollback(host) if args.rollback else enable(host)


if __name__ == "__main__":
    sys.exit(main())
