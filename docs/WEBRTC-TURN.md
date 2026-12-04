# WebRTC TURN (часть 1) — звонки за NAT / мобильный интернет

Без **TURN** многие звонки между телефоном и домашним Wi‑Fi не устанавливаются: браузер не может пробить symmetric NAT.  
**STUN** (публичный Google) уже включён по умолчанию; для продакшена нужен **свой TURN** на `quazar-msg.ru`.

## Что добавлено в проект

| Компонент | Назначение |
|-----------|------------|
| `coturn` в `docker-compose.prod.yml` (profile `turn`) | relay‑сервер UDP/TCP :3478 |
| `deploy/coturn/turnserver.conf` | генерируется на сервере, не в git |
| `WEBRTC_*` в `.env.prod` | те же логин/пароль отдаёт API `/api/calls/ice-servers` |
| `deploy/scripts/setup-turn-secrets.sh` | однократно дописать секреты в `.env.prod` |
| `deploy/scripts/render-turn-config.sh` | собрать конфиг coturn из `.env.prod` |

## Однократная настройка на сервере

SSH на VM, каталог `/opt/quazar`:

```bash
cd /opt/quazar
git pull origin main

# если ещё нет TURN-переменных:
bash deploy/scripts/setup-turn-secrets.sh

nano .env.prod
# обязательно: TURN_EXTERNAL_IP=176.x.x.x   (публичный IPv4 этой VM)
```

Сгенерировать конфиг и поднять coturn:

```bash
bash deploy/scripts/render-turn-config.sh
docker compose -f docker-compose.prod.yml --env-file .env.prod --profile turn up -d --build
```

Открыть порты в firewall (пример UFW):

```bash
sudo ufw allow 3478/tcp
sudo ufw allow 3478/udp
sudo ufw allow 49152:49252/udp
```

Перезапустить backend, чтобы подхватил `WEBRTC_*`:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d backend
```

Автодеплой из GitHub (`remote-deploy.sh`) сам включает profile `turn`, если в `.env.prod` задан непустой `WEBRTC_TURN_CREDENTIAL`.

## Проверка

1. Войти в мессенджер, DevTools → Network → запрос `GET /api/calls/ice-servers` (с Authorization).  
   В ответе должны быть `iceServers` с **TURN** (`username` / `credential`), не только STUN.

2. Два пользователя: один с **мобильного LTE**, другой с Wi‑Fi → аудиозвонок 1:1.  
   Если без TURN «висит на Соединение…», с TURN обычно переходит в «Разговор».

3. На сервере: `docker compose -f docker-compose.prod.yml --env-file .env.prod logs coturn --tail 50`  
   при звонке должны появляться allocation/session записи.

## Переменные `.env.prod`

| Переменная | Пример |
|------------|--------|
| `TURN_EXTERNAL_IP` | публичный IPv4 VM |
| `TURN_REALM` | `quazar-msg.ru` (по умолчанию = `DOMAIN`) |
| `WEBRTC_STUN_URLS` | `stun:quazar-msg.ru:3478,stun:stun.l.google.com:19302` |
| `WEBRTC_TURN_URLS` | `turn:quazar-msg.ru:3478?transport=udp,turn:quazar-msg.ru:3478?transport=tcp` |
| `WEBRTC_TURN_USERNAME` | `quazar` |
| `WEBRTC_TURN_CREDENTIAL` | длинный секрет (`openssl rand -hex 24`) |

**Не коммитьте** `.env.prod` и `deploy/coturn/turnserver.conf`.

## TURN по TLS на 443 (turns:turn.quazar-msg.ru:443)

Зачем: UDP и порт 3478 режут VPN, корпоративные и часть мобильных сетей. TLS на 443 выглядит как
обычный HTTPS и проходит почти везде; браузер сам выберет его, если UDP не прошёл.

Как устроено: 443 на общем хосте занят сайтами (Quazar, Padma, mispring), поэтому на 443 сначала читаем
имя сервера из TLS-приветствия, сам TLS не трогая. Делит nginx (`stream` + `ssl_preread`; в Ubuntu 22.04
модуль приходит пакетом `libnginx-mod-stream`, в `nginx -V` его не видно — скрипт спрашивает сам nginx
через `nginx -t`). Если nginx `ssl_preread` не понимает, скрипт отдаёт 443 haproxy (`sudo apt install haproxy`).
На quazar-msg.ru с 4 декабря 2026 делит nginx:

| Имя (SNI) | Куда |
|-----------|------|
| `turn.quazar-msg.ru` | `127.0.0.1:5349` — nginx снимает TLS и отдаёт coturn обычный TCP на `:3478` |
| всё остальное | `127.0.0.1:8443` — те же сайты; адрес клиента приходит PROXY-протоколом (`real_ip_header proxy_protocol`), в логах и `X-Real-IP` он прежний |

Всё делает `deploy/scripts/enable-turns-443.py` (копия `/etc/nginx` в `/root/nginx-before-turns-*.tgz`
и `haproxy.cfg` рядом, свой блок в `haproxy.cfg` между `# BEGIN/END quazar-turns`,
`nginx -t`, проверка каждого сайта и coturn после перезапуска; сайт не открылся — сам возвращает прежний nginx).
Повторный запуск безопасен. `remote-deploy.sh` и `ensure-www-redirect-nginx.py` понимают сайт и на 443, и на 8443.

Однократно:

1. DNS: A-запись `turn.quazar-msg.ru` → тот же IP, что у `quazar-msg.ru`.
2. Пакет: `sudo apt install libnginx-mod-stream` (haproxy нужен, только если скрипт попросит).
3. На сервере:
   ```bash
   cd /opt/quazar
   sudo python3 deploy/scripts/enable-turns-443.py
   docker compose -f docker-compose.prod.yml --env-file .env.prod up -d backend
   ```
   Скрипт сам выпустит сертификат `turn.quazar-msg.ru` (certbot, HTTP-01; продление перезагружает nginx)
   и допишет `turns:turn.quazar-msg.ru:443?transport=tcp` в `WEBRTC_TURN_URLS`.
4. Откат: `sudo python3 deploy/scripts/enable-turns-443.py --rollback` (останавливает haproxy, возвращает
   его конфиг и nginx на 443), затем убрать `turns:…` из
   `WEBRTC_TURN_URLS` и перезапустить backend.

Проверка: в `GET /api/calls/ice-servers` есть `turns:turn.quazar-msg.ru:443?transport=tcp`; в
`chrome://webrtc-internals` у звонка за VPN выбранный кандидат `relay` с `relayProtocol: tls`.

### Адрес coturn внутри Docker

coturn работает в своей сети `turn` с постоянным адресом `192.168.247.2`, в конфиге —
`external-ip=<публичный>/192.168.247.2`. По этой паре coturn узнаёт свой публичный адрес среди адресов
собеседников и пересылает пакеты внутри себя. Без неё звонок, где TURN нужен обоим (оба за VPN или за
строгим NAT), не соединяется: облачный NAT не разворачивает пакеты с сервера на его же публичный IP.
Проверено на стенде: без пары — тайм-аут, с парой — соединение.
Подсеть `192.168.247.0/29` не должна пересекаться с другими сетями хоста (`docker network ls`, `ip -4 addr`).

## Дальше

- **Временные TURN‑credentials** (REST API coturn) вместо статического пароля  
- Push на входящий звонок (часть 2)
