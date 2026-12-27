#!/usr/bin/env bash
# Выкладка тестового стенда (docs/STAND.md). Запускается на сервере стенда из каталога проекта,
# когда нужный коммит уже получен (это делает quazar-stand-deploy). На проде не используется.
set -euo pipefail

cd "$(dirname "$0")/../.."

domain="$(grep -E '^DOMAIN=' .env.prod | tail -1 | cut -d= -f2-)"
if [[ -z "$domain" || "$domain" == quazar-msg.ru || "$domain" == www.quazar-msg.ru ]]; then
  echo "==> ERROR: DOMAIN is '$domain' — this script is only for the test stand" >&2
  exit 1
fi

echo "==> Stand $domain: $(git log -1 --format='%h %s')"
mkdir -p desktop-updates
( umask 077; mkdir -p secrets )
bash deploy/scripts/render-turn-config.sh .env.prod
bash deploy/scripts/render-livekit-config.sh .env.prod

compose=(docker compose -f docker-compose.prod.yml --env-file .env.prod --profile edge --profile turn --profile voice)
"${compose[@]}" build

# Первая копия применяет миграции, остальные ждут её. Минута простоя для стенда не страшна.
"${compose[@]}" up -d --no-build --wait --wait-timeout 180 backend \
  || { "${compose[@]}" logs --tail 80 backend >&2; exit 1; }
"${compose[@]}" up -d --no-build --remove-orphans
# Конфиги примонтированы файлами: при новом содержимом compose контейнер сам не перезапускает.
"${compose[@]}" restart api livekit coturn

docker image prune -f >/dev/null || true
docker builder prune -f --filter until=72h >/dev/null || true

echo "==> Waiting for the site..."
for _ in {1..45}; do
  if curl -fsSk --noproxy '*' --max-time 5 --resolve "$domain:443:127.0.0.1" "https://$domain/api/healthz" >/dev/null \
    && curl -fsSk --noproxy '*' --max-time 5 --resolve "$domain:443:127.0.0.1" "https://$domain/" >/dev/null; then
    "${compose[@]}" ps
    df -h --output=avail,pcent / | tail -1 | awk '{print "==> Disk: " $1 " free (" $2 " used)"}'
    echo "==> Stand is ready: https://$domain"
    exit 0
  fi
  sleep 2
done
"${compose[@]}" ps
"${compose[@]}" logs --tail 40 nginx api backend >&2
echo "==> ERROR: the stand did not become ready" >&2
exit 1
