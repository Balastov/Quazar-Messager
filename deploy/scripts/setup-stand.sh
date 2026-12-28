#!/usr/bin/env bash
# Тестовый стенд с нуля на чистом отдельном сервере с Ubuntu (docs/STAND.md):
#   sudo bash setup-stand.sh dev.quazar-msg.ru
#
# Ставит Docker, скачивает ветку dev, создаёт свои секреты, запускает Quazar, получает сертификат,
# заводит тестовые аккаунты и ключ, которым GitHub может только обновить стенд.
# Повторный запуск безопасен: секреты, база и аккаунты остаются прежними.
set -euo pipefail

DOMAIN="${1:-}"
REPO="${STAND_REPO:-https://github.com/Balastov/Quazar-Messager.git}"
DIR=/opt/quazar-stand
STAND_USER=quazar-stand

die() { echo "ОШИБКА: $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }

[[ $EUID -eq 0 ]] || die "запустите через sudo"
[[ "$DOMAIN" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || die "укажите адрес стенда: sudo bash setup-stand.sh dev.quazar-msg.ru"
[[ "$DOMAIN" != quazar-msg.ru && "$DOMAIN" != www.quazar-msg.ru ]] || die "это адрес боевого сайта, для стенда нужен отдельный"
[[ ! -e /opt/quazar ]] || die "на этом сервере уже стоит боевой Quazar (/opt/quazar). Стенду нужен отдельный сервер"

step "Проверяю адрес $DOMAIN"
is_private() { [[ "$1" =~ ^(10\.|127\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.) ]]; }
IP="${STAND_IP:-$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')}"
if [[ -z "$IP" ]] || { [[ -z "${STAND_IP:-}" ]] && is_private "$IP"; }; then
  IP="$(curl -4fsS --max-time 10 https://api.ipify.org)" || die "не удалось узнать внешний адрес; задайте STAND_IP=…"
fi
RESOLVED="$(getent ahostsv4 "$DOMAIN" | awk '{print $1}' | sort -u | tr '\n' ' ' || true)"
[[ " $RESOLVED " == *" $IP "* ]] \
  || die "$DOMAIN указывает на «${RESOLVED% }», а этот сервер — $IP. Поправьте A-запись и запустите ещё раз через 10–30 минут"
if [[ ! -d "$DIR" ]] && command -v ss >/dev/null && ss -Hltn '( sport = :80 or sport = :443 )' | grep -q .; then
  die "порты 80 или 443 уже заняты другим сайтом — нужен чистый сервер"
fi

step "Ставлю Docker"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -yq ca-certificates curl git openssl openssh-client python3 cron
if ! docker compose version >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  # shellcheck disable=SC1091
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -yq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi

# Сборка сайта на 4 ГБ памяти рядом с работающим Quazar: запас на случай пика.
if ! swapon --show --noheadings | grep -q .; then
  step "Добавляю файл подкачки 2 ГБ"
  if fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile; then
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  else
    echo "Не получилось — продолжаю без него"
  fi
fi

step "Скачиваю ветку dev"
id "$STAND_USER" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$STAND_USER"
usermod -aG docker "$STAND_USER"
install -d -o "$STAND_USER" -g "$STAND_USER" "$DIR"
as_stand() { runuser -u "$STAND_USER" -- "$@"; }
[[ -d "$DIR/.git" ]] || as_stand git clone -q --branch dev "$REPO" "$DIR"
cd "$DIR"

if [[ ! -f .env.prod ]]; then
  step "Создаю секреты стенда"
  vapid="$(python3 - <<'PY'
import base64, subprocess
pem = subprocess.run(["openssl", "ecparam", "-name", "prime256v1", "-genkey", "-noout"], check=True, capture_output=True).stdout
der = subprocess.run(["openssl", "ec", "-outform", "DER"], input=pem, check=True, capture_output=True).stdout
b64 = lambda raw: base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
# SEC1: 30 77 02 01 01 04 20 <закрытый ключ, 32 байта> … <открытый, последние 65 байт>.
assert der[5:7] == b"\x04\x20" and der[-65] == 4
print(b64(der[-65:]), b64(der[7:39]))
PY
)"
  ( umask 077
    cat > .env.prod <<EOF
# Тестовый стенд. Создан deploy/scripts/setup-stand.sh. Ключей боевых сервисов (Звонок, Битрикс24,
# Firebase, Cloudflare) здесь нет намеренно: стенд не звонит и не пишет живым людям.
DOMAIN=$DOMAIN
PUBLIC_URL=https://$DOMAIN
CORS_ORIGINS=https://$DOMAIN
POSTGRES_USER=quazar
POSTGRES_DB=quazar
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
VAPID_PUBLIC_KEY=${vapid% *}
VAPID_PRIVATE_KEY=${vapid#* }
STAND_PASSWORD=$(openssl rand -hex 8)
EOF
  )
  bash deploy/scripts/setup-turn-secrets.sh .env.prod >/dev/null
  sed -i "s/^TURN_EXTERNAL_IP=.*/TURN_EXTERNAL_IP=$IP/" .env.prod
  chown "$STAND_USER:$STAND_USER" .env.prod
fi
[[ "$(grep -E '^DOMAIN=' .env.prod | cut -d= -f2-)" == "$DOMAIN" ]] || die "стенд уже настроен на другой адрес, см. $DIR/.env.prod"

step "Настраиваю обновление из GitHub"
# Единственное, что умеет ключ GitHub: поставить на стенд коммит, который уже есть в dev.
cat > /usr/local/bin/quazar-stand-deploy <<EOF
#!/usr/bin/env bash
set -euo pipefail
cd $DIR
exec 9>"\$HOME/deploy.lock"
flock -w 1500 9
git fetch -q origin dev
sha="\${SSH_ORIGINAL_COMMAND:-}"
[[ -n "\$sha" ]] || sha="\$(git rev-parse origin/dev)"
[[ "\$sha" =~ ^[0-9a-f]{40}\$ ]] && git merge-base --is-ancestor "\$sha" origin/dev || { echo "Нужен коммит из dev" >&2; exit 1; }
git checkout -q -B dev "\$sha"
git reset -q --hard "\$sha"
exec bash deploy/scripts/stand-deploy.sh
EOF
chmod 755 /usr/local/bin/quazar-stand-deploy
SSH_DIR="$(getent passwd "$STAND_USER" | cut -d: -f6)/.ssh"
install -d -m 700 -o "$STAND_USER" -g "$STAND_USER" "$SSH_DIR"
KEY=/root/quazar-stand-github-key
[[ -f "$KEY" ]] || ssh-keygen -q -t ed25519 -N '' -C quazar-stand-github -f "$KEY"
echo "restrict,command=\"/usr/local/bin/quazar-stand-deploy\" $(cat "$KEY.pub")" > "$SSH_DIR/authorized_keys"
chown "$STAND_USER:$STAND_USER" "$SSH_DIR/authorized_keys"
chmod 600 "$SSH_DIR/authorized_keys"

step "Собираю и запускаю Quazar (первый раз — до 15 минут)"
as_stand env HOME="$(getent passwd "$STAND_USER" | cut -d: -f6)" /usr/local/bin/quazar-stand-deploy

compose=(docker compose -f docker-compose.prod.yml --env-file .env.prod --profile edge --profile turn --profile voice --profile certs)
if [[ -z "${STAND_SKIP_CERT:-}" ]]; then
  step "Получаю сертификат"
  "${compose[@]}" run --rm --entrypoint certbot certbot certonly --webroot -w /var/www/certbot \
    --register-unsafely-without-email --agree-tos --non-interactive --keep-until-expiring -d "$DOMAIN" \
    || die "сертификат не выдан. Проверьте, что порт 80 открыт, и запустите скрипт ещё раз"
  "${compose[@]}" restart nginx
  cat > /etc/cron.d/quazar-stand-cert <<EOF
17 4 * * * root cd $DIR && docker compose -f docker-compose.prod.yml --env-file .env.prod --profile certs run --rm --entrypoint certbot certbot renew -q && docker compose -f docker-compose.prod.yml --env-file .env.prod --profile edge restart nginx >/dev/null 2>&1
EOF
fi

step "Создаю тестовые аккаунты"
PASSWORD="$(grep -E '^STAND_PASSWORD=' .env.prod | cut -d= -f2-)"
STAND_PASSWORD="$PASSWORD" "${compose[@]}" exec -T -e STAND_PASSWORD backend python -m app.seed_stand

cat <<EOF

Готово: https://$DOMAIN

Тестовые аккаунты (вход по номеру и паролю):
  +7 000 000-00-01  суперпользователь
  +7 000 000-00-02  Анна
  +7 000 000-00-03  Борис
  +7 000 000-00-04  Вера
  +7 000 000-00-05  Глеб
Пароль у всех: $PASSWORD

Чтобы dev выкладывался сам, в GitHub откройте Settings → Secrets and variables → Actions:
  • вкладка Variables: STAND_DOMAIN = $DOMAIN
  • вкладка Secrets:   STAND_SSH_KEY = весь вывод команды
      sudo cat $KEY
    Ключ вставляйте только туда, в чат его присылать не нужно.
EOF
